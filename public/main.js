/* main.js —— 前端表现层（前后端分离版）
 * 本文件不含任何游戏规则：只做三件事
 *   1. 从 /api/config 取显示用的内容表（数值、名字、阵营色）
 *   2. 从 /api/game/:id 取权威状态视图，或直接 POST action 提交操作
 *   3. 把返回的纯数据画成 DOM 与动画
 * 下方「只读推导」区里少数几个函数（isPlayerCell / getUnitStats / countCopies /
 * canPlacePreview）只用于画面预览与商店提示，权威判定一律在 shared/engine.js。
 */

let CFG = null, CONTENT = null;
let UNIT_BY_KEY = {}, FACTIONS = {}, STAGES = [];
let view = null, gameId = null;
let draggingUid = null;
let battleTimer = null;
let battleSpeed = 2;         // ×1 / ×2 / ×4，只改请求间隔，不改后端 tick 步长
let busy = false;            // 防止多个请求叠在一起
let connStatus = 'connecting';
const fighterEls = new Map();   // uid → 战斗单位 DOM；复用元素才能让 CSS transition 生效

/* ---------- 与后端通信 ---------- */
async function bootstrap() {
  try {
    const c = await (await fetch('/api/config')).json();
    CFG = c.config; CONTENT = c.content;
    UNIT_BY_KEY = Object.fromEntries(CONTENT.units.map(u => [u.key, u]));
    FACTIONS = CONTENT.factions; STAGES = CONTENT.stages;

    gameId = localStorage.getItem('pg_gameId');
    let r = gameId ? await (await fetch('/api/game/' + gameId)).json() : null;
    if (!r || !r.ok) {
      r = await (await fetch('/api/game', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
      gameId = r.gameId;
      localStorage.setItem('pg_gameId', gameId);
    }
    view = r.view;
    connStatus = 'ok';
  } catch (e) {
    connStatus = 'error';
    console.error('[bootstrap]', e);
  }
  render();
  if (view && view.phase === 'BATTLE') restartBattleTimer();
}

let toastTimer = null;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

async function action(type, payload) {
  if (busy || !gameId) return null;
  busy = true;
  try {
    const r = await fetch('/api/game/' + gameId + '/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: type, payload: payload || {} })
    });
    const j = await r.json();
    if (!j.ok && j.reason) toast(j.reason);
    if (j.view) view = j.view;
    connStatus = 'ok';
    render();
    return j;
  } catch (e) {
    connStatus = 'error';
    toast('连接后端失败：' + e.message);
    render();
    return null;
  } finally {
    busy = false;
  }
}

/* 固定步长推进战斗：每 200/speed 毫秒请求一次 step（后端固定 tick(0.2)）。
 * 用固定 dt 而非真实帧时间，是为了让同种子同操作结果可复现；速度只改请求间隔。 */
function restartBattleTimer() {
  if (battleTimer) clearInterval(battleTimer);
  battleTimer = null;
  if (!view || view.phase !== 'BATTLE') return;
  battleTimer = setInterval(async () => {
    if (busy) return;
    await action('step', {});
    if (!view || view.phase !== 'BATTLE') { clearInterval(battleTimer); battleTimer = null; }
  }, 200 / battleSpeed);
}

/* ---------- 只读推导（仅用于画面预览，权威在服务端） ---------- */
function isPlayerCell(index) {
  const row = Math.floor(index / CFG.boardCols);
  return CFG.playerRows.includes(row);
}
function getUnitStats(unit) {
  const base = UNIT_BY_KEY[unit.key];
  const m = CFG.starMultiplier[unit.star] || 1;
  return { hp: Math.round(base.hp * m), atk: Math.round(base.atk * m), as: base.as };
}
function countCopies(key, star) {
  return view.board.concat(view.bench).filter(u => u && u.key === key && u.star === star).length;
}
function canPlacePreview(uid, target) {
  if (!view || view.phase !== 'PREP') return false;
  const arr = view.board.concat(view.bench);
  const hit = arr.find(u => u && String(u.uid) === String(uid));
  if (!hit) return false;
  const srcZone = view.board.indexOf(hit) >= 0 ? 'board' : 'bench';
  if (target.zone === 'board' && !isPlayerCell(target.index)) return false;
  const size = target.zone === 'board' ? view.board.length : view.bench.length;
  if (target.index < 0 || target.index >= size) return false;
  const destArr = target.zone === 'board' ? view.board : view.bench;
  const movingOntoBoard = target.zone === 'board' && srcZone !== 'board';
  const isSwap = !!destArr[target.index] && srcZone !== 'board';
  if (movingOntoBoard && !isSwap && view.onBoard >= view.capacity) return false;
  return true;
}

/* ---------- 渲染：棋盘、备战席、棋子 ---------- */
function renderCells(container, zone, count) {
  container.innerHTML = '';
  const arr = zone === 'board' ? view.board : view.bench;
  for (let i = 0; i < count; i++) {
    const cell = document.createElement('div');
    cell.className = 'cell';
    if (zone === 'board') cell.classList.add(isPlayerCell(i) ? 'player' : 'enemy');
    cell.dataset.zone = zone;
    cell.dataset.index = String(i);
    if (arr[i]) cell.appendChild(makePiece(arr[i]));
    container.appendChild(cell);
  }
}

function makePiece(unit) {
  const base = UNIT_BY_KEY[unit.key];
  const faction = FACTIONS[base.faction];
  const stats = getUnitStats(unit);
  const d = document.createElement('div');
  d.className = 'piece' + (unit.star > 1 ? ' star-' + unit.star : '');
  d.draggable = true;
  d.dataset.uid = String(unit.uid);
  d.style.setProperty('--fc', faction.color);
  d.innerHTML =
    '<span class="p-star">' + '★'.repeat(unit.star) + '</span>' +
    '<span class="p-name">' + base.name + '</span>' +
    '<span class="p-cost">' + base.cost + ' 费 · ' + faction.name + '</span>' +
    '<span class="p-stat">' + stats.hp + ' / ' + stats.atk + '</span>';
  return d;
}

function renderShop() {
  const c = document.getElementById('shop');
  c.innerHTML = '';
  view.shop.forEach((key, i) => {
    const item = document.createElement('div');
    if (!key) {
      item.className = 'shop-item sold';
      item.textContent = '已售出';
      c.appendChild(item);
      return;
    }
    const u = UNIT_BY_KEY[key];
    const f = FACTIONS[u.faction];
    const n1 = countCopies(u.key, 1);
    const n2 = countCopies(u.key, 2);
    const hint = n1 === 2 ? (n2 === 2 ? '购买后连锁合成 3★' : '购买后合成 2★')
               : n1 === 1 ? '已有 1 枚，再买 2 枚可合成' : '';
    item.className = 'shop-item';
    item.dataset.slot = String(i);
    item.style.setProperty('--fc', f.color);
    item.innerHTML =
      '<span class="s-cost">' + u.cost + '</span>' +
      '<div class="s-name">' + u.name + '</div>' +
      '<div class="s-meta">' + f.name + ' · ' + u.role + '</div>' +
      (u.skill ? '<div class="s-skill">' + u.skill.name + '：' + u.skill.desc + '</div>' : '') +
      (hint ? '<div class="s-hint">' + hint + '</div>' : '');
    c.appendChild(item);
  });
  document.getElementById('refreshBtn').textContent = '刷新商店（' + CFG.refreshCost + ' 金）';
  document.getElementById('lockBtn').textContent = view.shopLocked ? '解锁商店' : '锁定商店';
  document.getElementById('lockBtn').classList.toggle('active', view.shopLocked);
}

/* ---------- 渲染：顶部、羁绊、结算、调试 ---------- */
function renderHeader() {
  document.getElementById('goldText').textContent = String(view.gold);
  document.getElementById('hpText').textContent = String(view.hp);
  document.getElementById('stageNum').textContent = String(view.round);
  document.getElementById('stageName').textContent = view.stage.name;
  document.getElementById('capacityText').textContent = '上场上限 ' + view.capacity + ' · 已上场 ' + view.onBoard;
  document.getElementById('gameIdText').textContent = gameId || '—';
  const cs = document.getElementById('connStatus');
  cs.textContent = connStatus === 'ok' ? '后端已连接' : (connStatus === 'error' ? '后端未连接' : '连接中…');
  cs.className = 'conn ' + connStatus;
}

function renderSynergies() {
  const c = document.getElementById('synergies');
  c.innerHTML = view.synergies.map(s => {
    const active = s.tier > 0;
    const detail = active
      ? s.bonusText + ' +' + s.bonus + '（' + s.tier + ' 档）'
      : (s.next ? '还差 ' + (s.next - s.count) + ' 件激活' : '未激活');
    return '<div class="syn-row' + (active ? ' active' : '') + '" style="--fc:' + s.color + '">' +
      '<span class="syn-dot"></span>' +
      '<span class="syn-name">' + s.name + '</span>' +
      '<span class="syn-count">' + s.count + ' / ' + s.tiers.join(' / ') + '</span>' +
      '<span class="syn-bonus">' + detail + '</span>' +
      '</div>';
  }).join('');
}

function renderSettlement() {
  const c = document.getElementById('settlement');
  const s = view.lastSettlement;
  if (!s) {
    c.innerHTML = '<div class="empty">战斗结算后显示收入、利息、奖励与神性变化。</div>';
    return;
  }
  const label = { WIN: '胜利', LOSE: '失败', DRAW: '平局' }[s.result] || s.result;
  c.innerHTML =
    '<div class="set-row"><span>结果</span><b>' + label + '</b></div>' +
    '<div class="set-row"><span>基础收入</span><b>+' + s.income + ' 金</b></div>' +
    '<div class="set-row"><span>利息（每 ' + CFG.interestPer + ' 金 +1，上限 ' + CFG.interestMax + '）</span><b>+' + s.interest + ' 金</b></div>' +
    '<div class="set-row"><span>通关奖励</span><b>+' + s.reward + ' 金</b></div>' +
    '<div class="set-row"><span>合计</span><b class="gold">+' + s.goldGain + ' 金</b></div>' +
    (s.damage ? '<div class="set-row"><span>神性损失</span><b class="bad">-' + s.damage + '</b></div>' : '') +
    '<div class="set-row"><span>当前神性 / 关卡</span><b>' + s.hp + ' / 第 ' + s.round + ' 关</b></div>';
}

function renderEnd() {
  const ov = document.getElementById('endOverlay');
  const e = view.end;
  if (!e || !e.over) { ov.classList.remove('show'); return; }
  const win = e.result === 'VICTORY';
  ov.classList.add('show');
  ov.classList.toggle('win', win);
  document.getElementById('endTitle').textContent = win ? '诸神黄昏落幕' : '神性耗尽';
  document.getElementById('endReason').textContent = e.reason;
  document.getElementById('endStats').textContent =
    '抵达第 ' + view.round + ' 关 · 剩余神性 ' + view.hp + ' · 累计合成 ' + view.combines + ' 次 · 最高 ' + view.topStar + '★';
}

function renderDebug() {
  const items = [
    ['阶段', view.phase], ['关卡', view.round],
    ['上场人数', view.onBoard + ' / ' + view.capacity], ['备战席', view.onBench],
    ['商店在售', view.shopAvailable], ['本关费用概率', view.odds.slice(0, 3).join(' / ')],
    ['合成次数', view.combines], ['最高星级', view.topStar + '★'],
    ['随机种子', view.seed], ['商店锁定', view.shopLocked ? '是' : '否']
  ];
  document.getElementById('debug').innerHTML = items.map(([k, v]) =>
    '<div class="debug-item"><div class="d-label">' + k + '</div><div class="d-value">' + v + '</div></div>'
  ).join('');
  document.getElementById('log').innerHTML = view.log.slice().reverse().map(l =>
    '<div><span class="l-n">' + l.n + '</span>' + l.text + '</div>'
  ).join('');
}

/* ---------- 渲染：战报、单位状态 ---------- */
function renderBattle() {
  const b = view.battle;
  const label = { WIN: '胜利', LOSE: '失败', DRAW: '平局' };
  document.getElementById('battleResult').textContent = b.result === '—' ? '—'
    : (label[b.result] || '进行中') + (b.reason ? ' · ' + b.reason : '');
  document.getElementById('battleTime').textContent = b.time.toFixed(1) + 's';
  document.getElementById('battlePlayer').textContent = String(b.playerAlive);
  document.getElementById('battleEnemy').textContent = String(b.enemyAlive);
  document.getElementById('battleCasts').textContent = String(b.casts);
  document.getElementById('battleLog').innerHTML = b.log.length
    ? b.log.slice().reverse().map(l =>
        '<div><span class="l-t">' + l.t.toFixed(1) + 's</span>' + l.text + '</div>').join('')
    : '<div class="empty">尚未开战。先在棋盘上放棋子，再点「开始战斗」。</div>';
  const btn = document.getElementById('battleBtn');
  btn.disabled = view.phase !== 'PREP' || !!(view.end && view.end.over);
  btn.textContent = view.phase === 'BATTLE' ? '战斗进行中…' : '开始战斗';
  document.getElementById('nextBtn').disabled = view.phase !== 'RESULT';
  document.getElementById('nextBtn').textContent =
    view.lastSettlement && view.lastSettlement.result === 'WIN' && !(view.end && view.end.over)
      ? '进入下一关' : '重试本关 / 回到准备阶段';
}

const EFFECT_LABEL = { damageReduce: '减伤', atkBuff: '攻击↑', asSlow: '攻速↓', stun: '无法行动' };
function renderUnitStatus() {
  const b = view.battle;
  const c = document.getElementById('unitStatus');
  if (!b.units.length) {
    c.innerHTML = '<div class="empty">开战后显示每个单位的权能槽与效果。</div>';
    return;
  }
  c.innerHTML = b.units.map(u => {
    const pct = Math.round(u.energy / CFG.energy.max * 100);
    const fx = u.effects.length ? u.effects.map(t => EFFECT_LABEL[t] || t).join('、') : '—';
    return '<div class="us-row' + (u.alive ? '' : ' dead') + '">' +
      '<span class="us-name ' + u.side + '">' + u.name + '</span>' +
      '<span class="us-hp">' + u.hp + '/' + u.maxHp + '</span>' +
      '<span class="us-energy"><i style="width:' + pct + '%"></i></span>' +
      '<span class="us-e">' + u.energy + '</span>' +
      '<span class="us-fx">' + fx + '</span>' +
      '</div>';
  }).join('');
}

/* ---------- 渲染：棋盘实时战斗层（阶段 4 动画，逻辑不变） ----------
 * 后端只产出连续坐标与特效事件，这里把它们画出来，不改任何规则。
 * 关键：战斗单位 DOM 按 uid 复用，每帧只更新 transform / 血条宽度 / 一次性特效 class。 */
function boardMetrics() {
  const el = document.getElementById('board');
  const cs = getComputedStyle(el);
  const padL = parseFloat(cs.paddingLeft) || 0;
  const padT = parseFloat(cs.paddingTop) || 0;
  const gap = parseFloat(cs.columnGap || cs.gap) || 0;
  const cell = (el.clientWidth - padL * 2 - gap * (CFG.boardCols - 1)) / CFG.boardCols;
  return { padL: padL, padT: padT, gap: gap, cell: cell };
}

function createFighter(u) {
  const d = document.createElement('div');
  d.className = 'fighter ' + (u.side === 'player' ? 'player-unit' : 'enemy-unit');
  d.dataset.uid = String(u.uid);
  const base = UNIT_BY_KEY[u.key];
  const color = base && FACTIONS[base.faction] ? FACTIONS[base.faction].color : '#8c97ab';
  d.style.setProperty('--fc', color);
  d.innerHTML =
    '<div class="f-name"></div>' +
    '<div class="f-bars"><i class="f-hp"></i></div>' +
    '<div class="f-bars energy"><i class="f-energy"></i></div>' +
    '<div class="f-fx"></div>';
  return d;
}

function updateFighter(el, u, m, freshFx) {
  const x = m.padL + u.x * (m.cell + m.gap) + 4;
  const y = m.padT + u.y * (m.cell + m.gap) + 4;
  el.style.width = Math.max(20, m.cell - 8) + 'px';
  el.style.height = Math.max(20, m.cell - 8) + 'px';
  el.style.transform = 'translate(' + x + 'px,' + y + 'px)';
  el.querySelector('.f-name').textContent = u.name;
  el.querySelector('.f-hp').style.width = Math.max(0, u.hp / u.maxHp * 100) + '%';
  el.querySelector('.f-energy').style.width = (u.energy / CFG.energy.max * 100) + '%';
  el.querySelector('.f-fx').textContent = u.effects.length
    ? u.effects.map(t => EFFECT_LABEL[t] || t).join(' ') : '';
  el.classList.toggle('dead', !u.alive);

  const attacking = freshFx.some(f => (f.type === 'attack' || f.type === 'power') && f.from === u.uid);
  const casting = freshFx.some(f => f.type === 'cast' && f.uid === u.uid);
  el.classList.remove('attacking', 'casting');
  if (attacking || casting) void el.offsetWidth;
  if (attacking) el.classList.add('attacking');
  if (casting) el.classList.add('casting');

  const old = el.querySelector('.fx-text');
  if (old) old.remove();
  const dmg = freshFx.filter(f => (f.type === 'attack' || f.type === 'power') && f.to === u.uid);
  const heal = freshFx.find(f => f.type === 'heal' && f.uid === u.uid);
  const text = dmg.length ? '-' + dmg.reduce((n, f) => n + Number(f.text), 0) : (heal ? heal.text : '');
  if (text) {
    const s = document.createElement('span');
    s.className = 'fx-text' + (heal && !dmg.length ? ' heal' : '');
    s.textContent = text;
    el.appendChild(s);
  }
}

function renderBattleLayer() {
  const layer = document.getElementById('battleLayer');
  const board = document.getElementById('board');
  const inBattle = view.phase !== 'PREP';
  board.classList.toggle('in-battle', inBattle);
  if (!inBattle) {
    if (fighterEls.size) { layer.innerHTML = ''; fighterEls.clear(); }
    return;
  }
  const b = view.battle;
  const m = boardMetrics();
  const freshFx = b.fx.filter(f => b.time - f.t < 0.11);
  const seen = new Set();
  b.units.forEach(u => {
    let el = fighterEls.get(u.uid);
    if (!el) { el = createFighter(u); layer.appendChild(el); fighterEls.set(u.uid, el); }
    seen.add(u.uid);
    updateFighter(el, u, m, freshFx);
  });
  fighterEls.forEach((el, uid) => {
    if (!seen.has(uid)) { el.remove(); fighterEls.delete(uid); }
  });
}

/* 统一重画 */
function render() {
  if (!view || !CFG) {
    document.getElementById('connStatus').textContent = '后端未连接';
    document.getElementById('connStatus').className = 'conn error';
    return;
  }
  renderCells(document.getElementById('board'), 'board', view.board.length);
  renderCells(document.getElementById('bench'), 'bench', view.bench.length);
  renderShop();
  renderHeader();
  renderSynergies();
  renderSettlement();
  renderDebug();
  renderBattle();
  renderUnitStatus();
  renderBattleLayer();
  renderEnd();
}

function clearHighlights() {
  document.querySelectorAll('.cell').forEach(c => c.classList.remove('drop-ok', 'drop-bad'));
}

/* ---------- 交互：拖放摆位 ---------- */
document.addEventListener('dragstart', e => {
  const piece = e.target.closest('.piece');
  if (!piece) return;
  draggingUid = piece.dataset.uid;
  e.dataTransfer.setData('text/plain', draggingUid);
  e.dataTransfer.effectAllowed = 'move';
  setTimeout(() => piece.classList.add('dragging'), 0);
});

document.addEventListener('dragover', e => {
  const cell = e.target.closest('.cell');
  if (!cell || !draggingUid || !view) return;
  e.preventDefault();
  clearHighlights();
  const target = { zone: cell.dataset.zone, index: Number(cell.dataset.index) };
  cell.classList.add(canPlacePreview(draggingUid, target) ? 'drop-ok' : 'drop-bad');
});

document.addEventListener('drop', async e => {
  const cell = e.target.closest('.cell');
  if (!cell) return;
  e.preventDefault();
  const uid = draggingUid || e.dataTransfer.getData('text/plain');
  const target = { zone: cell.dataset.zone, index: Number(cell.dataset.index) };
  draggingUid = null;
  clearHighlights();
  await action('place', { uid: uid, target: target });
});

document.addEventListener('dragend', () => {
  draggingUid = null;
  document.querySelectorAll('.dragging').forEach(p => p.classList.remove('dragging'));
  clearHighlights();
});

/* ---------- 交互：点击与右键 ---------- */
document.addEventListener('click', async e => {
  const item = e.target.closest('.shop-item');
  if (item && item.dataset.slot !== undefined) { await action('buy', { slot: Number(item.dataset.slot) }); return; }
  if (e.target.closest('#refreshBtn')) { await action('refresh'); return; }
  if (e.target.closest('#lockBtn')) { await action('lock'); return; }
  if (e.target.closest('#debugGoldBtn')) { await action('debugGold'); return; }
  if (e.target.closest('#speedBtn')) {
    battleSpeed = battleSpeed === 1 ? 2 : (battleSpeed === 2 ? 4 : 1);
    document.getElementById('speedBtn').textContent = '播放速度 ×' + battleSpeed + '（规则步长不变）';
    if (view.phase === 'BATTLE') restartBattleTimer();
    return;
  }
  if (e.target.closest('#battleBtn')) {
    const j = await action('startBattle');
    if (j && j.ok) restartBattleTimer();
    return;
  }
  if (e.target.closest('#nextBtn')) { await action('next'); return; }
  if (e.target.closest('#restartBtn')) { await action('restart'); restartBattleTimer(); return; }
});

document.addEventListener('contextmenu', async e => {
  const piece = e.target.closest('.piece');
  if (!piece) return;
  e.preventDefault();
  await action('sell', { uid: piece.dataset.uid });
});

bootstrap();
