/* three-scene.js — 《万神棋局》3D 神域视图（v1.1 界面完善版）
 *
 * 作业要求对应：
 *   GLB 模型      → GLTFLoader 加载 /models/piece.glb（tools/make-assets.js 程序化生成，内含基础贴图）
 *   Three.js      → 本文件 + public/vendor/three.module.js（本地化，无 CDN、无 npm）
 *   基础贴图      → /textures/board.png 棋盘贴图，GLB 内嵌 piece.png 棋子贴图
 *   简单动画      → 待机浮动、连续坐标移动、攻击前冲、命中弹跳、权能金光、伤害飘字、死亡消散
 *
 * 「添加到之前的系统」：本视图不另起一套规则，仍读同一个后端 /api/game/:id 与动作白名单，
 * 与 2D 界面共享 localStorage 的 pg_gameId 和 saves/<gameId>.json 存档。
 * 界面完善：3D 投影单位标签、商店/备战席可操作区、点击选中与详情卡、羁绊面板、
 * 战斗结果横幅、结算明细、结束画面、星尘氛围与入场镜头。
 */
import * as THREE from 'three';
import { GLTFLoader } from './vendor/loaders/GLTFLoader.js';
import { OrbitControls } from './vendor/controls/OrbitControls.js';

const $ = id => document.getElementById(id);
const COLS = 8, ROWS = 4;
const sceneHost = $('scene'), fxLayer = $('fx-layer'), labelLayer = $('label-layer');

/* ---------------- 场景骨架 ---------------- */
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b1020);
scene.fog = new THREE.Fog(0x0b1020, 16, 34);

const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 100);
const CAM_HOME = new THREE.Vector3(0, 8.6, 10.4);
const CAM_START = new THREE.Vector3(0, 15.5, 19);
camera.position.copy(CAM_START);

const renderer = new THREE.WebGLRenderer({ antialias: true });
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

/* 星尘氛围：纯几何粒子，缓慢旋转，不引入贴图依赖 */
const dustPos = new Float32Array(260 * 3);
for (let i = 0; i < 260; i++) {
  dustPos[i * 3] = (Math.random() - 0.5) * 26;
  dustPos[i * 3 + 1] = Math.random() * 12 + 0.5;
  dustPos[i * 3 + 2] = (Math.random() - 0.5) * 22;
}
const dustGeo = new THREE.BufferGeometry();
dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
const dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({
  color: 0x9fb6ff, size: 0.055, transparent: true, opacity: 0.55, depthWrite: false
}));
scene.add(dust);

function worldOf(col, row) { return new THREE.Vector3(col - 3.5, 0, row - 1.5); }

/* ---------------- GLB 棋子 ---------------- */
let pieceTemplate = null;
const pieces = new Map();          // uid -> piece
let uidMeta = new Map();           // uid -> { key, star, side }
let renderKey = '';                 // 'prep' | 'battle'
let content = null, factionColor = {};

function loadGLB() {
  return new Promise((resolve, reject) => {
    new GLTFLoader().load('./models/piece.glb', g => resolve(g.scene), undefined, reject);
  });
}
function unitInfo(key) {
  return (content?.units || []).find(x => x.key === key) ||
    { name: key || '—', cost: 0, faction: '', role: '', hp: 0, atk: 0, as: 0, skill: null };
}
function colorFor(unit, side) {
  if (side === 'enemy') return new THREE.Color(0xc05a5a);
  const u = (content?.units || []).find(x => x.key === unit.key);
  return new THREE.Color((u && factionColor[u.faction]) || 0x6f9cf0);
}

function makePiece(unit, col, row, side, star, uid) {
  const outer = new THREE.Group();
  outer.userData.uid = uid;
  const model = pieceTemplate.clone(true);
  model.userData.uid = uid;
  const mat = pieceTemplate.getObjectByProperty('isMesh', true).material.clone();
  mat.color.copy(colorFor(unit, side));
  mat.emissive = new THREE.Color(0x000000);
  mat.emissiveIntensity = 0;
  model.traverse(o => { if (o.isMesh) { o.material = mat; o.castShadow = true; o.receiveShadow = true; } });
  const baseScale = 0.78 * (1 + 0.13 * ((star || 1) - 1));
  model.scale.setScalar(baseScale);
  outer.add(model);

  const c = colorFor(unit, side);
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.34, 0.43, 32),
    new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.012;
  outer.add(ring);
  const sel = new THREE.Mesh(new THREE.RingGeometry(0.46, 0.54, 32),
    new THREE.MeshBasicMaterial({ color: 0xffe9a8, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }));
  sel.rotation.x = -Math.PI / 2; sel.position.y = 0.014;
  outer.add(sel);

  const p = worldOf(col, row);
  outer.position.set(p.x, 0, p.z);
  model.rotation.y = (side === 'enemy' ? Math.PI : 0) + Math.random() * 0.3;
  scene.add(outer);

  // 跟随投影的 HTML 标签：名称 / 星级 / 生命条 / 权能槽
  const info = unitInfo(unit.key);
  const label = document.createElement('div');
  label.className = 'unit-label' + (side === 'enemy' ? ' enemy' : '');
  label.innerHTML = '<div class="ul-name">' + info.name + '<span class="star">' +
    '★'.repeat(Math.min(3, star || 1)) + '</span></div>' +
    '<div class="ul-bar hp"><i style="width:100%"></i></div>' +
    '<div class="ul-bar en"><i style="width:0%"></i></div>';
  labelLayer.appendChild(label);

  return {
    group: outer, model, mat, ring, sel, label,
    hpEl: label.querySelector('.ul-bar.hp i'), enEl: label.querySelector('.ul-bar.en i'),
    target: new THREE.Vector3(p.x, 0, p.z), dead: false, pulse: 0, lunge: 0, bump: 0,
    phase: Math.random() * Math.PI * 2, star: star || 1, side, baseScale
  };
}
function removePiece(p) { scene.remove(p.group); p.label.remove(); }
function clearPieces() { pieces.forEach(removePiece); pieces.clear(); }

/* 收集 uid -> { key, star, side }：战斗快照不带 star，需由准备阶段沿用 */
function collectMeta(v) {
  const m = new Map();
  const add = (u, side) => { if (u) m.set(u.uid, { key: u.key, star: u.star || 1, side }); };
  (v.board || []).forEach(u => add(u, 'player'));
  (v.bench || []).forEach(u => add(u, 'player'));
  (v.enemies || []).forEach(u => add(u, 'enemy'));
  (v.battle?.units || []).forEach(u => {
    const old = m.get(u.uid) || {};
    m.set(u.uid, { key: u.key, star: old.star || 1, side: u.side });
  });
  uidMeta = m;
}

function syncPieces(v) {
  if (!pieceTemplate) return;
  const key = v.phase === 'BATTLE' ? 'battle' : 'prep';
  if (key !== renderKey) { clearPieces(); renderKey = key; }
  let list;
  if (key === 'battle') {
    list = v.battle.units.map(u => {
      const m = uidMeta.get(u.uid) || {};
      return { uid: u.uid, key: u.key, side: u.side, star: m.star || 1,
               x: u.x, y: u.y, alive: u.alive, energy: u.energy, hp: u.hp, maxHp: u.maxHp };
    });
  } else {
    list = [];
    (v.board || []).forEach((u, i) => {
      if (!u) return;
      const row = Math.floor(i / COLS);
      if (row < 2) return;
      list.push({ uid: u.uid, key: u.key, side: 'player', star: u.star || 1,
                  x: i % COLS, y: row, alive: true, energy: 0, hp: 1, maxHp: 1 });
    });
    (v.enemies || []).forEach(u => list.push({
      uid: u.uid, key: u.key, side: 'enemy', star: u.star || 1,
      x: u.col, y: u.row, alive: true, energy: 0, hp: 1, maxHp: 1
    }));
  }
  const seen = new Set();
  for (const u of list) {
    seen.add(u.uid);
    const p = worldOf(u.x, u.y);
    let piece = pieces.get(u.uid);
    if (!piece) {
      piece = makePiece(u, u.x, u.y, u.side, u.star, u.uid);
      pieces.set(u.uid, piece);
    }
    piece.target.set(p.x, 0, p.z);
    piece.alive = u.alive;
    if (u.maxHp > 0) piece.hpEl.style.width = Math.max(0, Math.min(100, u.hp / u.maxHp * 100)) + '%';
    piece.enEl.style.width = Math.max(0, Math.min(100, (u.energy || 0))) + '%';
    if (u.energy >= 100 && u.alive) piece.pulse = Math.max(piece.pulse, 0.6);
    if (!u.alive && !piece.dead) { piece.dead = true; piece.label.classList.add('dead'); }
  }
  for (const uid of [...pieces.keys()]) if (!seen.has(uid)) {
    removePiece(pieces.get(uid)); pieces.delete(uid);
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
      const a = pieces.get(actor); if (a) a.lunge = 1;
      const t = pieces.get(f.to ?? f.from); if (t) t.bump = 1;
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

/* ---------------- 选中 / 悬停 / 棋盘点击 ---------------- */
const raycaster = new THREE.Raycaster(), pointer = new THREE.Vector2();
let selectedUid = null, hoveredUid = null, downPos = null;
function setPointer(e) {
  pointer.set(e.clientX / window.innerWidth * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
}
function pickUid() {
  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObjects([...pieces.values()].map(p => p.group), true);
  for (const h of hits) {
    let o = h.object;
    while (o) { if (o.userData && o.userData.uid != null) return o.userData.uid; o = o.parent; }
  }
  return null;
}
renderer.domElement.addEventListener('pointermove', e => {
  setPointer(e);
  hoveredUid = pickUid();
  renderer.domElement.style.cursor = hoveredUid != null ? 'pointer' : 'grab';
});
renderer.domElement.addEventListener('pointerdown', e => { downPos = { x: e.clientX, y: e.clientY }; });
renderer.domElement.addEventListener('pointerup', e => {
  if (!downPos || Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 5) { downPos = null; return; }
  downPos = null;
  setPointer(e);
  const uid = pickUid();
  if (uid != null) { selectedUid = uid; showUnitCard(uid); return; }
  raycaster.setFromCamera(pointer, camera);
  const hit = raycaster.intersectObject(board, false)[0];
  if (hit) handleBoardClick(hit.point);
});
function handleBoardClick(point) {
  if (view?.phase !== 'PREP') { toast('只能在准备阶段摆位'); return; }
  const col = Math.floor(point.x + 4), row = Math.floor(point.z + 2);
  if (col < 0 || col >= COLS || row < 0 || row >= ROWS) return;
  if (row < 2) { toast('上两行是敌方区，不能摆位'); return; }
  if (selectedUid == null) { toast('先在备战席或棋盘上选中一枚棋子'); return; }
  action('place', { uid: selectedUid, target: { zone: 'board', index: row * COLS + col } });
}

function showUnitCard(uid) {
  const m = uidMeta.get(uid);
  if (!m) { $('unitCard').classList.add('hide'); return; }
  const u = unitInfo(m.key), f = factionColor[u.faction] || '#6f9cf0';
  const p = pieces.get(uid);
  const inBattle = view?.phase === 'BATTLE';
  const hpTxt = inBattle && p
    ? Math.round(p.hpEl.style.width.replace('%', '') || 100) + '% 生命'
    : u.hp + ' 生命';
  $('unitCard').classList.remove('hide');
  $('unitCard').innerHTML =
    '<div class="uc-title"><span class="dot" style="display:inline-block;width:9px;height:9px;border-radius:50%;background:' + f + ';margin-right:6px"></span>' +
      u.name + ' <span style="color:#ffd97a">' + '★'.repeat(m.star) + '</span></div>' +
    '<div class="uc-row"><span>阵营 / 定位</span><b>' + (content?.factions?.[u.faction]?.name || '—') + ' · ' + (u.role || '—') + '</b></div>' +
    '<div class="uc-row"><span>费用</span><b>' + u.cost + ' 金</b></div>' +
    '<div class="uc-row"><span>攻击 / 攻速</span><b>' + u.atk + ' / ' + u.as + '</b></div>' +
    '<div class="uc-row"><span>当前</span><b>' + hpTxt + '</b></div>' +
    (u.skill ? '<div class="uc-skill"><b>' + u.skill.name + '</b><br>' + u.skill.desc + '</div>' : '') +
    '<div style="margin-top:6px;color:#7f8bab">点棋盘我方区格子上场 / 互换</div>';
}
function updateRings(t) {
  pieces.forEach((p, uid) => {
    const on = uid === selectedUid, hov = uid === hoveredUid;
    const target = on ? 0.75 + Math.sin(t * 4) * 0.2 : hov ? 0.42 : 0;
    p.sel.material.opacity += (target - p.sel.material.opacity) * 0.2;
    p.label.classList.toggle('sel', on);
  });
}

/* ---------------- 动画循环 ---------------- */
const clock = new THREE.Clock();
let introT = 0;
function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;
  if (introT < 1) {
    introT = Math.min(1, introT + dt / 1.6);
    const e = 1 - Math.pow(1 - introT, 3);
    camera.position.lerpVectors(CAM_START, CAM_HOME, e);
  }
  dust.rotation.y += dt * 0.012;
  glow.material.opacity = 0.10 + Math.sin(t * 0.8) * 0.03;

  pieces.forEach((p, uid) => {
    const g = p.group;
    if (p.dead) {
      g.scale.multiplyScalar(1 - dt * 2.2);
      g.position.y -= dt * 0.35;
      p.mat.transparent = true;
      p.mat.opacity = Math.max(0, (p.mat.opacity ?? 1) - dt * 1.6);
      p.label.style.display = 'none';
      if (g.scale.x < 0.03 || p.mat.opacity <= 0) { removePiece(p); pieces.delete(uid); }
      return;
    }
    g.position.x += (p.target.x - g.position.x) * Math.min(1, dt * 7);
    g.position.z += (p.target.z - g.position.z) * Math.min(1, dt * 7);
    g.position.y = Math.sin(t * 1.9 + p.phase) * 0.035;
    if (p.lunge > 0) {
      p.lunge = Math.max(0, p.lunge - dt * 4);
      const d = new THREE.Vector3().subVectors(p.target, g.position).setY(0);
      if (d.lengthSq() > 0.001) d.normalize();
      else d.set(0, 0, p.side === 'player' ? -1 : 1);
      g.position.addScaledVector(d, Math.sin(p.lunge * Math.PI) * 0.12);
    }
    if (p.bump > 0) {
      p.bump = Math.max(0, p.bump - dt * 4);
      p.model.scale.setScalar(p.baseScale * (1 + p.bump * 0.14));
    }
    if (p.pulse > 0) {
      p.pulse = Math.max(0, p.pulse - dt * 1.8);
      p.mat.emissive.setHex(0xffcc66);
      p.mat.emissiveIntensity = p.pulse * 0.85;
    }
    p.model.rotation.y += dt * 0.12 * (p.side === 'player' ? 1 : -1);
    // 标签跟随投影
    const v3 = g.position.clone(); v3.y += 1.06; v3.project(camera);
    if (v3.z < -1 || v3.z > 1) { p.label.style.display = 'none'; }
    else {
      p.label.style.display = '';
      p.label.style.left = (v3.x * 0.5 + 0.5) * window.innerWidth + 'px';
      p.label.style.top = (-v3.y * 0.5 + 0.5) * window.innerHeight + 'px';
    }
  });
  updateRings(t);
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
let bannerTimer = null, lastBannerKey = '';

async function api(path, opts) { return (await fetch(path, opts)).json(); }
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
  el.style.left = '50%'; el.style.top = '76%';
  fxLayer.appendChild(el); setTimeout(() => el.remove(), 1600);
}
function showBanner(title, sub) {
  $('bannerTitle').textContent = title;
  $('bannerSub').textContent = sub;
  $('banner').classList.add('show');
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => $('banner').classList.remove('show'), 2800);
}

/* ---- HUD / 羁绊 / 商店 / 备战席 / 结算 ---- */
function syncSynergies(v) {
  $('synList').innerHTML = (v.synergies || []).map(s => {
    const next = s.next || s.tiers[s.tiers.length - 1];
    return '<div class="syn-item ' + (s.tier ? 'on' : '') + '">' +
      '<span class="dot" style="background:' + s.color + '"></span>' +
      '<span class="nm">' + s.name + '</span><span class="cnt">' + s.count + '/' + next + '</span>' +
      (s.tier ? '<span class="bonus">+' + s.bonus + '</span>' : '') + '</div>';
  }).join('');
}
function syncDock(v) {
  const prep = v.phase === 'PREP';
  $('dock').classList.toggle('hide', !prep);
  $('battleDockHint').classList.toggle('hide', prep);
  if (!prep) return;
  $('btnRefresh').disabled = v.gold < 2;
  $('btnLock').textContent = v.shopLocked ? '已锁定 · 点击解锁' : '锁定商店';
  $('btnLock').classList.toggle('locked', !!v.shopLocked);
  const owned = key => [...(v.board || []), ...(v.bench || [])].filter(Boolean).filter(u => u.key === key).length;
  $('shopRow').innerHTML = (v.shop || []).map((key, i) => {
    if (!key) return '<div class="shop-card empty"><div class="sc-name">已售出</div></div>';
    const u = unitInfo(key), f = factionColor[u.faction] || '#6f9cf0';
    return '<div class="shop-card" data-slot="' + i + '">' +
      '<div class="sc-name"><span class="sc-cost">' + u.cost + '金</span>' + u.name + '</div>' +
      '<div class="sc-meta"><span class="dot" style="display:inline-block;width:7px;height:7px;border-radius:50%;background:' + f + '"></span>' +
      (content?.factions?.[u.faction]?.name || '') + ' · 已有 ' + owned(key) + '</div></div>';
  }).join('');
  $('shopRow').querySelectorAll('.shop-card[data-slot]').forEach(el => {
    el.onclick = () => action('buy', { slot: Number(el.dataset.slot) });
  });
  $('benchRow').innerHTML = (v.bench || []).map((u, i) => {
    if (!u) return '<div class="bench-cell" data-bench="' + i + '">空</div>';
    const info = unitInfo(u.key);
    return '<div class="bench-cell filled' + (selectedUid === u.uid ? ' picked' : '') + '" data-bench="' + i + '">' +
      info.name + ' ' + '★'.repeat(u.star || 1) + '</div>';
  }).join('');
  $('benchRow').querySelectorAll('.bench-cell[data-bench]').forEach(el => {
    el.onclick = () => {
      const i = Number(el.dataset.bench), u = (view.bench || [])[i];
      if (u) { selectedUid = u.uid; showUnitCard(u.uid); syncDock(view); return; }
      if (selectedUid == null) { toast('先选中一枚棋子'); return; }
      const onBoard = (view.board || []).some(x => x && x.uid === selectedUid);
      if (!onBoard) { toast('选中的棋子已在备战席'); return; }
      action('place', { uid: selectedUid, target: { zone: 'bench', index: i } });
    };
  });
}
function syncEnd(v) {
  const end = v.end;
  $('endOverlay').classList.toggle('show', !!end);
  if (!end) return;
  $('endTitle').textContent = end.result === 'VICTORY' ? '黄昏终局 · 通关' : '神性归零 · 败北';
  $('endReason').textContent = (end.reason || '') + ' · 共 ' + v.round + ' 关 · 剩余神性 ' + v.hp;
}
function applyView(v) {
  view = v;
  collectMeta(v);
  syncPieces(v);
  consumeFx(v);
  $('hRound').textContent = v.round;
  $('hStage').textContent = v.stage?.name || '—';
  $('hGold').textContent = v.gold;
  $('hHp').textContent = v.hp;
  $('hCap').textContent = v.onBoard + '/' + v.capacity;
  $('hPhase').textContent = v.phase;
  $('bTime').textContent = (v.battle?.time ?? 0).toFixed(1) + 's';
  $('bPlayer').textContent = v.battle?.playerAlive ?? 0;
  $('bEnemy').textContent = v.battle?.enemyAlive ?? 0;
  $('bCasts').textContent = v.battle?.casts ?? 0;
  $('bResult').textContent = v.battle?.result || '—';
  syncSynergies(v);
  syncDock(v);
  syncEnd(v);
  const isBattle = v.phase === 'BATTLE';
  $('btnBattle').disabled = v.phase !== 'PREP' || v.onBoard === 0;
  $('btnStep').disabled = !isBattle;
  $('btnNext').disabled = (v.phase !== 'RESULT' && v.phase !== 'SETTLE') && !v.end;
  if (selectedUid != null && !uidMeta.has(selectedUid)) { selectedUid = null; $('unitCard').classList.add('hide'); }
  if (selectedUid != null) showUnitCard(selectedUid);

  // 战斗结果横幅（同一结果只弹一次）
  const b = v.battle;
  if (b?.over && b.result && b.result !== '进行中') {
    const k = v.round + '|' + b.result + '|' + b.time;
    if (k !== lastBannerKey) {
      lastBannerKey = k;
      const title = b.result === 'WIN' || b.result === '胜利' ? '胜利' :
                    b.result === 'LOSE' || b.result === '失败' ? '败北' :
                    b.result === 'DRAW' || b.result === '平局' ? '平局' : b.result;
      let sub = b.time.toFixed(1) + 's · ' + (b.reason || '');
      const s = v.lastSettlement;
      if (s && (v.phase === 'RESULT' || v.phase === 'SETTLE')) sub += ' · +' + s.goldGain + ' 金' + (s.damage ? ' · 神性 -' + s.damage : '');
      showBanner(title, sub);
    }
  }
  if (v.phase === 'PREP') lastBannerKey = '';
  if (autoTimer && (!isBattle || v.battle?.over)) stopAuto();
}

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

/* ---------------- 按钮 ---------------- */
$('btnBattle').onclick = async () => {
  if (!view || view.phase !== 'PREP') return;
  if (view.onBoard === 0) { toast('先用备战席把棋子摆到棋盘上'); return; }
  const r = await action('startBattle');
  if (r?.ok) startAuto();
};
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
$('btnRefresh').onclick = () => action('refresh');
$('btnLock').onclick = () => action('lock');
$('btnRestart').onclick = () => { stopAuto(); action('restart'); };
$('btnNew').onclick = async () => {
  stopAuto(); seenFx.clear(); clearPieces(); selectedUid = null; lastBannerKey = '';
  const r = await api('/api/game', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  gameId = r.gameId; localStorage.setItem('pg_gameId', gameId);
  applyView(r.view);
};
$('btnCam').onclick = () => { introT = 1; camera.position.copy(CAM_HOME); controls.target.set(0, 0, 0); controls.update(); };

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
