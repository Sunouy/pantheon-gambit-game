/* server.js —— 后端入口（只用 Node 内置模块，零依赖，不需要 npm install）
 *
 * 职责四件事：
 *   1. 静态托管 public/（前端页面、样式、脚本）
 *   2. 用 vm 加载 shared/ 的纯规则层，作为「唯一权威」执行所有状态变更
 *   3. 暴露 REST API 给前端
 *   4. 把每一局存成 saves/<gameId>.json（后续换成数据库只改这一处）
 *
 * 前后端分离的关键：前端 public/ 里**不再加载 data.js / engine.js**，
 * 只通过 /api/config 拿显示用的内容表、通过 /api/game/:id 拿状态快照、
 * 通过 /api/game/:id/action 提交动作。规则只有服务端这一份。
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const SHARED = path.join(ROOT, 'shared');
const SAVES = path.join(ROOT, 'saves');
const PORT = Number(process.env.PORT || 8080);

/* ---- 1. 加载共享规则层 ----
 * data.js / engine.js 用 const/function 声明，在 vm context 里是词法绑定，
 * 不会挂到 context 对象上，所以追加一段导出代码显式收集成 __api。
 * 这也顺带检查了「规则层不依赖 DOM / 不依赖浏览器全局」——有依赖就会在这里报错。 */
const EXPORT_NAMES = [
  'CONFIG', 'UNITS', 'UNIT_BY_KEY', 'FACTIONS', 'STAGES', 'SHOP_ODDS',
  'createGame', 'refreshShop', 'toggleShopLock', 'buyUnit', 'sellUnit',
  'combineStars', 'addGold', 'getCapacity', 'countPlayerUnits', 'getUnitStats',
  'findUnit', 'isPlayerCell', 'canPlace', 'placeUnit', 'getBoardSnapshot',
  'getBattleSnapshot', 'computeSynergies', 'spawnEnemies', 'startBattle',
  'tick', 'resolveBattle', 'resetAfterBattle', 'nextStage', 'restartGame', 'getView'
];

function loadRules() {
  const ctx = vm.createContext({ console: console });
  vm.runInContext(fs.readFileSync(path.join(SHARED, 'data.js'), 'utf8'), ctx, { filename: 'data.js' });
  vm.runInContext(fs.readFileSync(path.join(SHARED, 'engine.js'), 'utf8'), ctx, { filename: 'engine.js' });
  vm.runInContext('globalThis.__api = {' + EXPORT_NAMES.map(n => n + ':' + n).join(',') + '};', ctx);
  return ctx.__api;
}
const api = loadRules();

/* ---- 2. 会话与存档 ---- */
const games = new Map();       // gameId → state（服务端权威状态）
let seq = 0;
function newId() { return 'g' + Date.now().toString(36) + '-' + (++seq); }

function saveFile(id) { return path.join(SAVES, id + '.json'); }
function writeSave(id, state) {
  try {
    if (!fs.existsSync(SAVES)) fs.mkdirSync(SAVES, { recursive: true });
    fs.writeFileSync(saveFile(id), JSON.stringify({ gameId: id, savedAt: new Date().toISOString(), state: state }), 'utf8');
    return true;
  } catch (e) { console.error('[save] 写入失败', e.message); return false; }
}
function readSave(id) {
  try {
    const raw = fs.readFileSync(saveFile(id), 'utf8');
    return JSON.parse(raw).state;
  } catch (e) { return null; }
}
function getGame(id) {
  if (games.has(id)) return games.get(id);
  const loaded = readSave(id);           // 内存没有就从存档恢复
  if (loaded) { games.set(id, loaded); return loaded; }
  return null;
}

/* ---- 3. 动作白名单 ----
 * 前端只能提交 type + payload，不能指定要调用哪个函数，避免把规则层任意函数暴露出去。
 * 每个 handler 统一返回 { ok, reason }；state 由服务端就地修改。 */
const ACTIONS = {
  refresh:     (s, p) => api.refreshShop(s, false),
  lock:        (s, p) => api.toggleShopLock(s),
  buy:         (s, p) => api.buyUnit(s, Number(p.slot)),
  sell:        (s, p) => api.sellUnit(s, p.uid),
  place:       (s, p) => api.placeUnit(s, p.uid, p.target),
  debugGold:   (s, p) => api.addGold(s, 10),
  startBattle: (s, p) => api.startBattle(s),
  next:        (s, p) => api.nextStage(s),
  reset:       (s, p) => api.resetAfterBattle(s),
  step:        (s, p) => { const r = api.tick(s, Number(p.dt) || 0.2); return { ok: true, reason: '', over: r.over, state: r.state }; }
};
const NO_AUTOSAVE = new Set(['step']);   // 战斗每帧都推进，不必每帧落盘

/* ---- 4. HTTP 工具 ---- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream'
};
function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = '';
    req.on('data', c => { s += c; if (s.length > 1e6) reject(new Error('body too large')); });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath.split('?')[0]);
  if (rel === '/' || rel === '') rel = '/index.html';
  const full = path.resolve(PUBLIC, '.' + rel);
  if (!full.startsWith(path.resolve(PUBLIC))) { send(res, 403, { error: 'forbidden' }); return; }
  fs.readFile(full, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('404 Not Found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(buf);
  });
}

/* ---- 5. 路由 ---- */
const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
    });
    res.end();
    return;
  }
  const u = req.url || '/';
  try {
    if (u.startsWith('/api/')) {
      /* 只读：健康与内容表 */
      if (u === '/api/health' && req.method === 'GET') {
        return send(res, 200, { ok: true, version: '1.0.0', sessions: games.size, units: api.UNITS.length, stages: api.STAGES.length });
      }
      if (u === '/api/config' && req.method === 'GET') {
        return send(res, 200, {
          ok: true,
          config: api.CONFIG,
          content: {
            units: api.UNITS.map(x => ({
              key: x.key, name: x.name, cost: x.cost, faction: x.faction,
              role: x.role, hp: x.hp, atk: x.atk, as: x.as,
              skill: x.skill ? { name: x.skill.name, desc: x.skill.desc } : null
            })),
            factions: api.FACTIONS,
            stages: api.STAGES,
            shopOdds: api.SHOP_ODDS
          }
        });
      }
      if (u === '/api/saves' && req.method === 'GET') {
        let list = [];
        try {
          list = fs.readdirSync(SAVES).filter(f => f.endsWith('.json')).map(f => {
            const j = JSON.parse(fs.readFileSync(path.join(SAVES, f), 'utf8'));
            return { gameId: j.gameId, savedAt: j.savedAt, round: j.state.round, hp: j.state.hp, phase: j.state.phase };
          });
        } catch (e) { /* 目录为空时忽略 */ }
        return send(res, 200, { ok: true, saves: list });
      }

      /* 新建一局 */
      if (u === '/api/game' && req.method === 'POST') {
        const body = await readBody(req);
        const id = newId();
        const s = api.createGame();
        if (body.seed != null) { s.seed = Number(body.seed); s.rngState = Number(body.seed); api.refreshShop(s, true); }
        games.set(id, s);
        writeSave(id, s);
        return send(res, 200, { ok: true, gameId: id, view: api.getView(s) });
      }

      /* /api/game/:id/... */
      const m = u.match(/^\/api\/game\/([^/?]+)(?:\/(action|save|load))?\/?$/);
      if (m) {
        const id = m[1], sub = m[2];
        const s = getGame(id);
        if (!s) return send(res, 404, { ok: false, error: '找不到这一局：' + id });

        if (!sub && req.method === 'GET') return send(res, 200, { ok: true, gameId: id, view: api.getView(s) });
        if (sub === 'save' && req.method === 'POST') return send(res, 200, { ok: writeSave(id, s), gameId: id });
        if (sub === 'load' && req.method === 'POST') {
          const loaded = readSave(id);
          if (!loaded) return send(res, 404, { ok: false, error: '没有存档' });
          games.set(id, loaded);
          return send(res, 200, { ok: true, gameId: id, view: api.getView(loaded) });
        }
        if (sub === 'action' && req.method === 'POST') {
          const body = await readBody(req);
          if (body.type === 'restart') {
            const fresh = api.createGame();
            games.set(id, fresh);
            writeSave(id, fresh);
            return send(res, 200, { ok: true, reason: '', view: api.getView(fresh) });
          }
          const handler = ACTIONS[body.type];
          if (!handler) return send(res, 400, { ok: false, reason: '未知动作：' + body.type, view: api.getView(s) });
          const r = handler(s, body.payload || {});
          if (!NO_AUTOSAVE.has(body.type)) writeSave(id, s);
          return send(res, 200, { ok: !!r.ok, reason: r.reason || '', view: api.getView(s) });
        }
        return send(res, 405, { ok: false, error: 'method not allowed' });
      }
      return send(res, 404, { ok: false, error: 'unknown api: ' + u });
    }
    serveStatic(req, res, u);
  } catch (e) {
    console.error('[server]', e);
    send(res, 500, { ok: false, error: e.message });
  }
});

server.on('error', e => {
  if (e.code === 'EADDRINUSE') console.error('端口 ' + PORT + ' 已被占用，可用 PORT=8081 node server.js 换端口');
  else console.error(e);
});
server.listen(PORT, () => {
  console.log('万神棋局 · 后端已启动');
  console.log('  页面   http://localhost:' + PORT + '/');
  console.log('  接口   http://localhost:' + PORT + '/api/health');
  console.log('  规则层 shared/engine.js（vm 加载，权威）  存档 saves/');
});
