/* three-scene.js — 《万神棋局》3D 神域视图（v1.2 · 一棋子一建模）
 *
 * 作业技术栈对应：
 *   GLB 模型      → GLTFLoader 加载 /models/<unitKey>.glb（13 套专属建模，
 *                    tools/make-assets.js 程序化生成，多 mesh / 多材质 / 内嵌贴图）
 *   Three.js      → 本文件 + public/vendor/three.module.js（本地化，无 CDN、无 npm）
 *   基础贴图      → /textures/board.png 棋盘贴图、/textures/units/*.png 棋子图腾贴图
 *                    （同时内嵌进各自 GLB 的 baseColorTexture）
 *   简单动画      → 待机浮动、连续坐标移动、攻击前冲、命中弹跳、权能金光、伤害飘字、
 *                    死亡消散，以及按材质名 AnimSpin / AnimFloat / AnimPulse 驱动的部件动画
 *
 * 「添加到之前的系统」：本视图不另起一套规则，仍读同一个后端 /api/game/:id 与动作白名单，
 * 与 2D 界面共享 localStorage 的 pg_gameId 和 saves/<gameId>.json 存档。
 * 界面：3D 投影单位标签、商店/备战席、点击选中与详情卡、羁绊、回合操作指引、
 *       结算明细、规则速查、结果横幅、结束画面、神祇图鉴与独立模型检视器。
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
scene.fog = new THREE.Fog(0x0b1020, 13, 30);

/* 镜头预设：立体斜视为默认机位 —— 压低高度、拉近纵深，
 * 让棋子的侧面、格子厚度与拉长的投影都能看见，而非俯视一张平面图。 */
const CAMS = {
  depth:  { pos: [0, 5.4, 9.2],    target: [0, 0.30, 0], fov: 46,
            name: '立体斜视', desc: '低机位斜视：可见棋子侧面、立体格子厚度与拉长投影，立体感最强。' },
  tactic: { pos: [0, 12.6, 4.6],   target: [0, 0, 0],    fov: 45,
            name: '俯视战术', desc: '高机位俯视：整盘 8×4 一览无余，方便摆位与观察战场全貌。' },
  close:  { pos: [2.8, 2.9, 5.0],  target: [0, 0.45, 0], fov: 48,
            name: '近景特写', desc: '贴近前排：透视最强，可细看法线浮雕、金属高光与部件动画。' }
};
let currentCam = 'depth';
const camera = new THREE.PerspectiveCamera(CAMS.depth.fov, window.innerWidth / window.innerHeight, 0.1, 100);
const CAM_HOME = new THREE.Vector3(...CAMS.depth.pos);
const CAM_START = new THREE.Vector3(0, 12.5, 17);
camera.position.copy(CAM_START);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
sceneHost.appendChild(renderer.domElement);

/* 程序化环境贴图（equirect → PMREM）：让金属构件与浮雕产生真实反射高光，
 * 这是「贴纸看起来是 3D 的」而非一张平面图片的关键。零外部 HDR 资源。 */
function makeEnvTexture() {
  const w = 64, h = 32, d = new Uint8Array(w * h * 4);
  const spot = (u, v, cx, cy, s) =>
    Math.exp(-(((u - cx) ** 2) / (s * s) + ((v - cy) ** 2) / (s * s * 0.4)));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = x / w, v = y / h, sky = 1 - v;
    let r = 24 + sky * 44, g = 30 + sky * 52, b = 52 + sky * 76;
    const k = spot(u, v, 0.28, 0.22, 0.10) * 215 + spot(u, v, 0.72, 0.32, 0.07) * 125
            + spot(u, v, 0.50, 0.08, 0.16) * 70;
    r += k; g += k * 0.86; b += k * 0.56;
    const i = (y * w + x) * 4;
    d[i] = Math.min(255, r); d[i + 1] = Math.min(255, g);
    d[i + 2] = Math.min(255, b); d[i + 3] = 255;
  }
  const t = new THREE.DataTexture(d, w, h, THREE.RGBAFormat);
  t.mapping = THREE.EquirectangularReflectionMapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}
const pmrem = new THREE.PMREMGenerator(renderer);
const envEquirect = makeEnvTexture();
const envMap = pmrem.fromEquirectangular(envEquirect).texture;
scene.environment = envMap;
envEquirect.dispose(); pmrem.dispose();

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minDistance = 6;
controls.maxDistance = 24;
controls.maxPolarAngle = Math.PI * 0.47;
controls.target.set(0, 0, 0);

/* 强对比三点布光：弱环境光 + 斜向主光（长投影）+ 冷色轮廓光，
 * 让立体格子与棋子构件出现明确的亮面 / 暗面 / 轮廓边。 */
scene.add(new THREE.HemisphereLight(0x9fb6ff, 0x141a2c, 0.62));
const sun = new THREE.DirectionalLight(0xffe6bc, 2.45);
sun.position.set(6.5, 7.5, 4.5);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -8; sun.shadow.camera.right = 8;
sun.shadow.camera.top = 8; sun.shadow.camera.bottom = -8;
sun.shadow.camera.near = 0.5; sun.shadow.camera.far = 26;
sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.018;
scene.add(sun);
const rimLight = new THREE.DirectionalLight(0x7fa4ff, 0.85);
rimLight.position.set(-6, 4.5, -6);
scene.add(rimLight);
const rim = new THREE.PointLight(0xe5c87a, 0.7, 26);
rim.position.set(-4, 4, -4);
scene.add(rim);

/* 棋盘：底层 board.png 平面 + 32 个「有厚度」的立体格子平台。
 * 格子中心 x = col-3.5、z = row-1.5，row 0/1 敌方区（远），row 2/3 我方区（近）。
 * 格子顶面 y = TILE_TOP，棋子与所有贴地贴纸都落在顶面上；格子缝隙露出底层贴图形成暗缝，
 * 斜视角下能看见格子侧壁与厚底座，这是「棋盘不再是一张平图」的关键。 */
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

const TILE_TOP = 0.10, TILE_H = 0.10;
const tileGeo = new THREE.BoxGeometry(0.93, TILE_H, 0.93);
const tileEdgeGeo = new THREE.EdgesGeometry(tileGeo);
const tileMeshes = [];
const tileFar = new THREE.MeshStandardMaterial({ color: 0x27324f, roughness: 0.68, metalness: 0.28,
  emissive: 0x0a1226, emissiveIntensity: 0.35 });
const tileNear = new THREE.MeshStandardMaterial({ color: 0x3a3450, roughness: 0.62, metalness: 0.30,
  emissive: 0x1a1220, emissiveIntensity: 0.40 });
const edgeFar = new THREE.LineBasicMaterial({ color: 0x5d78b4, transparent: true, opacity: 0.45 });
const edgeNear = new THREE.LineBasicMaterial({ color: 0xb99a62, transparent: true, opacity: 0.50 });
for (let row = 0; row < ROWS; row++) for (let col = 0; col < COLS; col++) {
  const far = row < 2;
  const t = new THREE.Mesh(tileGeo, far ? tileFar : tileNear);
  t.position.set(col - 3.5, TILE_H / 2, row - 1.5);
  t.castShadow = true; t.receiveShadow = true;
  t.userData.tile = { col, row };
  scene.add(t); tileMeshes.push(t);
  const e = new THREE.LineSegments(tileEdgeGeo, far ? edgeFar : edgeNear);
  e.position.copy(t.position);
  scene.add(e);
}
/* 加厚底座 + 金色外框：整块棋盘成为一件有体积的实体 */
const base = new THREE.Mesh(
  new THREE.BoxGeometry(COLS + 0.8, 0.44, ROWS + 0.8),
  new THREE.MeshStandardMaterial({ color: 0x1a2238, roughness: 0.62, metalness: 0.35 })
);
base.position.y = -0.23;
base.castShadow = true; base.receiveShadow = true;
scene.add(base);
const frameMat = new THREE.MeshStandardMaterial({ color: 0x8e7340, roughness: 0.35, metalness: 0.85 });
const frameGeoH = new THREE.BoxGeometry(COLS + 0.94, 0.07, 0.10);
const frameGeoV = new THREE.BoxGeometry(0.10, 0.07, ROWS + 0.94);
for (const z of [-(ROWS + 0.94) / 2 + 0.05, (ROWS + 0.94) / 2 - 0.05]) {
  const m = new THREE.Mesh(frameGeoH, frameMat); m.position.set(0, 0.005, z); m.castShadow = true; scene.add(m);
}
for (const x of [-(COLS + 0.94) / 2 + 0.05, (COLS + 0.94) / 2 - 0.05]) {
  const m = new THREE.Mesh(frameGeoV, frameMat); m.position.set(x, 0.005, 0); m.castShadow = true; scene.add(m);
}
const glow = new THREE.Mesh(
  new THREE.RingGeometry(6.6, 7.0, 64),
  new THREE.MeshBasicMaterial({ color: 0xe5c87a, transparent: true, opacity: 0.12, side: THREE.DoubleSide })
);
glow.rotation.x = -Math.PI / 2; glow.position.y = -0.3;
scene.add(glow);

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

/* ---------------- 13 套 GLB 棋子模型 ---------------- */
const modelTemplates = new Map();   // unitKey -> THREE.Group（GLTFLoader 解析结果）
let pieceTemplate = null;           // 通用回退模板
let manifest = null;
const pieces = new Map();           // uid -> piece
let uidMeta = new Map();            // uid -> { key, star, side }
let renderKey = '';
let content = null, factionColor = {};

function loadModel(url) {
  return new Promise((resolve, reject) => {
    new GLTFLoader().load(url, g => resolve(g.scene), undefined, reject);
  });
}
async function loadAllModels(mf) {
  pieceTemplate = await loadModel('./models/piece.glb').catch(e => { console.error('回退 GLB 失败', e); return null; });
  const keys = mf ? Object.keys(mf) : (content?.units || []).map(u => u.key);
  await Promise.all(keys.map(async key => {
    try { modelTemplates.set(key, await loadModel('./models/' + key + '.glb')); }
    catch (e) { console.warn('模型加载失败，回退通用棋子：', key, e); modelTemplates.set(key, pieceTemplate); }
  }));
  console.log('已载入专属 GLB 模型：' + modelTemplates.size + ' 套');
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
function sigilUrl(key) { return './textures/units/' + key + '.png'; }

/* ---------------- 贴纸 / 材质风格 ----------------
 * 每个棋子的 GLB 内嵌 4 张 PBR 贴纸：颜色 / 浮雕法线 / 金属粗糙 / 符文辉光。
 * 三套风格只是调材质参数与徽章贴纸，不换模型、不碰规则层。 */
const decalTex = new THREE.TextureLoader().load('./textures/decal.png');
decalTex.colorSpace = THREE.SRGBColorSpace;
const shadowTex = new THREE.TextureLoader().load('./textures/shadow.png');
const SKINS = {
  relief: {
    name: '浮雕石徽', normal: 1.9, rough: 1.0, metal: 1.0, glow: 0.30,
    env: 1.0, exposure: 1.05, decal: 0.58, decalColor: 0x9fb6ff,
    desc: '强法线 + 哑光石面：图腾像从徽章里雕出来，靠侧光显出凹凸。'
  },
  gilded: {
    name: '鎏金神像', normal: 1.0, rough: 0.55, metal: 1.0, glow: 0.14,
    env: 2.1, exposure: 1.18, decal: 0.78, decalColor: 0xe5c87a,
    desc: '低粗糙 + 强环境反射：金环与浮雕边缘出现镜面高光，最像金属铸像。'
  },
  runic: {
    name: '符文辉光', normal: 0.85, rough: 0.9, metal: 0.9, glow: 1.75,
    env: 1.25, exposure: 0.98, decal: 0.92, decalColor: 0xffd88a,
    desc: '辉光贴图拉满：图腾在暗场里自发光，配合发光徽章贴纸最抓眼。'
  }
};
let currentSkin = 'relief';

/** 把当前风格落到单个材质上，并记录静态发光基准（供权能脉冲结束后恢复） */
function styleMat(m) {
  const s = SKINS[currentSkin];
  if (m.normalMap && m.normalScale) m.normalScale.set(s.normal, s.normal);
  if (m.metalnessMap) m.metalness = s.metal;
  if (m.roughnessMap) m.roughness = s.rough;
  if (m.emissiveMap) m.emissiveIntensity = s.glow;
  m.envMapIntensity = s.env;
  m.userData.pgEmissive = m.emissive.clone();
  m.userData.pgEmissiveIntensity = m.emissiveIntensity;
}
function setSkin(key, silent) {
  if (!SKINS[key]) return;
  currentSkin = key;
  const s = SKINS[key];
  renderer.toneMappingExposure = s.exposure;
  pieces.forEach(p => {
    p.mats.forEach(styleMat);
    p.decal.material.opacity = s.decal;
    p.decal.material.color.setHex(s.decalColor);
  });
  if (inspModel) inspModel.traverse(o => { if (o.isMesh) styleMat(o.material); });
  Object.keys(SKINS).forEach(k => $('skin_' + k).classList.toggle('active', k === key));
  $('skinDesc').textContent = s.desc;
  $('skinName').textContent = s.name;
  refreshSkinPreview();
  if (!silent) toast('贴纸风格：' + s.name);
}
/** 四张贴纸缩略预览：颜色 / 法线 / 金属粗糙 / 辉光 */
function refreshSkinPreview(key) {
  const k = key || inspKey || Object.keys(manifest || {})[0];
  if (!k || !$('skinPreview')) return;
  const mf = manifest?.[k] || {};
  const tags = [['sigil', '颜色'], ['normal', '浮雕法线'], ['orm', '金属粗糙'], ['glow', '符文辉光']];
  $('skinPreview').innerHTML = tags.map(([f, label]) =>
    '<div class="sp"><img src="./' + (mf[f] || ('textures/units/' + k + '_' + f + '.png')) +
    '" alt="' + label + '"><span>' + label + '</span></div>').join('');
}

function makePiece(unit, col, row, side, star, uid) {
  const outer = new THREE.Group();
  outer.userData.uid = uid;
  const tpl = modelTemplates.get(unit.key) || pieceTemplate;
  const model = tpl ? tpl.clone(true) : new THREE.Group();
  model.userData.uid = uid;

  // 每个 mesh 独立材质：Tint_ 按阵营/敌我染色，其余保留建模原色；AnimXxx_ 记录部件动画
  const mats = [], animParts = [];
  const c = colorFor(unit, side);
  model.traverse(o => {
    if (!o.isMesh) return;
    const m = o.material.clone();
    o.material = m;
    o.castShadow = true; o.receiveShadow = true;
    mats.push(m);
    if (m.name.startsWith('Tint_')) m.color.copy(c);
    else if (side === 'enemy') m.color.lerp(new THREE.Color(0xc05a5a), 0.28);
    styleMat(m);
    const am = /^Anim(Spin|Float|Pulse)_/.exec(m.name);
    if (am) animParts.push({ mesh: o, kind: am[1], y0: o.position.y, phase: Math.random() * 6.28 });
  });
  const baseScale = 1.00 * (1 + 0.13 * ((star || 1) - 1));
  model.scale.setScalar(baseScale);
  outer.add(model);

  const ring = new THREE.Mesh(new THREE.RingGeometry(0.34, 0.43, 32),
    new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.012;
  outer.add(ring);
  const sel = new THREE.Mesh(new THREE.RingGeometry(0.46, 0.54, 32),
    new THREE.MeshBasicMaterial({ color: 0xffe9a8, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }));
  sel.rotation.x = -Math.PI / 2; sel.position.y = 0.014;
  outer.add(sel);

  // 圆形徽章贴纸：贴在地面、随棋子移动，呼应参考图里「每枚棋子是一枚圆形徽章」
  const s = SKINS[currentSkin];
  const decal = new THREE.Mesh(new THREE.PlaneGeometry(1.12, 1.12),
    new THREE.MeshBasicMaterial({
      map: decalTex, transparent: true, opacity: s.decal, color: s.decalColor,
      depthWrite: false, side: THREE.DoubleSide
    }));
  decal.rotation.x = -Math.PI / 2; decal.position.y = 0.006;
  outer.add(decal);

  /* 接地软阴影：径向渐变黑贴片，垫在棋子与立体格子之间，
     斜视角下补足 shadowMap 的接触感，棋子像「坐」在台面上 */
  const contact = new THREE.Mesh(new THREE.PlaneGeometry(0.98, 0.98),
    new THREE.MeshBasicMaterial({
      map: shadowTex, transparent: true, opacity: 0.72, color: 0x000000,
      depthWrite: false, side: THREE.DoubleSide
    }));
  contact.rotation.x = -Math.PI / 2; contact.position.y = 0.004;
  outer.add(contact);

  const p = worldOf(col, row);
  outer.position.set(p.x, TILE_TOP, p.z);
  model.rotation.y = (side === 'enemy' ? Math.PI : 0) + Math.random() * 0.3;
  scene.add(outer);

  const info = unitInfo(unit.key);
  const label = document.createElement('div');
  label.className = 'unit-label' + (side === 'enemy' ? ' enemy' : '');
  label.innerHTML = '<div class="ul-name">' + info.name + '<span class="star">' +
    '★'.repeat(Math.min(3, star || 1)) + '</span></div>' +
    '<div class="ul-bar hp"><i style="width:100%"></i></div>' +
    '<div class="ul-bar en"><i style="width:0%"></i></div>';
  labelLayer.appendChild(label);

  return {
    group: outer, model, mats, animParts, ring, sel, decal, contact, label,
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
  if (!pieceTemplate && modelTemplates.size === 0) return;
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
  // 优先命中立体格子的顶面（斜视角下比底层平面图更符合所见即所得），缝隙处回退到 board
  const hit = raycaster.intersectObjects(tileMeshes, false)[0] ||
              raycaster.intersectObject(board, false)[0];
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
  const hpTxt = inBattle && p ? Math.round(parseFloat(p.hpEl.style.width) || 100) + '%' : '—';
  const skill = u.skill
    ? '<div class="uc-skill"><b>' + u.skill.name + '</b> · ' + u.skill.desc + '</div>' : '';
  $('unitCard').classList.remove('hide');
  $('unitCard').innerHTML =
    '<div class="uc-head"><img src="' + sigilUrl(m.key) + '" alt="">' +
      '<div><div class="uc-title"><span class="dot" style="display:inline-block;width:9px;height:9px;border-radius:50%;background:' + f + ';margin-right:5px"></span>' +
      u.name + ' <span style="color:#ffd97a">' + '★'.repeat(m.star) + '</span></div>' +
      '<div class="uc-sub">' + (content?.factions?.[u.faction]?.name || '—') + ' · ' + (u.role || '—') + ' · ' + u.cost + ' 金</div></div></div>' +
    '<div class="uc-grid">' +
      '<div class="uc-cell"><span>生命</span><b>' + u.hp + '</b></div>' +
      '<div class="uc-cell"><span>攻击</span><b>' + u.atk + '</b></div>' +
      '<div class="uc-cell"><span>射程</span><b>1</b></div>' +
      '<div class="uc-cell"><span>攻速</span><b>' + u.as + '</b></div>' +
      '<div class="uc-cell"><span>护盾</span><b>0</b></div>' +
      '<div class="uc-cell"><span>剩余攻击</span><b>' + hpTxt + '</b></div>' +
    '</div>' + skill +
    '<div class="uc-foot">模型 ' + m.key + '.glb · 点棋盘我方区格子上场 / 互换</div>';
}
function updateRings(t) {
  pieces.forEach((p, uid) => {
    const on = uid === selectedUid, hov = uid === hoveredUid;
    const target = on ? 0.75 + Math.sin(t * 4) * 0.2 : hov ? 0.42 : 0;
    p.sel.material.opacity += (target - p.sel.material.opacity) * 0.2;
    p.label.classList.toggle('sel', on);
  });
}

/* ---------------- 神祇图鉴 + 独立模型检视器 ---------------- */
let inspRenderer = null, inspScene = null, inspCam = null, inspModel = null, inspKey = null;
function initInspector() {
  const canvas = $('inspectCanvas');
  inspRenderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  inspRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  inspRenderer.setSize(220, 220, false);
  inspRenderer.outputColorSpace = THREE.SRGBColorSpace;
  inspRenderer.toneMapping = THREE.ACESFilmicToneMapping;
  inspRenderer.toneMappingExposure = 1.05;
  inspScene = new THREE.Scene();
  inspScene.environment = envMap;
  inspCam = new THREE.PerspectiveCamera(38, 1, 0.1, 50);
  inspCam.position.set(2.4, 2.1, 3.2);
  inspCam.lookAt(0, 0.55, 0);
  inspScene.add(new THREE.HemisphereLight(0xbcd0ff, 0x1b2033, 1.7));
  const d = new THREE.DirectionalLight(0xffe9c4, 1.8); d.position.set(3, 6, 4); inspScene.add(d);
  const pl = new THREE.PointLight(0xe5c87a, 0.9, 20); pl.position.set(-3, 3, -3); inspScene.add(pl);
}
function inspectModel(key) {
  const tpl = modelTemplates.get(key) || pieceTemplate;
  if (!tpl || !inspScene) return;
  if (inspModel) inspScene.remove(inspModel);
  inspModel = tpl.clone(true);
  inspModel.traverse(o => { if (o.isMesh) { o.material = o.material.clone(); styleMat(o.material); } });
  inspScene.add(inspModel);
  inspKey = key;
  refreshSkinPreview(key);
  const u = unitInfo(key), mf = manifest?.[key] || {};
  $('inspectName').textContent = u.name + (u.cost ? ' · ' + u.cost + ' 金' : ' · 召唤物');
  $('inspectMeta').innerHTML = (content?.factions?.[u.faction]?.name || '—') + ' · ' + (u.role || '—') + '<br>' +
    (mf.file || key + '.glb') + '<br>' + (mf.parts || '—') + ' 部件 / ' + (mf.tris || '—') + ' 三角面<br>' +
    '内嵌 4 张 PBR 贴纸：颜色 / 法线 / 金属粗糙 / 辉光';
  $('codexGrid').querySelectorAll('.cx-item').forEach(el => el.classList.toggle('active', el.dataset.key === key));
}
function initCodex() {
  if (!manifest) return;
  const keys = Object.keys(manifest).sort((a, b) =>
    (unitInfo(a).cost - unitInfo(b).cost) || a.localeCompare(b));
  $('codexGrid').innerHTML = keys.map(k => {
    const u = unitInfo(k), f = factionColor[u.faction] || '#6f9cf0';
    return '<div class="cx-item" data-key="' + k + '">' +
      '<img src="' + sigilUrl(k) + '" alt="">' +
      '<div class="cx-t"><div class="cx-n" style="color:' + f + '">' + u.name + '</div>' +
      '<div class="cx-m">' + (u.cost ? u.cost + ' 金 · ' : '非招募 · ') + k + '.glb</div></div></div>';
  }).join('');
  $('codexGrid').querySelectorAll('.cx-item').forEach(el => {
    el.onclick = () => inspectModel(el.dataset.key);
  });
  $('btnCodex').textContent = '◈ 神祇图鉴 · ' + keys.length + ' 套专属 GLB 建模（点击展开）';
}
$('btnCodex').onclick = () => {
  const el = $('codex');
  el.classList.toggle('show');
  if (el.classList.contains('show') && !inspKey) inspectModel(Object.keys(manifest || {})[0] || null);
};

/* ---------------- 动画循环 ---------------- */
const clock = new THREE.Clock();
let introT = 0;
function animateParts(p, dt, t) {
  for (const a of p.animParts) {
    if (a.kind === 'Spin') a.mesh.rotation.y += dt * 0.85;
    else if (a.kind === 'Float') a.mesh.position.y = a.y0 + Math.sin(t * 2.1 + a.phase) * 0.035;
    else if (a.kind === 'Pulse') a.mesh.scale.setScalar(1 + Math.sin(t * 3.4 + a.phase) * 0.09);
  }
}
function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;
  if (introT < 1) {
    introT = Math.min(1, introT + dt / 1.6);
    const e = 1 - Math.pow(1 - introT, 3);
    camera.position.lerpVectors(CAM_START, CAM_HOME, e);
    controls.target.set(0, CAMS.depth.target[1] * e, 0);
  }
  dust.rotation.y += dt * 0.012;
  glow.material.opacity = 0.10 + Math.sin(t * 0.8) * 0.03;

  pieces.forEach((p, uid) => {
    const g = p.group;
    if (p.dead) {
      g.scale.multiplyScalar(1 - dt * 2.2);
      g.position.y -= dt * 0.35;
      p.mats.forEach(m => {
        m.transparent = true;
        m.opacity = Math.max(0, (m.opacity ?? 1) - dt * 1.6);
      });
      p.decal.material.opacity = Math.max(0, p.decal.material.opacity - dt * 1.5);
      p.contact.material.opacity = Math.max(0, p.contact.material.opacity - dt * 1.5);
      p.label.style.display = 'none';
      const gone = p.mats.length ? p.mats.every(m => m.opacity <= 0) : g.scale.x < 0.03;
      if (gone || g.scale.x < 0.03) { removePiece(p); pieces.delete(uid); }
      return;
    }
    g.position.x += (p.target.x - g.position.x) * Math.min(1, dt * 7);
    g.position.z += (p.target.z - g.position.z) * Math.min(1, dt * 7);
    g.position.y = TILE_TOP + Math.sin(t * 1.9 + p.phase) * 0.035;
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
      p.mats.forEach(m => { m.emissive.setHex(0xffcc66); m.emissiveIntensity = p.pulse * 0.85; });
      p.pulsing = true;
    } else if (p.pulsing) {
      // 恢复静态辉光贴图基准，避免权能脉冲把符文发光永久刷成金色
      p.mats.forEach(m => {
        if (m.userData.pgEmissive) m.emissive.copy(m.userData.pgEmissive);
        m.emissiveIntensity = m.userData.pgEmissiveIntensity ?? 0;
      });
      p.pulsing = false;
    }
    animateParts(p, dt, t);
    p.model.rotation.y += dt * 0.20 * (p.side === 'player' ? 1 : -1);
    const v3 = g.position.clone(); v3.y += 1.24; v3.project(camera);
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

  // 图鉴检视器：仅展开时渲染，自转 + 部件动画
  if (inspRenderer && $('codex').classList.contains('show')) {
    if (inspModel) {
      inspModel.rotation.y += dt * 0.55;
      inspModel.traverse(o => {
        if (o.isMesh && /^Anim(Spin|Float|Pulse)_/.test(o.material.name)) {
          if (o.material.name.startsWith('AnimSpin')) o.rotation.y += dt * 0.9;
          else if (o.material.name.startsWith('AnimFloat')) o.position.y = Math.sin(t * 2.2) * 0.03;
          else o.scale.setScalar(1 + Math.sin(t * 3.2) * 0.08);
        }
      });
    }
    inspRenderer.render(inspScene, inspCam);
  }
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

/* ---- HUD / 指引 / 羁绊 / 商店 / 备战席 / 结算 ---- */
function syncGuide(v) {
  const phaseNames = { PREP: '布阵准备', BATTLE: '战斗进行', RESULT: '战后结算', SETTLE: '战后结算' };
  const phase = phaseNames[v.phase] || v.phase;
  $('guideHead').textContent = '第 ' + v.round + '/8 关 · ' + (v.stage?.name || '—') +
    ' · 我方 ' + (v.onBoard || 0) + ' : 敌方 ' + (v.enemies || []).length +
    ' · 当前模式：' + phase;
  const g = {
    PREP: '点击<span class="hl">商店卡片</span>购买棋子 → 在<span class="hl">备战席</span>点选棋子 → ' +
          '点 3D 棋盘<span class="hl">下两行</span>格子上场或互换；点备战席空格可把场上棋子撤回。' +
          '3 枚同名自动升星，准备好后点「开始战斗」。',
    BATTLE: '观察 3D 棋子按规则层连续坐标<span class="hl">移动、攻击、释放权能</span>。' +
            '可用「单帧推进 tick(0.2)」逐帧看，或「自动播放」×1/×2/×4 加速（步长不变）。' +
            'WebGL 不可用时会自动回退为平面棋子，规则与判定完全一致。',
    RESULT: '本场判定已完成，右侧<span class="hl">结算明细</span>列出基础收入、利息、通关奖励与神性损失。' +
            '点「下一关 / 重试本关」继续。',
    SETTLE: '本场判定已完成，点「下一关 / 重试本关」继续。'
  };
  $('guideBody').innerHTML = g[v.phase] || '点「重新开始」或「新建一局」再来一局。';
}
function syncSynergies(v) {
  const list = v.synergies || [];
  $('synList').innerHTML = list.map(s => {
    const next = s.next || s.tiers[s.tiers.length - 1];
    const pct = Math.min(100, s.count / s.tiers[s.tiers.length - 1] * 100);
    return '<div class="syn-item ' + (s.tier ? 'on' : '') + '">' +
      '<span class="dot" style="background:' + s.color + '"></span>' +
      '<span class="nm">' + s.name + '</span><span class="cnt">' + s.count + '/' + next + '</span>' +
      (s.tier ? '<span class="bonus">+' + s.bonus + '</span>' : '') + '</div>' +
      '<div class="syn-bar"><i style="width:' + pct + '%"></i></div>';
  }).join('');
  const active = list.filter(s => s.tier).length;
  $('synActive').textContent = '已激活 ' + active + ' 件';
  $('hSyn').textContent = active + '/' + list.length;
}
function syncSettle(v) {
  const s = v.lastSettlement;
  $('settleBody').classList.toggle('hide', !s);
  $('settleTag').textContent = s ? (s.result || '') : '—';
  if (!s) return;
  $('settleBody').innerHTML =
    '<div class="st-row"><span>基础收入</span><b>+' + s.income + ' 金</b></div>' +
    '<div class="st-row"><span>利息</span><b>+' + s.interest + ' 金</b></div>' +
    '<div class="st-row"><span>通关奖励</span><b>+' + s.reward + ' 金</b></div>' +
    '<div class="st-row"><span>神性损失</span><b>' + (s.damage ? '-' + s.damage : '0') + '</b></div>' +
    '<div class="st-row st-total"><span>合计获得</span><b>+' + s.goldGain + ' 金</b></div>';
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
    if (!key) return '<div class="shop-card empty"><div class="sc-txt"><div class="sc-name">已售出</div></div></div>';
    const u = unitInfo(key), f = factionColor[u.faction] || '#6f9cf0';
    return '<div class="shop-card" data-slot="' + i + '">' +
      '<img src="' + sigilUrl(key) + '" alt="">' +
      '<div class="sc-txt"><div class="sc-name"><span class="sc-cost">' + u.cost + '金</span>' + u.name + '</div>' +
      '<div class="sc-meta"><span class="dot" style="display:inline-block;width:7px;height:7px;border-radius:50%;background:' + f + '"></span>' +
      (content?.factions?.[u.faction]?.name || '') + ' · 已有 ' + owned(key) + '</div></div></div>';
  }).join('');
  $('shopRow').querySelectorAll('.shop-card[data-slot]').forEach(el => {
    el.onclick = () => action('buy', { slot: Number(el.dataset.slot) });
  });
  $('benchRow').innerHTML = (v.bench || []).map((u, i) => {
    if (!u) return '<div class="bench-cell" data-bench="' + i + '">空</div>';
    const info = unitInfo(u.key);
    return '<div class="bench-cell filled' + (selectedUid === u.uid ? ' picked' : '') + '" data-bench="' + i + '" title="' + info.name + '">' +
      '<img src="' + sigilUrl(u.key) + '" alt=""><span>' + info.name.slice(0, 2) + '★'.repeat(u.star || 1) + '</span></div>';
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
  $('hPhase').textContent = '阶段 ' + v.phase;
  $('hCasts').textContent = v.battle?.casts ?? 0;
  $('bTime').textContent = (v.battle?.time ?? 0).toFixed(1) + 's';
  $('bPlayer').textContent = v.battle?.playerAlive ?? 0;
  $('bEnemy').textContent = v.battle?.enemyAlive ?? 0;
  $('bCasts').textContent = v.battle?.casts ?? 0;
  $('bResult').textContent = v.battle?.result || '—';
  syncGuide(v);
  syncSynergies(v);
  syncDock(v);
  syncSettle(v);
  syncEnd(v);
  const isBattle = v.phase === 'BATTLE';
  $('btnBattle').disabled = v.phase !== 'PREP' || v.onBoard === 0;
  $('btnStep').disabled = !isBattle;
  $('btnNext').disabled = (v.phase !== 'RESULT' && v.phase !== 'SETTLE') && !v.end;
  if (selectedUid != null && !uidMeta.has(selectedUid)) { selectedUid = null; $('unitCard').classList.add('hide'); }
  if (selectedUid != null) showUnitCard(selectedUid);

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
$('btnRestartTop').onclick = () => { stopAuto(); seenFx.clear(); action('restart'); };
$('btnNew').onclick = async () => {
  stopAuto(); seenFx.clear(); clearPieces(); selectedUid = null; lastBannerKey = '';
  const r = await api('/api/game', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  gameId = r.gameId; localStorage.setItem('pg_gameId', gameId);
  applyView(r.view);
};
$('btnCam').onclick = () => setCam(currentCam);
/* 三套贴纸风格切换（只改材质参数与徽章贴纸，不换 GLB、不碰规则层） */
['relief', 'gilded', 'runic'].forEach(k => {
  $('skin_' + k).onclick = () => setSkin(k);
});
/* 立体镜头预设：只动相机与 fov，不改任何场景几何或规则数据 */
function setCam(key, silent) {
  const c = CAMS[key];
  if (!c) return;
  currentCam = key;
  introT = 1;
  camera.fov = c.fov; camera.updateProjectionMatrix();
  camera.position.set(...c.pos);
  controls.target.set(...c.target);
  controls.update();
  Object.keys(CAMS).forEach(k => $('cam_' + k).classList.toggle('active', k === key));
  $('camDesc').textContent = c.desc;
  $('camName').textContent = c.name;
  if (!silent) toast('立体镜头：' + c.name);
}
Object.keys(CAMS).forEach(k => { $('cam_' + k).onclick = () => setCam(k); });

async function init() {
  const [cfg, mf] = await Promise.all([
    api('/api/config').catch(() => null),
    api('/models/manifest.json').catch(() => null)
  ]);
  if (cfg?.content) {
    content = cfg.content;
    factionColor = Object.fromEntries(Object.entries(content.factions || {}).map(([k, f]) => [k, f.color]));
  }
  manifest = mf;
  await loadAllModels(mf);
  initInspector();
  initCodex();
  setSkin('relief', true);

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
