/* data.js —— 全部数值与内容表（前后端共享，服务端权威加载）
 * 想调平衡、改名字、加棋子，只改这个文件，不要动 engine.js 和 public/main.js。
 * 本文件不引用任何 DOM，也不依赖其它脚本；Node 与浏览器都能读。
 */

/* 全局可调参数 */
const CONFIG = {
  initialGold: 10,          // 初始金币
  initialHp: 20,            // 初始神性（血量）
  boardCols: 8,             // 棋盘列数
  boardRows: 4,             // 棋盘行数
  playerRows: [2, 3],       // 下两行为我方区
  enemyRows: [0, 1],        // 上两行为敌方区
  benchSize: 8,             // 备战席格数
  shopSize: 5,              // 商店格数
  refreshCost: 2,           // 手动刷新商店花费
  capacityBase: 3,          // 上场上限 = capacityBase + 当前关卡数
  capacityMax: 8,           // 上场上限封顶
  starMultiplier: { 1: 1, 2: 1.8, 3: 3.2 },  // 升星属性倍率
  energy: { max: 100, onAttack: 10, onHit: 5 }, // 权能槽：满自动释放
  armorBase: 0,             // 基础护甲；羁绊加成在此基础上叠加
  moveSpeed: 1.5,           // 战斗单位移动速度（格 / 游戏秒）
  attackRange: 1.05,        // 进入该曼哈顿距离才攻击，否则朝目标移动
  battleTimeout: 30,        // 战斗超时（秒）
  summonKey: 'summon_tentacle',  // 召唤物在数据表中的 key（cost:0，不会进商店）

  /* 阶段 5：结算经济 */
  incomeBase: 5,            // 每关基础收入基数
  incomePerRound: 0.5,      // 基础收入 = incomeBase + floor(round × incomePerRound)
  interestPer: 10,          // 每 10 金 +1 利息
  interestMax: 5,           // 利息上限
  defeatBase: 2,            // 战败扣神性基数
  defeatPerRound: 0.5,      // 战败扣神性 = defeatBase + floor(round/2) + 敌方存活数
  coreStarPerRounds: 3,     // 关卡核心单位星级 = 1 + floor((round-1)/3)，封顶 3
  powerStarScale: true,     // 权能伤害随星级倍率放大（待决问题 7 的采纳方案）

  seed: 20261216            // 固定随机种子，保证结果可复现
};

/* 四个神系阵营。color 只用于界面显示，规则层不读它。
 * tiers 是羁绊档位阈值，bonus 与 tiers 一一对应；effect 告诉规则层「加成怎么生效」，
 * 这样以后加阵营只改本表，engine.js 不需要认识具体阵营名。 */
const FACTIONS = {
  aesir:   { key: 'aesir',   name: '阿斯诸廷',   motif: '北欧主神与英灵',   color: '#6f9cf0', tiers: [2, 4], bonus: [20, 45], effect: 'armor',     bonusText: '全队护甲' },
  jotunn:  { key: 'jotunn',  name: '巨人血脉',   motif: '约顿海姆与霜火巨人', color: '#e2705f', tiers: [2, 4], bonus: [15, 35], effect: 'atkPct',    bonusText: '全队攻击%' },
  olympus: { key: 'olympus', name: '奥林匹斯',   motif: '希腊十二主神',     color: '#d8b45e', tiers: [2, 4], bonus: [20, 50], effect: 'powerPct',  bonusText: '权能伤害%' },
  fate:    { key: 'fate',    name: '冥府与命运', motif: '赫尔与摩伊拉',     color: '#a982d8', tiers: [2, 3], bonus: [150, 350], effect: 'deathHeal', bonusText: '敌方死亡时回复' }
};

/* 十二个棋子。as = 攻速（次/秒），攻击间隔 = 1/as 秒。
 * skill.desc 是给玩家看的描述；skill.effect 是结构化效果，engine.js 只按 type 分发，
 * 所有数值都在这个文件里，逻辑代码不写死任何技能数值。
 *
 * effect.type 一览（实现见 engine.js 的 castPower）：
 *   damage       { value, target, radius?, hits?, trueDamage? }  固定伤害
 *   damageReduce { value, duration }                             自身减伤
 *   atkBuff      { value, target, duration }                     攻击力加成
 *   asSlow       { value, target, duration }                     攻速降低
 *   stun         { target, duration }                            无法行动
 *   execute      { threshold, target }                           低于血量阈值即死
 *   summon       { hp, atk, as }                                 召唤一个战斗单位
 *   heal         { value, target }                               治疗
 * target 取值：nearest / splash / allEnemies / allAllies / lowestAlly /
 *              highestAtkEnemy / lowHpEnemies（后两者由 effect 自带条件） */
const UNITS = [
  { key: 'shield_bearer', name: '持盾英灵',     cost: 1, faction: 'aesir',   role: '守护', hp: 650,  atk: 45,  as: 1.0,
    skill: { name: '盾墙',   desc: '4 秒内减伤 30%',       effect: { type: 'damageReduce', value: 0.30, duration: 4 } } },
  { key: 'flame_servant', name: '谎焰侍者',     cost: 1, faction: 'jotunn',  role: '术士', hp: 450,  atk: 55,  as: 0.9,
    skill: { name: '焰语',   desc: '最近敌人 120 魔法伤害', effect: { type: 'damage', value: 120, target: 'nearest' } } },
  { key: 'thread_maiden', name: '纺命侍女',     cost: 1, faction: 'fate',    role: '辅助', hp: 500,  atk: 40,  as: 1.1,
    skill: { name: '断线',   desc: '目标攻速 -25%，3 秒',   effect: { type: 'asSlow', value: 0.25, target: 'nearest', duration: 3 } } },
  { key: 'thunder_lord',  name: '雷槌之主',     cost: 2, faction: 'aesir',   role: '战士', hp: 800,  atk: 70,  as: 0.8,
    skill: { name: '落雷',   desc: '目标及邻格 150 伤害',   effect: { type: 'damage', value: 150, target: 'splash', radius: 1 } } },
  { key: 'grey_eye',      name: '灰眼执政官',   cost: 2, faction: 'olympus', role: '战术', hp: 600,  atk: 65,  as: 1.0,
    skill: { name: '战意',   desc: '友军攻击 +15%，5 秒',   effect: { type: 'atkBuff', value: 0.15, target: 'allAllies', duration: 5 } } },
  { key: 'ferry_queen',   name: '渡魂女王',     cost: 2, faction: 'fate',    role: '控制', hp: 620,  atk: 50,  as: 0.9,
    skill: { name: '引渡',   desc: '血量低于 15% 的敌人即死', effect: { type: 'execute', threshold: 0.15, target: 'lowHpEnemies' } } },
  { key: 'frost_heir',    name: '霜巨人之嗣',   cost: 3, faction: 'jotunn',  role: '前排', hp: 1100, atk: 85,  as: 0.7,
    skill: { name: '霜息',   desc: '范围减速 30%，3 秒',    effect: { type: 'asSlow', value: 0.30, target: 'allEnemies', duration: 3 } } },
  { key: 'deep_shepherd', name: '深渊牧者',     cost: 3, faction: 'olympus', role: '召唤', hp: 700,  atk: 60,  as: 1.0,
    skill: { name: '潮涌',   desc: '召唤 300 生命触须',     effect: { type: 'summon', hp: 300, atk: 30, as: 1.0 } } },
  { key: 'apple_priest',  name: '金苹果祭司',   cost: 3, faction: 'olympus', role: '辅助', hp: 650,  atk: 45,  as: 1.1,
    skill: { name: '馈赠',   desc: '治疗最低血量友军 300',  effect: { type: 'heal', value: 300, target: 'lowestAlly' } } },
  { key: 'all_seeing',    name: '独眼之誓',     cost: 4, faction: 'aesir',   role: '核心', hp: 1200, atk: 110, as: 0.75,
    skill: { name: '全视',   desc: '3 段 200 真实伤害',     effect: { type: 'damage', value: 200, hits: 3, target: 'nearest', trueDamage: true } } },
  { key: 'world_liar',    name: '焚世谎者',     cost: 4, faction: 'jotunn',  role: '爆发', hp: 850,  atk: 95,  as: 1.1,
    skill: { name: '焚世谎', desc: '全场敌人 220 伤害',     effect: { type: 'damage', value: 220, target: 'allEnemies' } } },
  { key: 'three_sisters', name: '纺命三姐妹',   cost: 5, faction: 'fate',    role: '终极', hp: 1400, atk: 120, as: 0.9,
    skill: { name: '裁定',   desc: '敌方最高攻击单位 4 秒无法行动', effect: { type: 'stun', target: 'highestAtkEnemy', duration: 4 } } },

  /* 非招募单位：cost 为 0，不会出现在商店或敌方 1 费池里，只在「潮涌」召唤时生成。
   * skill 为 null，因此召唤物不会释放权能（hasPower 会排除它）。 */
  { key: 'summon_tentacle', name: '深渊触须',   cost: 0, faction: 'olympus', role: '召唤物', hp: 300, atk: 30, as: 1.0, skill: null }
];

/* 按 key 快速查表 */
const UNIT_BY_KEY = Object.fromEntries(UNITS.map(u => [u.key, u]));

/* 招募费用概率阶梯：按关卡等级取一行，依次为 1~5 费出现百分比 */
const SHOP_ODDS = {
  1: [100, 0, 0, 0, 0],
  2: [80, 20, 0, 0, 0],
  3: [65, 30, 5, 0, 0],
  4: [50, 35, 13, 2, 0],
  5: [40, 33, 20, 6, 1],
  6: [30, 30, 25, 12, 3],
  7: [20, 28, 30, 18, 4],
  8: [15, 22, 32, 23, 8]
};

/* 八重试炼：budget = 敌方阵容预算，core = 每关手工指定的核心单位，reward = 通关奖励。
 * 生成规则见 engine.js 的 spawnEnemies（预算 + 核心单位）。 */
const STAGES = [
  { id: 1, name: '灰烬回廊', budget: 3,  core: 'shield_bearer', reward: 5 },
  { id: 2, name: '断矛之野', budget: 5,  core: 'thunder_lord',  reward: 5 },
  { id: 3, name: '纺命之室', budget: 7,  core: 'ferry_queen',   reward: 6 },
  { id: 4, name: '霜息隘口', budget: 10, core: 'frost_heir',    reward: 6 },
  { id: 5, name: '金苹果园', budget: 13, core: 'apple_priest',  reward: 7 },
  { id: 6, name: '全视之塔', budget: 17, core: 'all_seeing',    reward: 7 },
  { id: 7, name: '焚世前夜', budget: 22, core: 'world_liar',    reward: 8 },
  { id: 8, name: '黄昏终局', budget: 30, core: 'three_sisters', reward: 0 }
];
