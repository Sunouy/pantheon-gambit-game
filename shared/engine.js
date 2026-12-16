/* engine.js —— 规则层（纯函数，绝不引用任何 DOM / 浏览器 API）
 * 前后端分离后，这一层由 server.js 用 vm 加载，是**唯一权威**：
 * 前端不加载本文件，所有状态变更都通过 /api/game/:id/action 提交到这里。
 * 已实现：摆位（1）、商店与经济（2a）、升星合成（2b）、战斗伤害与超时（3a）、
 *         权能释放（3b）、连续坐标与特效事件（4）、羁绊 / 关卡 / 结算 / 结束流程（5）。
 */

/* 写一条调试日志。日志也是纯数据，界面只是把它显示出来。 */
function pushLog(state, text) {
  state.log.push({ n: (state.lastLogN || 0) + 1, text: text });
  state.lastLogN = state.log[state.log.length - 1].n;
  if (state.log.length > 40) state.log.shift();
}

/* ---- 固定种子随机 ----
 * mulberry32：同样的 seed + 同样的操作顺序，必然得到同样的商店与战斗结果。
 * 随机状态存在 state.rngState 里，而不是用 Math.random()，这样 bug 可以复现。 */
function nextRandom(state) {
  state.rngState = (state.rngState + 0x6D2B79F5) | 0;
  let t = state.rngState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/* 按当前关卡的概率表摇一个费用（1~5 费） */
function rollCost(state) {
  const odds = SHOP_ODDS[Math.min(8, Math.max(1, state.round))] || SHOP_ODDS[1];
  const r = nextRandom(state) * 100;
  let acc = 0;
  for (let i = 0; i < odds.length; i++) {
    acc += odds[i];
    if (r < acc) return i + 1;
  }
  return 1;
}

/* 从该费用的棋子池里随机取一个 key。第一版用无限池，不扣全服库存。 */
function pickUnitKey(state, cost) {
  const pool = UNITS.filter(u => u.cost === cost);
  if (!pool.length) return UNITS[0].key;
  return pool[Math.floor(nextRandom(state) * pool.length)].key;
}

/* 刷新商店。free=true 用于开局首次免费刷新，不扣钱也不受锁定限制。 */
function refreshShop(state, free) {
  if (state.phase !== 'PREP' && !free) return { ok: false, reason: '只能在准备阶段刷新商店', state: state };
  if (state.shopLocked && !free) return { ok: false, reason: '商店已锁定，请先解锁', state: state };
  const cost = free ? 0 : CONFIG.refreshCost;
  if (state.gold < cost) return { ok: false, reason: '金币不足，刷新需要 ' + cost + ' 金', state: state };

  state.gold -= cost;
  state.shop = [];
  for (let i = 0; i < CONFIG.shopSize; i++) state.shop.push(pickUnitKey(state, rollCost(state)));
  pushLog(state, (free ? '开局免费' : '花费 ' + cost + ' 金') + '刷新商店：' +
    state.shop.map(k => UNIT_BY_KEY[k].name).join('、'));
  return { ok: true, reason: '', state: state };
}

/* 锁定/解锁商店：锁定时手动刷新会被拒绝，防止误点把想买的棋子刷掉。 */
function toggleShopLock(state) {
  state.shopLocked = !state.shopLocked;
  pushLog(state, state.shopLocked ? '商店已锁定' : '商店已解锁');
  return { ok: true, reason: '', state: state };
}

/* 购买商店第 slot 格：扣费用金 → 放进备战席第一个空位 → 该格置空。 */
function buyUnit(state, slot) {
  if (state.phase !== 'PREP') return { ok: false, reason: '只能在准备阶段购买', state: state };
  if (slot < 0 || slot >= state.shop.length) return { ok: false, reason: '商店格无效', state: state };
  const key = state.shop[slot];
  if (!key) return { ok: false, reason: '这一格已售出', state: state };
  const base = UNIT_BY_KEY[key];
  if (state.gold < base.cost) return { ok: false, reason: '金币不足，需要 ' + base.cost + ' 金', state: state };
  const index = state.bench.findIndex(u => !u);
  if (index === -1) return { ok: false, reason: '备战席已满', state: state };

  state.gold -= base.cost;
  state.bench[index] = { uid: state.nextUid++, key: key, star: 1 };
  state.shop[slot] = null;
  pushLog(state, '花费 ' + base.cost + ' 金购入 ' + base.name);
  combineStars(state);   // 每次获得新棋子后检查合成，玩家不需要手动点按钮
  return { ok: true, reason: '', state: state };
}

/* 卖出棋子并结算金币。返还 = 费用 × 星级（升星做完后自动适用）。 */
function sellUnit(state, uid) {
  if (state.phase !== 'PREP') return { ok: false, reason: '只能在准备阶段卖出', state: state };
  const src = findUnit(state, uid);
  if (!src) return { ok: false, reason: '找不到这枚棋子', state: state };
  const arr = src.zone === 'board' ? state.board : state.bench;
  const base = UNIT_BY_KEY[src.unit.key];
  const refund = base.cost * src.unit.star;
  arr[src.index] = null;
  state.gold += refund;
  pushLog(state, '卖出 ' + base.name + '，返还 ' + refund + ' 金');
  return { ok: true, reason: '', state: state };
}

/* ---- 升星合成（阶段 2b） ---- */

/* 列出棋盘与备战席上所有棋子及其位置，供合成与统计使用。 */
function allUnitSlots(state) {
  const out = [];
  state.board.forEach((u, i) => { if (u) out.push({ zone: 'board', index: i, unit: u }); });
  state.bench.forEach((u, i) => { if (u) out.push({ zone: 'bench', index: i, unit: u }); });
  return out;
}

/* 某个 key 在某个星级下已有几枚。界面用它提示「再买几枚可合成」。 */
function countCopies(state, key, star) {
  return allUnitSlots(state).filter(x => x.unit.key === key && x.unit.star === star).length;
}

/* 三个同名同星 → 合成高一星，星级封顶 3。
 * 链式扫描：3 个 1★ 合成 2★ 后，若凑齐 3 个 2★ 会立刻继续合成 3★。
 * 合成后的棋子优先留在棋盘上的那个位置，避免把已上场的棋子挤回备战席。
 * 合成消耗 3 格只留 1 格，因此不会增加上场人数，无需检查人口上限。 */
function combineStars(state) {
  let total = 0;
  let changed = true;
  while (changed) {
    changed = false;
    const groups = {};
    allUnitSlots(state).forEach(x => {
      if (x.unit.star >= 3) return;
      const k = x.unit.key + '#' + x.unit.star;
      (groups[k] = groups[k] || []).push(x);
    });
    for (const k in groups) {
      const g = groups[k];
      if (g.length < 3) continue;
      const three = g.slice(0, 3);
      const keep = three.find(x => x.zone === 'board') || three[0];
      three.forEach(x => {
        const arr = x.zone === 'board' ? state.board : state.bench;
        arr[x.index] = null;
      });
      const keepArr = keep.zone === 'board' ? state.board : state.bench;
      const newStar = keep.unit.star + 1;
      keepArr[keep.index] = { uid: state.nextUid++, key: keep.unit.key, star: newStar };
      state.combines = (state.combines || 0) + 1;
      total++;
      pushLog(state, UNIT_BY_KEY[keep.unit.key].name + ' 三合一 → ' + newStar + '★');
      changed = true;
      break;   // 重新扫描，让链式合成生效
    }
  }
  return total;
}

/* 调试入口：加金币。正式收入在 settle() 结算流程里，本函数仅供调试与验证使用。 */
function addGold(state, amount) {
  state.gold += amount;
  pushLog(state, '调试：+' + amount + ' 金（正式收入来自每关结算）');
  return { ok: true, reason: '', state: state };
}

/* 新建一局。开局自动免费刷新一次商店，不再预置棋子。 */
function createGame() {
  const state = {
    phase: 'PREP',                 // PREP / BATTLE / RESULT，阶段 2 仍固定 PREP
    round: 1,                      // 当前关卡数，也决定招募费用概率
    gold: CONFIG.initialGold,
    hp: CONFIG.initialHp,
    level: 1,
    shop: [],
    shopLocked: false,
    bench: Array(CONFIG.benchSize).fill(null),
    board: Array(CONFIG.boardCols * CONFIG.boardRows).fill(null),
    enemies: [],                   // 当前关卡的敌方阵容
    battle: null,                  // 战斗状态，仅 BATTLE / RESULT 阶段存在
    lastSettlement: null,          // 上一场结算明细，界面显示用
    end: null,                     // { over, result, reason }：神性归零 / 通关第 8 关
    seed: CONFIG.seed,
    rngState: CONFIG.seed,
    log: [],
    lastLogN: 0,
    combines: 0,                   // 累计合成次数，调试面板显示
    nextUid: 1
  };
  refreshShop(state, true);
  pushLog(state, '第 1 关 · ' + STAGES[0].name + '：招募棋子、布阵，然后开始战斗');
  return state;
}

/* 上场上限 = 3 + 当前关卡数，封顶 8 */
function getCapacity(state) {
  return Math.min(CONFIG.capacityMax, CONFIG.capacityBase + state.round);
}

/* 我方区已有多少棋子 */
function countPlayerUnits(state) {
  let n = 0;
  CONFIG.playerRows.forEach(row => {
    for (let col = 0; col < CONFIG.boardCols; col++) {
      if (state.board[row * CONFIG.boardCols + col]) n++;
    }
  });
  return n;
}

/* 应用星级倍率后的实际数值。界面与战斗都读这里，避免两处各算一遍。 */
function getUnitStats(unit) {
  const base = UNIT_BY_KEY[unit.key];
  const m = CONFIG.starMultiplier[unit.star] || 1;
  return { hp: Math.round(base.hp * m), atk: Math.round(base.atk * m), as: base.as };
}

/* 按 uid 找到棋子在哪一格。board 与 bench 都是「格子数组」，格内存 {uid,key,star} 或 null。 */
function findUnit(state, uid) {
  let index = state.board.findIndex(u => u && String(u.uid) === String(uid));
  if (index !== -1) return { zone: 'board', index: index, unit: state.board[index] };
  index = state.bench.findIndex(u => u && String(u.uid) === String(uid));
  if (index !== -1) return { zone: 'bench', index: index, unit: state.bench[index] };
  return null;
}

/* 目标格是否属于我方区（上两行是敌方区，禁止摆位） */
function isPlayerCell(index) {
  const row = Math.floor(index / CONFIG.boardCols);
  return CONFIG.playerRows.includes(row);
}

/* 判断一次摆位是否合法。返回 { ok, reason }，界面据此显示高亮或提示。 */
function canPlace(state, uid, target) {
  const src = findUnit(state, uid);
  if (!src) return { ok: false, reason: '找不到这枚棋子' };
  if (target.zone !== 'board' && target.zone !== 'bench') return { ok: false, reason: '目标区域无效' };

  const size = target.zone === 'board' ? state.board.length : state.bench.length;
  if (target.index < 0 || target.index >= size) return { ok: false, reason: '目标格无效' };
  if (target.zone === 'board' && !isPlayerCell(target.index)) return { ok: false, reason: '敌方区不能摆位' };

  // 从备战席上场时才检查人口上限；棋盘内部换位、以及目标格已有棋子（交换）都不增加人数
  const movingOntoBoard = target.zone === 'board' && src.zone !== 'board';
  const destArr = target.zone === 'board' ? state.board : state.bench;
  const isSwapWithBoardUnit = destArr[target.index] && src.zone !== 'board';
  if (movingOntoBoard && !isSwapWithBoardUnit && countPlayerUnits(state) >= getCapacity(state)) {
    return { ok: false, reason: '上场人数已达上限 ' + getCapacity(state) };
  }
  return { ok: true, reason: '' };
}

/* 执行摆位：把棋子放到目标格，若目标格有棋子则两者交换。
 * 采用「就地修改 state 再返回」的简化写法，保证界面拿到的永远是同一份状态。 */
function placeUnit(state, uid, target) {
  if (state.phase !== 'PREP') return { ok: false, reason: '只能在准备阶段摆位', state: state };
  const check = canPlace(state, uid, target);
  if (!check.ok) return { ok: false, reason: check.reason, state: state };

  const src = findUnit(state, uid);
  const srcArr = src.zone === 'board' ? state.board : state.bench;
  const dstArr = target.zone === 'board' ? state.board : state.bench;
  const displaced = dstArr[target.index];

  dstArr[target.index] = src.unit;
  srcArr[src.index] = displaced || null;

  const name = UNIT_BY_KEY[src.unit.key].name;
  pushLog(state, displaced
    ? name + ' 与 ' + UNIT_BY_KEY[displaced.key].name + ' 交换位置'
    : name + ' → ' + (target.zone === 'board' ? '棋盘' : '备战席'));
  return { ok: true, reason: '', state: state };
}

/* ---- 战斗引擎（3a 伤害与超时 / 3b 权能 / 4 连续坐标与特效事件 / 5 羁绊与结算） ----
 * 纯函数：产出文字战报、连续坐标与特效事件，不做任何 DOM 与动画。
 * 动画只在 public/main.js 把这些数据画出来；这是「规则先于画面」的关键。
 */

/* 战报写一条。带游戏内时间戳，方便肉眼核对攻击节奏与伤害数值。 */
function battleLog(state, text) {
  state.battle.log.push({ t: Math.round(state.battle.time * 10) / 10, text: text });
  if (state.battle.log.length > 200) state.battle.log.shift();
}

/* ---- 阶段 5：神系羁绊 ----
 * 计数口径：只统计「上场的不同棋子 key」，同名多枚或升星都不重复计数，
 * 这是自走棋通行的做法，也避免用 3 个同名刷羁绊。
 * 返回的每个对象都是纯数据，前端直接拿来显示，不需要自己算阈值。 */
function computeSynergies(state) {
  const seen = {};
  getPlayerSlots(state).forEach(p => {
    const f = UNIT_BY_KEY[p.key].faction;
    (seen[f] = seen[f] || new Set()).add(p.key);
  });
  return Object.keys(FACTIONS).map(k => {
    const f = FACTIONS[k];
    const n = seen[k] ? seen[k].size : 0;
    const tiers = f.tiers || [2, 4];
    let tier = 0;
    for (let i = 0; i < tiers.length; i++) if (n >= tiers[i]) tier = i + 1;
    return {
      key: k, name: f.name, color: f.color, motif: f.motif,
      count: n, tiers: tiers.slice(), tier: tier,
      effect: f.effect, bonus: tier ? f.bonus[tier - 1] : 0,
      bonusText: f.bonusText, next: tier < tiers.length ? tiers[tier] : null
    };
  });
}

/* 把已激活的羁绊写成战斗单位上的字段，战斗过程中由各处读取。
 * 只加我方单位；敌方阵容不吃玩家羁绊。effect 决定加成落在哪个字段。 */
function applySynergies(state, units) {
  const syn = computeSynergies(state);
  const sum = { armor: 0, atkPct: 0, powerPct: 0, deathHeal: 0 };
  syn.forEach(s => { if (s.tier) sum[s.effect] += s.bonus; });
  units.filter(u => u.side === 'player').forEach(u => {
    u.armor += sum.armor;
    u.atk = Math.round(u.atk * (1 + sum.atkPct / 100));
    u.powerBonus = sum.powerPct / 100;    // 权能固定伤害的额外倍率
    u.deathHeal = sum.deathHeal;          // 敌方死亡时我方回复量
  });
  const active = syn.filter(s => s.tier);
  if (active.length) {
    battleLog(state, '羁绊生效：' + active.map(s =>
      s.name + ' ' + s.count + ' 件（' + s.bonus + ' ' + s.bonusText + '）').join('；'));
  }
  return syn;
}

/* 敌方单位死亡时触发「冥府与命运」：我方每个存活棋子按 deathHeal 回复。
 * 治疗不会致死，因此不会递归；只在有羁绊时才写战报。 */
function onDeath(state, dead) {
  if (dead.side !== 'enemy' || !state.battle) return;
  const healers = state.battle.units.filter(u => u.alive && u.side === 'player' && u.deathHeal > 0);
  healers.forEach(u => {
    const before = u.hp;
    u.hp = Math.min(u.maxHp, u.hp + u.deathHeal);
    const gain = Math.round(u.hp - before);
    if (gain > 0) {
      pushFx(state, { type: 'heal', uid: u.uid, text: '+' + gain });
      battleLog(state, '  → ' + u.name + ' 因「冥府与命运」回复 ' + gain);
    }
  });
}

/* ---- 阶段 5：正式关卡生成（预算 + 核心单位） ----
 * 先放 STAGES 指定的核心单位，剩余预算按费用从可招募池随机填充。
 * 核心星级随关卡提升（每 coreStarPerRounds 关 +1，封顶 3），让后期关卡有压迫感。 */
function spawnEnemies(state) {
  const stage = STAGES[Math.min(state.round, STAGES.length) - 1];
  const core = UNIT_BY_KEY[stage.core];
  const coreStar = Math.min(3, 1 + Math.floor((state.round - 1) / CONFIG.coreStarPerRounds));
  let budget = stage.budget - core.cost * coreStar;
  const picks = [{ key: stage.core, star: coreStar }];
  const maxUnits = CONFIG.boardCols * 2;
  // 填充池的费用上限随关卡提升：低关只补低费，避免一次抽到高费单位把预算吃光、
  // 造成「第 1 关只有 2 个敌人」这种数量剧烈波动。
  const maxFillCost = Math.min(5, 1 + Math.floor((state.round - 1) / CONFIG.coreStarPerRounds));
  let guard = 0;
  while (budget > 0 && picks.length < maxUnits && guard++ < 100) {
    const pool = UNITS.filter(u => u.cost > 0 && u.cost <= Math.min(budget, maxFillCost));
    if (!pool.length) break;
    const pick = pool[Math.floor(nextRandom(state) * pool.length)];
    picks.push({ key: pick.key, star: 1 });
    budget -= pick.cost;
  }
  state.enemies = picks.map((p, i) => ({
    uid: state.nextUid++, key: p.key, star: p.star,
    row: i < CONFIG.boardCols ? 1 : 0,
    col: i % CONFIG.boardCols
  }));
  return state.enemies.length;
}

/* 把静态棋子转成战斗单位（带实时血量、攻击计时器、权能槽）。 */
function makeCombatant(src, side) {
  const base = UNIT_BY_KEY[src.key];
  const stats = getUnitStats(src);
  return {
    uid: src.uid, key: src.key, name: base.name, side: side, star: src.star || 1,
    row: src.row, col: src.col,
    x: src.col, y: src.row,       // 连续坐标，移动由规则层算、界面只负责画
    hp: stats.hp, maxHp: stats.hp, atk: stats.atk, as: stats.as,
    armor: CONFIG.armorBase,
    powerBonus: 0, deathHeal: 0,  // 羁绊加成由 applySynergies 填写
    interval: 1 / stats.as, timer: 0,
    energy: 0, target: null, alive: true,
    effects: []                // 持续效果（权能），见 castPower
  };
}

/* 读取我方区棋子（含棋盘坐标） */
function getPlayerSlots(state) {
  const out = [];
  state.board.forEach((u, i) => {
    if (!u) return;
    const row = Math.floor(i / CONFIG.boardCols), col = i % CONFIG.boardCols;
    if (CONFIG.playerRows.includes(row)) out.push({ uid: u.uid, key: u.key, star: u.star, row: row, col: col });
  });
  return out;
}

function aliveOf(units, side) { return units.filter(u => u.alive && u.side === side); }
function totalHp(units, side) { return aliveOf(units, side).reduce((n, u) => n + Math.max(0, u.hp), 0); }

/* ---- 阶段 4：连续坐标与特效事件 ----
 * ux/uy 对没有 x/y 的单位（测试里手工构造的场景）兜底到 row/col，保证旧规则兼容。
 * 移动只改 x/y，不改 row/col；寻敌与距离判定一律用连续坐标，画面与规则因此不会脱节。 */
function ux(u) { return u.x != null ? u.x : u.col; }
function uy(u) { return u.y != null ? u.y : u.row; }
function manhattan(a, b) { return Math.abs(ux(a) - ux(b)) + Math.abs(uy(a) - uy(b)); }

/* 战斗特效事件：规则层只产出纯数据（谁、对谁、什么类型、数值），界面据此画动画。
 * 带时间戳，快照只取最近 0.6 秒，避免特效堆积。 */
function pushFx(state, fx) {
  const b = state.battle;
  if (!b) return;
  if (!b.fx) b.fx = [];
  b.fx.push(Object.assign({ t: Math.round(b.time * 10) / 10 }, fx));
  if (b.fx.length > 80) b.fx.shift();
}

/* 寻最近的存活敌人；距离相同按 uid 小的，保证结果确定可复现。 */
function findTarget(unit, units) {
  const foes = units.filter(u => u.alive && u.side !== unit.side);
  if (!foes.length) return null;
  foes.sort((a, b) => manhattan(unit, a) - manhattan(unit, b) || a.uid - b.uid);
  return foes[0];
}

/* 开始战斗：生成关卡对手 → 构造战斗单位 → 应用羁绊 → 进入 BATTLE。 */
function startBattle(state) {
  if (state.phase !== 'PREP') return { ok: false, reason: '当前不是准备阶段', state: state };
  if (state.end && state.end.over) return { ok: false, reason: '本局已结束，请重开一局', state: state };
  const players = getPlayerSlots(state);
  if (!players.length) return { ok: false, reason: '请先在棋盘上放至少 1 枚棋子', state: state };
  const enemyCount = spawnEnemies(state);
  const units = players.map(p => makeCombatant(p, 'player'))
    .concat(state.enemies.map(e => makeCombatant(e, 'enemy')));
  state.battle = { time: 0, over: false, result: null, reason: '', casts: 0, units: units, log: [], fx: [] };
  state.phase = 'BATTLE';
  battleLog(state, '开战：我方 ' + players.length + ' 枚 / 敌方 ' + enemyCount + ' 枚');
  applySynergies(state, units);
  pushLog(state, '第 ' + state.round + ' 关开战（' + STAGES[Math.min(state.round, STAGES.length) - 1].name + '）');
  return { ok: true, reason: '', state: state };
}

/* ---- 权能释放（阶段 3b） ----
 * 数据层 skill.effect 描述「做什么」，本层只按 type 分发，不写死任何技能数值。
 * 持续效果统一挂在单位的 effects 数组上，用战斗时间 b.time 做过期判定，
 * 因此同样是纯数据、可脱离 DOM 验证、同种子结果可复现。
 */

/* 读取/惰性初始化持续效果列表。测试里手工构造的单位没有这个字段，这里做兜底。 */
function getEffects(u) { return u.effects || (u.effects = []); }
function hasEffect(u, type) { return getEffects(u).some(e => e.type === type); }

/* 是否拥有可释放的权能（召唤物 skill 为 null，被排除） */
function hasPower(c) {
  const base = UNIT_BY_KEY[c.key];
  return !!(base && base.skill && base.skill.effect);
}

/* 攻击加成（战意等）后的实际攻击力；未加成时等于 u.atk。 */
function effectiveAtk(u) {
  let m = 1;
  getEffects(u).forEach(e => { if (e.type === 'atkBuff') m += e.value; });
  return u.atk * m;
}

/* 攻速降低（断线、霜息等）后的实际攻击间隔；未减速时等于 u.interval。 */
function intervalOf(u) {
  let m = 1;
  getEffects(u).forEach(e => { if (e.type === 'asSlow') m *= (1 - e.value); });
  return u.interval / Math.max(0.1, m);
}

/* 挂一个持续效果并写战报，剩余时长一目了然。 */
function addEffect(state, u, type, value, duration, label) {
  const until = Math.round((state.battle.time + duration) * 10) / 10;
  getEffects(u).push({ type: type, value: value, until: until });
  battleLog(state, '  → ' + u.name + ' 获得「' + label + '」，持续至 ' + until.toFixed(1) + 's');
}

/* 移除过期效果。放在每个 tick 开头，保证持续时间判定确定可复现。 */
function expireEffects(state) {
  const t = state.battle.time;
  state.battle.units.forEach(u => {
    const before = getEffects(u).length;
    u.effects = getEffects(u).filter(e => e.until > t);
    if (u.effects.length !== before) battleLog(state, '  → ' + u.name + ' 的权能效果结束');
  });
}

/* 按 effect.target 选出作用对象。排序固定按 uid，与 findTarget 一致，保证可复现。 */
function targetsOf(state, caster, eff) {
  const units = state.battle.units;
  const foes = units.filter(u => u.alive && u.side !== caster.side);
  const allies = units.filter(u => u.alive && u.side === caster.side);
  const byUid = (a, b) => a.uid - b.uid;
  const nearest = findTarget(caster, units);
  switch (eff.target) {
    case 'nearest':         return nearest ? [nearest] : [];
    case 'allEnemies':      return foes.slice().sort(byUid);
    case 'allAllies':       return allies.slice().sort(byUid);
    case 'splash': {
      if (!nearest) return [];
      const r = eff.radius || 1;
      return foes.filter(u => manhattan(u, nearest) <= r).sort(byUid);
    }
    case 'lowestAlly': {
      if (!allies.length) return [];
      return [allies.slice().sort((a, b) => (a.hp / a.maxHp) - (b.hp / b.maxHp) || byUid(a, b))[0]];
    }
    case 'highestAtkEnemy': {
      if (!foes.length) return [];
      return [foes.slice().sort((a, b) => effectiveAtk(b) - effectiveAtk(a) || byUid(a, b))[0]];
    }
    case 'lowHpEnemies': {
      const th = eff.threshold || 0.15;
      return foes.filter(u => u.hp / u.maxHp < th).sort(byUid);
    }
    default: return [];
  }
}

/* 槽满自动释放：清零能量 → 写战报 → 按 effect.type 分发。
 * 所有数值取自 data.js 的 skill.effect，本函数不含任何 hardcoded 平衡数字。 */
function castPower(state, caster) {
  const base = UNIT_BY_KEY[caster.key];
  if (!base || !base.skill || !base.skill.effect) return 0;
  const eff = base.skill.effect;
  const name = base.skill.name;
  caster.energy = 0;                       // 释放后清零，重新积攒
  state.battle.casts = (state.battle.casts || 0) + 1;
  battleLog(state, caster.name + ' 释放权能「' + name + '」（槽满自动释放）');
  pushFx(state, { type: 'cast', uid: caster.uid, text: name });
  const targets = targetsOf(state, caster, eff);
  // 权能伤害随星级放大，并叠加奥林匹斯羁绊的 powerBonus（待决问题 7 的采纳方案）。
  // 手工构造的测试单位没有 star / powerBonus，默认 1 倍，旧断言不受影响。
  const starScale = CONFIG.powerStarScale ? (CONFIG.starMultiplier[caster.star || 1] || 1) : 1;
  const opts = { noEnergy: true, trueDamage: !!eff.trueDamage, label: '「' + name + '」', scale: starScale };

  switch (eff.type) {
    case 'damage':
      if (!targets.length) { battleLog(state, '  → 无可作用目标'); break; }
      targets.forEach(t => {
        const hits = eff.hits || 1;
        for (let i = 0; i < hits && t.alive; i++) dealDamage(state, caster, t, { fixed: eff.value, ...opts });
      });
      break;
    case 'damageReduce':
      addEffect(state, caster, 'damageReduce', eff.value, eff.duration, name);
      break;
    case 'atkBuff':
      targets.forEach(t => addEffect(state, t, 'atkBuff', eff.value, eff.duration, name));
      break;
    case 'asSlow':
      targets.forEach(t => addEffect(state, t, 'asSlow', eff.value, eff.duration, name));
      break;
    case 'stun':
      targets.forEach(t => addEffect(state, t, 'stun', 1, eff.duration, name));
      break;
    case 'execute':
      if (!targets.length) { battleLog(state, '  → 无低于阈值的敌人'); break; }
      targets.forEach(t => {
        t.alive = false; t.hp = 0;
        pushFx(state, { type: 'death', uid: t.uid });
        battleLog(state, '  → ' + t.name + ' 被引渡（即死）');
        onDeath(state, t);
      });
      break;
    case 'heal':
      targets.forEach(t => {
        const before = t.hp;
        t.hp = Math.min(t.maxHp, t.hp + eff.value);
        pushFx(state, { type: 'heal', uid: t.uid, text: '+' + Math.round(t.hp - before) });
        battleLog(state, '  → ' + t.name + ' 回复 ' + Math.round(t.hp - before) +
          ' 生命（' + Math.round(t.hp) + ' / ' + t.maxHp + '）');
      });
      break;
    case 'summon': {
      const spec = UNIT_BY_KEY[CONFIG.summonKey];
      const minion = {
        uid: state.nextUid++, key: CONFIG.summonKey, name: spec.name, side: caster.side,
        row: caster.row, col: (caster.col + 1) % CONFIG.boardCols,
        x: Math.min(CONFIG.boardCols - 1, Math.round(ux(caster)) + 1), y: uy(caster),
        hp: eff.hp, maxHp: eff.hp, atk: eff.atk, as: eff.as,
        armor: CONFIG.armorBase, interval: 1 / eff.as, timer: 0,
        energy: 0, target: null, alive: true, effects: []
      };
      state.battle.units.push(minion);   // 本 tick 不行动，下一 tick 才进入行动顺序
      battleLog(state, '  → 召唤 ' + spec.name + '（' + eff.hp + ' 生命）加入战斗');
      break;
    }
    default:
      battleLog(state, '  → 未知权能类型 ' + eff.type);
  }
  return 1;
}

/* 造成一次伤害。公式与大纲一致：ATK × 100 / (100 + 护甲)，保底 1 点。
 * opts：fixed 固定伤害（权能）、scale 星级/羁绊倍率、trueDamage 无视护甲与减伤、
 *       noEnergy 不积攒权能槽、label 战报前缀。
 * 权能槽按「攻击 +10 / 受击 +5」积攒；技能伤害传 noEnergy，避免「技能打人又攒能量再放技能」的连锁。 */
function dealDamage(state, attacker, target, opts) {
  opts = opts || {};
  let dmg;
  if (opts.fixed != null) dmg = Math.round(opts.fixed * (opts.scale || 1) * (1 + (attacker.powerBonus || 0)));
  else dmg = Math.max(1, Math.round(effectiveAtk(attacker) * 100 / (100 + target.armor)));
  if (!opts.trueDamage) {
    let reduce = 0;
    getEffects(target).forEach(e => { if (e.type === 'damageReduce') reduce += e.value; });
    dmg = Math.max(1, Math.round(dmg * (1 - Math.min(0.9, reduce))));
  }
  target.hp -= dmg;
  const label = opts.label || '';
  if (!opts.noEnergy) {
    attacker.energy = Math.min(CONFIG.energy.max, attacker.energy + CONFIG.energy.onAttack);
    target.energy = Math.min(CONFIG.energy.max, target.energy + CONFIG.energy.onHit);
  }
  pushFx(state, { type: opts.label ? 'power' : 'attack', from: attacker.uid, to: target.uid, text: String(dmg) });
  battleLog(state, attacker.name + label + ' → ' + target.name + ' ' + dmg +
    ' 伤害（剩余 ' + Math.max(0, target.hp) + '）');
  if (target.hp <= 0) {
    target.alive = false;
    target.hp = 0;
    pushFx(state, { type: 'death', uid: target.uid });
    battleLog(state, target.name + ' 阵亡');
    onDeath(state, target);
  }
  return dmg;
}

/* 结算胜负。判定顺序固定：存活单位数 → 总剩余血量 → 平局。
 * 依据会写进战报，这样超时判定可以肉眼核对，而不是只看一个结果。 */
function resolveBattle(state, cause) {
  const b = state.battle;
  const p = aliveOf(b.units, 'player').length, e = aliveOf(b.units, 'enemy').length;
  const ph = totalHp(b.units, 'player'), eh = totalHp(b.units, 'enemy');
  let result = 'DRAW';
  if (p !== e) result = p > e ? 'WIN' : 'LOSE';
  else if (ph !== eh) result = ph > eh ? 'WIN' : 'LOSE';
  const label = { WIN: '胜利', LOSE: '失败', DRAW: '平局' }[result];
  b.over = true;
  b.result = result;
  b.reason = cause === 'TIMEOUT' ? '超时判定' : (p === 0 && e === 0 ? '双方全灭' : (e === 0 ? '敌方全灭' : '我方全灭'));
  battleLog(state, '判定依据：存活 ' + p + ' / ' + e + '，总剩余血量 ' + ph + ' / ' + eh);
  battleLog(state, '战斗结束：' + label + '（' + b.reason + '）');
  state.phase = 'RESULT';
  pushLog(state, '战斗结束：' + label + '（' + b.reason + '）');
  settle(state, { result: result, enemyAlive: e });
  return { result: result, p: p, e: e, ph: ph, eh: eh, cause: cause };
}

/* ---- 阶段 5：结算经济与结束判定 ----
 * 胜利：基础收入 + 利息 + 通关奖励，关卡数 +1；第 8 关胜利直接结束本局。
 * 失败/平局：扣神性（2 + 关卡/2 + 敌方存活数），只发基础收入 + 利息，关卡数不变（重试本关）。
 * 平局按失败处理但同样扣神性，避免反复平局刷奖励。 */
function settle(state, info) {
  const stage = STAGES[Math.min(state.round, STAGES.length) - 1];
  const income = CONFIG.incomeBase + Math.floor(state.round * CONFIG.incomePerRound);
  const interest = Math.min(CONFIG.interestMax, Math.floor(state.gold / CONFIG.interestPer));
  let reward = 0, damage = 0, victory = false;

  if (info.result === 'WIN') {
    reward = stage.reward;
    state.gold += income + interest + reward;
    if (state.round >= STAGES.length) {
      victory = true;
      state.end = { over: true, result: 'VICTORY', reason: '通关第 8 关，诸神黄昏落幕' };
    } else {
      state.round += 1;
    }
  } else {
    damage = CONFIG.defeatBase + Math.floor(state.round * CONFIG.defeatPerRound) + info.enemyAlive;
    state.hp -= damage;
    state.gold += income + interest;
    if (state.hp <= 0) {
      state.hp = 0;
      state.end = { over: true, result: 'DEFEAT', reason: '神性归零' };
    }
  }

  state.lastSettlement = {
    result: info.result, income: income, interest: interest, reward: reward,
    damage: damage, goldGain: income + interest + reward,
    hp: state.hp, round: state.round, victory: victory, defeat: !!(state.end && state.end.over)
  };
  battleLog(state, '结算：基础收入 ' + income + ' + 利息 ' + interest + ' + 通关奖励 ' + reward +
    ' = +' + (income + interest + reward) + ' 金' + (damage ? '，神性 -' + damage : ''));
  pushLog(state, '结算：+' + (income + interest + reward) + ' 金' +
    (damage ? '，神性 -' + damage + '（剩余 ' + state.hp + '）' : '') +
    (victory ? '，通关！' : ''));
  return state.lastSettlement;
}

/* 推进 dt 秒。固定步长调用（界面用定时器），保证同种子同操作结果一致。 */
function tick(state, dt) {
  const b = state.battle;
  if (!b || b.over) return { over: true, state: state };
  b.time += dt;
  expireEffects(state);
  const order = b.units.slice().sort((a, c) => a.uid - c.uid);
  for (const u of order) {
    if (!u.alive) continue;
    if (hasEffect(u, 'stun')) continue;        // 被「裁定」：本 tick 完全无法行动
    const target = findTarget(u, b.units);
    if (!target) break;                        // 已无敌人，后面单位无需行动
    u.target = target.uid;
    if (u.x == null) { u.x = u.col; u.y = u.row; }   // 兼容手工构造的测试单位
    const d = manhattan(u, target);
    if (d > CONFIG.attackRange) {
      // 超出攻击范围：朝目标移动（规则层算连续坐标，界面只负责画）
      const dx = ux(target) - u.x, dy = uy(target) - u.y;
      const step = Math.min(CONFIG.moveSpeed * dt, d - CONFIG.attackRange);
      if (step > 0) { u.x += dx / d * step; u.y += dy / d * step; }
    } else {
      u.timer += dt;                           // 只有进入攻击范围才累积攻击计时
      const iv = intervalOf(u);                // 攻速降低在这里生效
      let guard = 0;
      while (u.timer >= iv && u.alive && guard++ < 10) {
        u.timer -= iv;
        const t = findTarget(u, b.units);
        if (!t) break;
        u.target = t.uid;
        dealDamage(state, u, t);
      }
    }
    // 行动之后检查权能槽：满 100 立即自动释放并清零
    if (u.alive && hasPower(u) && u.energy >= CONFIG.energy.max) castPower(state, u);
  }
  const p = aliveOf(b.units, 'player').length, e = aliveOf(b.units, 'enemy').length;
  if (p === 0 || e === 0) { resolveBattle(state, 'ELIMINATION'); return { over: true, state: state }; }
  if (b.time >= CONFIG.battleTimeout) {
    b.time = CONFIG.battleTimeout;
    resolveBattle(state, 'TIMEOUT');
    return { over: true, state: state };
  }
  return { over: false, state: state };
}

/* 兼容旧入口：清掉对手与战斗状态回到准备阶段（不推进关卡、不发奖励）。
 * 阶段 5 主流程用 nextStage，本函数保留给调试与旧断言回归。 */
function resetAfterBattle(state) {
  if (state.phase !== 'RESULT') return { ok: false, reason: '当前不是结算阶段', state: state };
  state.enemies = [];
  state.battle = null;
  state.phase = 'PREP';
  pushLog(state, '回到准备阶段，可重新布阵再战');
  return { ok: true, reason: '', state: state };
}

/* ---- 阶段 5：进入下一关 / 重开一局 ---- */
function nextStage(state) {
  if (state.phase !== 'RESULT') return { ok: false, reason: '当前不是结算阶段', state: state };
  const ended = !!(state.end && state.end.over);
  resetAfterBattle(state);
  if (ended) {
    pushLog(state, '本局已结束，请点「重开一局」开始新的一局');
  } else {
    refreshShop(state, true);    // 每关自动免费刷新一次商店
    pushLog(state, '进入第 ' + state.round + ' 关 · ' + STAGES[state.round - 1].name);
  }
  return { ok: true, reason: '', state: state };
}

/* 就地重开（保持 state 引用不变），后端 restart 动作也可直接使用。 */
function restartGame(state) {
  const fresh = createGame();
  Object.keys(state).forEach(k => delete state[k]);
  Object.assign(state, fresh);
  return { ok: true, reason: '', state: state };
}

/* 战报与战斗状态快照，供调试面板显示 */
function getBattleSnapshot(state) {
  const b = state.battle;
  if (!b) return { time: 0, over: false, result: '—', reason: '', playerAlive: 0, enemyAlive: 0, casts: 0, units: [], fx: [], log: [] };
  return {
    time: Math.round(b.time * 10) / 10,
    over: b.over,
    result: b.result || '进行中',
    reason: b.reason,
    playerAlive: aliveOf(b.units, 'player').length,
    enemyAlive: aliveOf(b.units, 'enemy').length,
    casts: b.casts || 0,
    units: b.units.map(u => ({
      uid: u.uid, name: u.name, side: u.side, key: u.key,
      x: ux(u), y: uy(u), target: u.target,
      hp: Math.max(0, Math.round(u.hp)), maxHp: u.maxHp,
      energy: u.energy, alive: u.alive,
      effects: getEffects(u).map(e => e.type)
    })),
    fx: (b.fx || []).filter(f => b.time - f.t < 0.61),   // 只给界面近 0.6 秒的特效
    log: b.log.slice(-30)
  };
}

/* 调试面板用的纯数据快照 */
function getBoardSnapshot(state) {
  return {
    phase: state.phase,
    round: state.round,
    gold: state.gold,
    hp: state.hp,
    capacity: getCapacity(state),
    onBoard: countPlayerUnits(state),
    onBench: state.bench.filter(Boolean).length,
    shopAvailable: state.shop.filter(Boolean).length,
    shopLocked: state.shopLocked,
    combines: state.combines || 0,
    topStar: Math.max(1, ...allUnitSlots(state).map(x => x.unit.star)),
    odds: SHOP_ODDS[Math.min(8, Math.max(1, state.round))],
    seed: state.seed,
    log: state.log.slice(-8)
  };
}

/* ---- 前后端分离：前端唯一拿到的东西 ----
 * getView 把服务端权威状态拍成一份纯 JSON 视图，前端只负责画，不再调用任何规则函数。
 * 所有字段都是可序列化数据（数组里只有 key 字符串与 {uid,key,star}）。 */
function getView(state) {
  const board = getBoardSnapshot(state);
  const stage = STAGES[Math.min(state.round, STAGES.length) - 1];
  return {
    phase: state.phase,
    round: state.round,
    gold: state.gold,
    hp: state.hp,
    capacity: board.capacity,
    onBoard: board.onBoard,
    onBench: board.onBench,
    shopAvailable: board.shopAvailable,
    shopLocked: state.shopLocked,
    combines: board.combines,
    topStar: board.topStar,
    odds: board.odds,
    seed: state.seed,
    shop: state.shop.slice(),
    bench: state.bench.slice(),
    board: state.board.slice(),
    enemies: state.enemies.slice(),
    synergies: computeSynergies(state),
    stage: { id: stage.id, name: stage.name, budget: stage.budget, core: stage.core, reward: stage.reward },
    battle: getBattleSnapshot(state),
    lastSettlement: state.lastSettlement || null,
    end: state.end || null,
    log: state.log.slice(-8)
  };
}
