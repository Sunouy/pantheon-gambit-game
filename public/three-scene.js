/* three-scene.js — 《万神棋局》3D 神域视图
 *
 * 作业要求对应：
 *   GLB 模型      → GLTFLoader 加载 /models/piece.glb（tools/make-assets.js 程序化生成，内含基础贴图）
 *   Three.js      → 本文件 + public/vendor/three.module.js（本地化，无 CDN、无 npm）
 *   基础贴图      → /textures/board.png 棋盘贴图，GLB 内嵌 piece.png 棋子贴图
 *   简单动画      → 待机浮动、连续坐标移动、攻击前冲、权能金光、伤害飘字、死亡消散
 *
 * 「添加到之前的系统」：本视图不另起一套规则，仍读同一个后端 /api/game/:id 与动作白名单，
 * 与 2D 界面共享 localStorage 的 pg_gameId 和 saves/<gameId>.json 存档。
 */
import * as THREE from 'three';
import { GLTFLoader } from './vendor/loaders/GLTFLoader.js';
import { OrbitControls } from './vendor/controls/OrbitControls.js';

/* ---------------- 场景骨架 ---------------- */
const COLS = 8, ROWS = 4;
const sceneHost = document.getElementById('scene');
const fxLayer = document.getElementById('fx-layer');
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b1020);
scene.fog = new THREE.Fog(0x0b1020, 16, 32);

const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 100);
const CAM_HOME = new THREE.Vector3(0, 8.6, 10.4);
camera.position.copy(CAM_HOME);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
sceneHost.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minDistance = 6;
controls.maxDistance = 24;
controls.maxPolarAngle = Math.PI * 0.47;
controls.target.set(0, 0, 0);

scene.add(new THREE.HemisphereLight(0x9fb6ff, 0x1b2033, 1.35));
const sun = new THREE.DirectionalLight(0xffe9c4, 1.6);
sun.position.set(5, 11, 6);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -8; sun.shadow.camera.right = 8;
sun.shadow.camera.top = 8; sun.shadow.camera.bottom = -8;
scene.add(sun);
const rim = new THREE.PointLight(0xe5c87a, 0.9, 30);
rim.position.set(-4, 5, -4);
scene.add(rim);

/* 棋盘：PlaneGeometry(8,4) 与 board.png 的 8x4 格一一对应；
 * 格子中心 x = col-3.5、z = row-1.5，row 0/1 敌方区（远），row 2/3 我方区（近）。 */
const boardMat = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0.05 });
new THREE.TextureLoader().load('./textures/board.png', t => {
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  boardMat.map = t; boardMat.needsUpdate = true;
});
const board = new THREE.Mesh(new THREE.PlaneGeometry(COLS, ROWS), boardMat);
board.rotation.x = -Math.PI / 2;
board.position.y = 0.002;
board.receiveShadow = true;
scene.add(board);
const base = new THREE.Mesh(
  new THREE.BoxGeometry(COLS + 0.6, 0.3, ROWS + 0.6),
  new THREE.MeshStandardMaterial({ color: 0x1a2238, roughness: 0.7, metalness: 0.25 })
);
base.position.y = -0.16;
base.receiveShadow = true;
scene.add(base);
const glow = new THREE.Mesh(
  new THREE.RingGeometry(6.6, 7.0, 64),
  new THREE.MeshBasicMaterial({ color: 0xe5c87a, transparent: true, opacity: 0.12, side: THREE.DoubleSide })
);
glow.rotation.x = -Math.PI / 2; glow.position.y = -0.3;
scene.add(glow);

function worldOf(col, row) { return new THREE.Vector3(col - 3.5, 0, row - 1.5); }

/* ---------------- GLB 棋子 ---------------- */
let pieceTemplate = null;
const pieces = new Map();          // uid -> { group, mat, target, dead, pulse, lunge, phase, star, side }
let renderKey = '';                 // 'prep' | 'battle'，切换时重建
let content = null;                 // /api/config 的显示用内容表
let factionColor = {};

function loadGLB() {
  return new Promise((resolve, reject) => {
    new GLTFLoader().load('./models/piece.glb',
      g => resolve(g.scene), undefined, e => reject(e));
  });
}

function colorFor(unit, side) {
  if (side === 'enemy') return new THREE.Color(0xc05a5a);
  const u = (content?.units || []).find(x => x.key === unit.key);
  const f = u && factionColor[u.faction];
  return new THREE.Color(f || 0x6f9cf0);
}

function makePiece(unit, col, row, side, star) {
  const group = pieceTemplate.clone(true);
  const mat = pieceTemplate.getObjectByProperty('isMesh', true).material.clone();
  mat.color.copy(colorFor(unit, side));
  mat.emissive = new THREE.Color(0x000000);
  mat.emissiveIntensity = 0;
  group.traverse(o => { if (o.isMesh) { o.material = mat; o.castShadow = true; o.receiveShadow = true; } });
  const s = 0.78 * (1 + 0.13 * ((star || 1) - 1));
  group.scale.setScalar(s);
  const p = worldOf(col, row);
  group.position.set(p.x, 0, p.z);
  group.rotation.y = (side === 'enemy' ? Math.PI : 0) + Math.random() * 0.3;
  scene.add(group);
  return { group, mat, target: new THREE.Vector3(p.x, 0, p.z), dead: false, pulse: 0,
           lunge: 0, phase: Math.random() * Math.PI * 2, star: star || 1, side };
}

function clearPieces() {
  pieces.forEach(p => scene.remove(p.group));
  pieces.clear();
}

/* 把 view 变成场景里的棋子集合 */
function syncPieces(v) {
  if (!pieceTemplate) return;
  const key = v.phase === 'BATTLE' ? 'battle' : 'prep';
  if (key !== renderKey) { clearPieces(); renderKey = key; }
  let list;
  if (key === 'battle') {
    list = v.battle.units.map(u => ({
      uid: u.uid, key: u.key, side: u.side, star: 1,
      x: u.x, y: u.y, alive: u.alive, energy: u.energy
    }));
  } else {
    list = [];
    v.board.forEach((u, i) => {
      if (!u) return;
      const row = Math.floor(i / COLS), col = i % COLS;
      if (row < 2) return;
      list.push({ uid: u.uid, key: u.key, side: 'player', star: u.star || 1, x: col, y: row, alive: true, energy: 0 });
    });
    (v.enemies || []).forEach(u => list.push({
      uid: u.uid, key: u.key, side: 'enemy', star: u.star || 1,
      x: u.col, y: u.row, alive: true, energy: 0
    }));
  }
  const seen = new Set();
  for (const u of list) {
    seen.add(u.uid);
    const p = worldOf(u.x, u.y);
    let piece = pieces.get(u.uid);
    if (!piece) {
      piece = makePiece(u, u.x, u.y, u.side, u.star);
      pieces.set(u.uid, piece);
    }
    piece.target.set(p.x, 0, p.z);
    piece.alive = u.alive;
    if (u.energy >= 100 && u.alive) piece.pulse = Math.max(piece.pulse, 0.6);
    if (!u.alive && !piece.dead) piece.dead = true;
  }
  // 消失的单位（换局 / 重开）也清掉
  for (const uid of [...pieces.keys()]) if (!seen.has(uid)) {
    scene.remove(pieces.get(uid).group); pieces.delete(uid);
  }
}

/* ---------------- 特效：飘字 / 金光 / 前冲 ---------------- */
const seenFx = new Set();
function screenPos(uid) {
  const p = pieces.get(uid);
  if (!p) return null;
  const v3 = p.group.position.clone(); v3.y += 0.95;
  v3.project(camera);
  return { x: (v3.x * 0.5 + 0.5) * window.innerWidth, y: (-v3.y * 0.5 + 0.5) * window.innerHeight };
}
function popText(uid, text, cls) {
  const s = screenPos(uid);
  if (!s) return;
  const el = document.createElement('div');
  el.className = 'fx-text ' + cls;
  el.textContent = text;
  el.style.left = s.x + 'px'; el.style.top = s.y + 'px';
  fxLayer.appendChild(el);
  setTimeout(() => el.remove(), 950);
}
function consumeFx(v) {
  for (const f of (v.battle?.fx || [])) {
    const key = [f.t, f.type, f.from, f.to, f.uid, f.text].join('|');
    if (seenFx.has(key)) continue;
    seenFx.add(key);
    const actor = f.from ?? f.uid;
    if (f.type === 'attack' || f.type === 'power') {
      popText(f.to ?? f.from, f.text, f.type === 'power' ? 'power' : 'dmg');
      const p = pieces.get(actor); if (p) p.lunge = 1;
    } else if (f.type === 'cast') {
      popText(actor, '✦ ' + f.text, 'cast');
      const p = pieces.get(actor); if (p) p.pulse = 1;
    } else if (f.type === 'heal') {
      popText(f.uid, '+' + f.text, 'heal');
    } else if (f.type === 'death') {
      popText(f.uid, '消散', 'death');
    }
  }
  if (seenFx.size > 800) seenFx.clear();
}

/* ---------------- 动画循环 ---------------- */
const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;
  pieces.forEach((p, uid) => {
    const g = p.group;
    if (p.dead) {
      g.scale.multiplyScalar(1 - dt * 2.2);
      g.position.y -= dt * 0.35;
      p.mat.transparent = true;
      p.mat.opacity = Math.max(0, (p.mat.opacity ?? 1) - dt * 1.6);
      if (g.scale.x < 0.03 || p.mat.opacity <= 0) { scene.remove(g); pieces.delete(uid); }
      return;
    }
    // 平滑移动到规则层给出的连续坐标（战斗）或格子坐标（准备）
    g.position.x += (p.target.x - g.position.x) * Math.min(1, dt * 7);
    g.position.z += (p.target.z - g.position.z) * Math.min(1, dt * 7);
    g.position.y = Math.sin(t * 1.9 + p.phase) * 0.035;
    // 攻击前冲：朝目标方向轻推一下再回弹
    if (p.lunge > 0) {
      p.lunge = Math.max(0, p.lunge - dt * 4);
      const d = new THREE.Vector3().subVectors(p.target, g.position).setY(0);
      if (d.lengthSq() > 0.001) d.normalize();
      else d.set(0, 0, p.side === 'player' ? -1 : 1);
      g.position.addScaledVector(d, Math.sin(p.lunge * Math.PI) * 0.12);
    }
    // 权能金光脉冲
    if (p.pulse > 0) {
      p.pulse = Math.max(0, p.pulse - dt * 1.8);
      p.mat.emissive.setHex(0xffcc66);
      p.mat.emissiveIntensity = p.pulse * 0.85;
    }
    g.rotation.y += dt * 0.12 * (p.side === 'player' ? 1 : -1);
  });
  controls.update();
  renderer.render(scene, camera);
}
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

/* ---------------- 与既有后端联动 ---------------- */
let gameId = null, view = null, busy = false, autoTimer = null, autoSpeed = 1;
const $ = id => document.getElementById(id);

async function api(path, opts) {
  const r = await fetch(path, opts);
  return r.json();
}
async function action(type, payload) {
  if (busy || !gameId) return;
  busy = true;
  try {
    const r = await api('/api/game/' + gameId + '/action', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, payload: payload || {} })
    });
    if (r.view) applyView(r.view);
    if (!r.ok && r.reason) toast(r.reason);
    return r;
  } catch (e) { toast('接口请求失败：' + e.message); }
  finally { busy = false; }
}
function toast(msg) {
  const el = document.createElement('div');
  el.className = 'fx-text cast';
  el.textContent = msg;
  el.style.left = '50%'; el.style.top = '68%';
  fxLayer.appendChild(el); setTimeout(() => el.remove(), 1600);
}

function applyView(v) {
  view = v;
  syncPieces(v);
  consumeFx(v);
  $('hRound').textContent = v.round;
  $('hStage').textContent = v.stage?.name || '—';
  $('hGold').textContent = v.gold;
  $('hHp').textContent = v.hp;
  $('hPhase').textContent = v.phase;
  $('bTime').textContent = (v.battle?.time ?? 0).toFixed(1) + 's';
  $('bPlayer').textContent = v.battle?.playerAlive ?? 0;
  $('bEnemy').textContent = v.battle?.enemyAlive ?? 0;
  $('bCasts').textContent = v.battle?.casts ?? 0;
  $('bResult').textContent = v.battle?.result || '—';
  const isBattle = v.phase === 'BATTLE';
  $('btnBattle').disabled = !isBattleStartable(v);
  $('btnStep').disabled = !isBattle;
  $('btnNext').disabled = v.phase !== 'SETTLE' && !v.end;
  if (autoTimer && (!isBattle || v.battle?.over)) stopAuto();
}
function isBattleStartable(v) { return v.phase === 'PREP'; }

function stopAuto() {
  if (autoTimer) clearInterval(autoTimer);
  autoTimer = null;
  $('btnAuto').textContent = '自动播放 ▷';
}
function startAuto() {
  if (autoTimer) { stopAuto(); return; }
  $('btnAuto').textContent = '停止自动播放';
  autoTimer = setInterval(async () => {
    if (busy) return;
    const r = await action('step', { dt: 0.2 });
    if (r && r.view && (r.view.phase !== 'BATTLE' || r.view.battle?.over)) stopAuto();
  }, Math.round(200 / autoSpeed));
}

$('btnBattle').onclick = async () => { const r = await action('startBattle'); if (r?.ok) startAuto(); };
$('btnStep').onclick = () => action('step', { dt: 0.2 });
$('btnAuto').onclick = () => {
  if (autoTimer) { stopAuto(); return; }
  if (view?.phase !== 'BATTLE') { toast('请先点「开始战斗」'); return; }
  startAuto();
};
$('btnSpeed').onclick = () => {
  autoSpeed = autoSpeed === 1 ? 2 : autoSpeed === 2 ? 4 : 1;
  $('btnSpeed').textContent = '播放速度 ×' + autoSpeed;
  if (autoTimer) { stopAuto(); startAuto(); }
};
$('btnNext').onclick = () => action('next');
$('btnNew').onclick = async () => {
  stopAuto(); seenFx.clear(); clearPieces();
  const r = await api('/api/game', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  gameId = r.gameId; localStorage.setItem('pg_gameId', gameId);
  applyView(r.view);
};
$('btnCam').onclick = () => { camera.position.copy(CAM_HOME); controls.target.set(0, 0, 0); controls.update(); };

async function init() {
  const [cfg] = await Promise.all([
    api('/api/config').catch(() => null),
    loadGLB().then(g => { pieceTemplate = g; }).catch(e => console.error('GLB 加载失败', e))
  ]);
  if (cfg?.content) {
    content = cfg.content;
    factionColor = Object.fromEntries(Object.entries(content.factions || {}).map(([k, f]) => [k, f.color]));
  }
  gameId = localStorage.getItem('pg_gameId');
  let r = gameId ? await api('/api/game/' + gameId).catch(() => null) : null;
  if (!r || !r.ok) {
    r = await api('/api/game', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    gameId = r.gameId; localStorage.setItem('pg_gameId', gameId);
  }
  applyView(r.view);
  $('conn').textContent = '后端已连接 · 局 ' + String(gameId).slice(0, 8);
  $('loading').classList.add('hide');
  // 与 2D 界面 / 其它标签页保持同步（不自动播放时轮询）
  setInterval(async () => {
    if (busy || autoTimer) return;
    const s = await api('/api/game/' + gameId).catch(() => null);
    if (s?.ok) applyView(s.view);
  }, 2000);
  animate();
}
init().catch(e => {
  $('conn').textContent = '连接失败'; $('conn').classList.add('off');
  $('loading').textContent = '初始化失败：' + e.message + '（请先双击 run.bat 启动后端）';
  console.error(e);
});
