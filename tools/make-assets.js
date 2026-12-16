/* make-assets.js — 程序化生成 3D 视图的全部资产（零第三方依赖）
 *
 *   node tools/make-assets.js
 *
 * 产出：
 *   public/models/<unitKey>.glb   13 套「一棋子一建模」的专属 GLB
 *                                  （多 mesh / 多材质 / 内嵌 4 张 PBR 贴纸）
 *   public/models/piece.glb       通用棋子（浏览器加载失败时的回退模板）
 *   public/models/manifest.json   模型清单（部件 / 三角面 / 4 张贴纸路径）
 *   public/textures/units/*.png   13 × 4 张贴纸：颜色 / 浮雕法线 / 金属粗糙 / 符文辉光
 *   public/textures/board.png     8x4 棋盘基础贴图
 *   public/textures/piece.png     通用棋子石面贴图
 *   public/textures/decal.png     圆形徽章贴纸（带 alpha，每枚棋子脚下一枚）
 *   public/textures/shadow.png    接地软阴影贴片（带 alpha，棋子与立体格子的接触阴影）
 *
 * 技术栈对应（作业要求）：
 *   GLB 模型      → 纯 Node 手写 glTF 2.0 JSON + GLB 二进制容器
 *   基础贴图      → 纯 Node 手写 PNG（zlib），符号蒙版共用生成 4 张 PBR 贴纸
 *                   （baseColor / normal / metallicRoughness / emissive）内嵌进 GLB
 *   Three.js      → public/vendor/*（本地化，无 CDN、无 npm）
 *   简单动画      → 材质名前缀 AnimSpin / AnimFloat / AnimPulse，浏览器侧据此驱动部件动画
 *
 * 完全不依赖 three、gltf-pipeline 或任何 npm 包，便于在任何机器上复现。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const MODELS = path.join(ROOT, 'public', 'models');
const TEXTURES = path.join(ROOT, 'public', 'textures');
const UNITTEX = path.join(TEXTURES, 'units');
for (const d of [MODELS, TEXTURES, UNITTEX]) fs.mkdirSync(d, { recursive: true });

/* ============================================================
 * 1. 极简 PNG 编码器（RGBA8，filter 0）
 * ============================================================ */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
/** pixel(x,y) -> [r,g,b,a] */
function makePNG(w, h, pixel) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  let p = 0;
  for (let y = 0; y < h; y++) {
    raw[p++] = 0;
    for (let x = 0; x < w; x++) {
      const c = pixel(x, y);
      raw[p++] = c[0]; raw[p++] = c[1]; raw[p++] = c[2]; raw[p++] = c[3];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* ============================================================
 * 2. 几何生成器 —— 全部返回 { p:[], n:[], u:[], i:[] }
 * ============================================================ */
function makeBox(w, h, d) {
  const x = w / 2, y = h / 2, z = d / 2;
  const faces = [
    [[0, 0, 1], [[-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]]],
    [[0, 0, -1], [[x, -y, -z], [-x, -y, -z], [-x, y, -z], [x, y, -z]]],
    [[1, 0, 0], [[x, -y, z], [x, -y, -z], [x, y, -z], [x, y, z]]],
    [[-1, 0, 0], [[-x, -y, -z], [-x, -y, z], [-x, y, z], [-x, y, -z]]],
    [[0, 1, 0], [[-x, y, z], [x, y, z], [x, y, -z], [-x, y, -z]]],
    [[0, -1, 0], [[-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z]]]
  ];
  const g = { p: [], n: [], u: [], i: [] };
  faces.forEach(([nm, corners], k) => {
    const b = g.p.length / 3;
    corners.forEach((v, j) => {
      g.p.push(...v); g.n.push(...nm);
      g.u.push(...[[0, 0], [1, 0], [1, 1], [0, 1]][j]);
    });
    g.i.push(b, b + 1, b + 2, b, b + 2, b + 3);
  });
  return g;
}
/** profile: [[半径, 高度], ...]，绕 Y 轴旋转 */
function makeLathe(profile, seg = 20) {
  const g = { p: [], n: [], u: [], i: [] };
  let total = 0;
  const vAt = profile.map((q, i) => {
    if (i > 0) total += Math.hypot(q[0] - profile[i - 1][0], q[1] - profile[i - 1][1]);
    return total;
  });
  for (let i = 0; i < profile.length; i++) {
    const [r, y] = profile[i];
    const prev = profile[Math.max(0, i - 1)], next = profile[Math.min(profile.length - 1, i + 1)];
    const dr = next[0] - prev[0], dy = next[1] - prev[1];
    const nl = Math.hypot(dy, dr) || 1;
    for (let j = 0; j <= seg; j++) {
      const a = (j / seg) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
      g.p.push(r * c, y, r * s);
      g.n.push((dy * c) / nl, -dr / nl, (dy * s) / nl);
      g.u.push(j / seg, vAt[i] / total);
    }
  }
  for (let i = 0; i < profile.length - 1; i++) {
    for (let j = 0; j < seg; j++) {
      const a = i * (seg + 1) + j, b = a + seg + 1;
      g.i.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  return g;
}
function makeSphere(r, su = 16, sv = 12) {
  const g = { p: [], n: [], u: [], i: [] };
  for (let j = 0; j <= sv; j++) {
    const th = (j / sv) * Math.PI;
    for (let i = 0; i <= su; i++) {
      const ph = (i / su) * Math.PI * 2;
      const x = Math.sin(th) * Math.cos(ph), y = Math.cos(th), z = Math.sin(th) * Math.sin(ph);
      g.p.push(r * x, r * y, r * z); g.n.push(x, y, z); g.u.push(i / su, j / sv);
    }
  }
  for (let j = 0; j < sv; j++) for (let i = 0; i < su; i++) {
    const a = j * (su + 1) + i, b = a + su + 1;
    g.i.push(a, b, a + 1, a + 1, b, b + 1);
  }
  return g;
}
/** 环在 XZ 水平面，绕 Y 轴 */
function makeTorus(R, r, su = 24, sv = 10) {
  const g = { p: [], n: [], u: [], i: [] };
  for (let j = 0; j <= sv; j++) {
    const v = (j / sv) * Math.PI * 2;
    for (let i = 0; i <= su; i++) {
      const u = (i / su) * Math.PI * 2;
      const cu = Math.cos(u), su_ = Math.sin(u), cv = Math.cos(v), sv_ = Math.sin(v);
      g.p.push((R + r * cv) * cu, r * sv_, (R + r * cv) * su_);
      g.n.push(cv * cu, sv_, cv * su_);
      g.u.push(i / su, j / sv);
    }
  }
  for (let j = 0; j < sv; j++) for (let i = 0; i < su; i++) {
    const a = j * (su + 1) + i, b = a + su + 1;
    g.i.push(a, b, a + 1, a + 1, b, b + 1);
  }
  return g;
}
/** 水平圆盘（朝 +Y），UV 为 0..1 圆形映射，用于贴图腾 */
function makeDisk(r, seg = 32) {
  const g = { p: [0, 0, 0], n: [0, 1, 0], u: [0.5, 0.5], i: [] };
  for (let j = 0; j <= seg; j++) {
    const a = (j / seg) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
    g.p.push(r * c, 0, r * s); g.n.push(0, 1, 0); g.u.push(0.5 + 0.5 * c, 0.5 + 0.5 * s);
  }
  for (let j = 1; j <= seg; j++) g.i.push(0, j, j + 1);
  return g;
}
const GEO = { box: makeBox, lathe: makeLathe, sphere: makeSphere, torus: makeTorus, disk: makeDisk };
function geometry(part) { return GEO[part.geo](...(part.args || [])); }

/** 把局部几何按 pos/rot(弧度)/scale 变换到模型空间 */
function transformGeo(g, t) {
  const pos = t.pos || [0, 0, 0], rot = t.rot || [0, 0, 0], s = t.scale || [1, 1, 1];
  const [cx, sx] = [Math.cos(rot[0]), Math.sin(rot[0])];
  const [cy, sy] = [Math.cos(rot[1]), Math.sin(rot[1])];
  const [cz, sz] = [Math.cos(rot[2]), Math.sin(rot[2])];
  const rot3 = v => {
    let [x, y, z] = v;
    let y1 = y * cx - z * sx, z1 = y * sx + z * cx; y = y1; z = z1;
    let x1 = x * cy + z * sy; z1 = -x * sy + z * cy; x = x1; z = z1;
    x1 = x * cz - y * sz; y1 = x * sz + y * cz; x = x1; y = y1;
    return [x, y, z];
  };
  const out = { p: [], n: [], u: g.u.slice(), i: g.i.slice() };
  for (let k = 0; k < g.p.length; k += 3) {
    const v = rot3([g.p[k] * s[0], g.p[k + 1] * s[1], g.p[k + 2] * s[2]]);
    out.p.push(v[0] + pos[0], v[1] + pos[1], v[2] + pos[2]);
    const n = rot3([g.n[k] / (s[0] || 1), g.n[k + 1] / (s[1] || 1), g.n[k + 2] / (s[2] || 1)]);
    const l = Math.hypot(...n) || 1;
    out.n.push(n[0] / l, n[1] / l, n[2] / l);
  }
  return out;
}

/* ============================================================
 * 3. GLB 组装器：多个 primitive / 多个材质 / 一张内嵌贴图
 * ============================================================ */
function srgbToLinear(c) { return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
function hexLinear(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return [srgbToLinear(((n >> 16) & 255) / 255), srgbToLinear(((n >> 8) & 255) / 255), srgbToLinear((n & 255) / 255), 1];
}
function f32(arr) { const b = Buffer.alloc(arr.length * 4); arr.forEach((v, i) => b.writeFloatLE(v, i * 4)); return b; }
function u16(arr) { const b = Buffer.alloc(arr.length * 2); arr.forEach((v, i) => b.writeUInt16LE(v, i * 2)); return b; }
function pad4(buf, fill) {
  const n = (4 - (buf.length % 4)) % 4;
  return n ? Buffer.concat([buf, Buffer.alloc(n, fill)]) : buf;
}
/**
 * parts: [{ geo,args,pos,rot,scale,color,metal,rough,tint,tex,anim }]
 *  - tint  材质名前缀 Tint_，浏览器侧按阵营 / 敌我重新染色
 *  - tex   使用内嵌 PNG 作为 baseColorTexture
 *  - anim  材质名前缀 AnimSpin_ / AnimFloat_ / AnimPulse_，浏览器侧驱动部件动画
 */
function buildGLB(name, parts, texSet) {
  const P = [], N = [], U = [], I = [];
  const prims = [], materialIndex = new Map(), materials = [];
  parts.forEach((part, pi) => {
    const g = transformGeo(geometry(part), part);
    const baseV = P.length / 3, baseI = I.length;
    for (let k = 0; k < g.p.length; k++) { P.push(g.p[k]); N.push(g.n[k]); }
    U.push(...g.u);
    g.i.forEach(v => I.push(v + baseV));

    const mk = [part.color || '#cccccc', part.metal ?? 0.2, part.rough ?? 0.6,
      !!part.tint, !!part.tex, part.anim || ''].join('|');
    let mi = materialIndex.get(mk);
    if (mi === undefined) {
      const prefix = part.tint ? 'Tint_' : (part.anim ? 'Anim' + part.anim + '_' : 'Mat_');
      const m = {
        name: prefix + (materials.length),
        pbrMetallicRoughness: {
          baseColorFactor: hexLinear(part.color || '#cccccc'),
          metallicFactor: part.metal ?? 0.2,
          roughnessFactor: part.rough ?? 0.6
        },
        doubleSided: true
      };
      if (part.tex) {
        // 图腾徽章面吃满 4 张 PBR 贴纸；其余立体构件靠几何 + 环境光体现体积
        m.pbrMetallicRoughness.baseColorTexture = { index: 0 };
        m.pbrMetallicRoughness.metallicRoughnessTexture = { index: 2 };
        m.normalTexture = { index: 1, scale: 1.4 };
        m.emissiveTexture = { index: 3 };
        m.emissiveFactor = [1, 1, 1];
      } else if (part.anim === 'Pulse' || part.tint) { m.emissiveFactor = [0, 0, 0]; }
      mi = materials.length; materials.push(m); materialIndex.set(mk, mi);
    }
    prims.push({ baseV, countV: g.p.length / 3, baseI, countI: g.i.length, mat: mi, label: 'part_' + pi });
  });

  const chunks = []; let offset = 0; const views = [];
  function addView(buf, target) {
    buf = pad4(buf, 0);
    const v = { buffer: 0, byteOffset: offset, byteLength: buf.length };
    if (target) v.target = target;
    views.push(v); chunks.push(buf); offset += buf.length;
    return views.length - 1;
  }
  const posView = addView(f32(P), 34962);
  const nrmView = addView(f32(N), 34962);
  const uvView = addView(f32(U), 34962);
  const idxView = addView(u16(I), 34963);
  const imgViews = [texSet.base, texSet.normal, texSet.orm, texSet.glow].map(buf => addView(buf, 0));
  const bin = Buffer.concat(chunks);

  const accessors = [];
  const primitiveList = prims.map(pr => {
    const ai = accessors.length;
    const min = [0, 0, 0], max = [0, 0, 0];
    for (let k = pr.baseV * 3; k < (pr.baseV + pr.countV) * 3; k += 3)
      for (let c = 0; c < 3; c++) { min[c] = Math.min(min[c], P[k + c]); max[c] = Math.max(max[c], P[k + c]); }
    accessors.push({ bufferView: posView, byteOffset: pr.baseV * 12, componentType: 5126, count: pr.countV, type: 'VEC3', min, max });
    accessors.push({ bufferView: nrmView, byteOffset: pr.baseV * 12, componentType: 5126, count: pr.countV, type: 'VEC3' });
    accessors.push({ bufferView: uvView, byteOffset: pr.baseV * 8, componentType: 5126, count: pr.countV, type: 'VEC2' });
    accessors.push({ bufferView: idxView, byteOffset: pr.baseI * 2, componentType: 5123, count: pr.countI, type: 'SCALAR' });
    return { attributes: { POSITION: ai, NORMAL: ai + 1, TEXCOORD_0: ai + 2 }, indices: ai + 3, material: pr.mat };
  });

  const gltf = {
    asset: { version: '2.0', generator: 'Pantheon Gambit make-assets.js / per-unit models' },
    scene: 0,
    scenes: [{ name: name + 'Scene', nodes: [0] }],
    nodes: [{ name: name, mesh: 0 }],
    meshes: [{ name: name + '_mesh', primitives: primitiveList }],
    materials,
    textures: imgViews.map((_, i) => ({ sampler: 0, source: i })),
    samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }],
    images: ['BaseColor', 'Normal', 'MetallicRoughness', 'Emissive'].map((tag, i) =>
      ({ name: name + '_' + tag, mimeType: 'image/png', bufferView: imgViews[i] })),
    accessors, bufferViews: views, buffers: [{ byteLength: bin.length }]
  };
  const jsonBuf = pad4(Buffer.from(JSON.stringify(gltf), 'utf8'), 0x20);
  const binBuf = pad4(bin, 0);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonBuf.length + 8 + binBuf.length, 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(jsonBuf.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(binBuf.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  return {
    glb: Buffer.concat([header, jh, jsonBuf, bh, binBuf]),
    stats: { verts: P.length / 3, tris: I.length / 3, parts: parts.length, materials: materials.length }
  };
}

/* ============================================================
 * 4. 棋子图腾贴图：阵营底色 + 金环 + 专属符号
 * ============================================================ */
const COLORS = {
  aesir:   [111, 156, 240], jotunn: [226, 112, 95],
  olympus: [216, 180, 94],  fate:   [169, 130, 216]
};
const SIGIL_SIZE = 64;

/** 符号蒙版：该像素是否落在神祇图腾上。颜色图 / 法线 / ORM / 辉光共用同一形状 */
function sigilMask(kind, cx, cy) {
  let on = false;
  switch (kind) {
    case 'shield':      // 盾形：上宽下尖
      on = (Math.abs(cx) < 15 && cy > -14 && cy < 3) ||
           (cy >= 3 && Math.abs(cx) < 15 - (cy - 3) * 1.35 && cy < 14);
      on = on && !(Math.abs(cx) < 11 && cy > -10 && cy < -1 && Math.abs(cy + 5) > 3);
      break;
    case 'flame':       // 三簇火苗
      for (const [ox, h] of [[-9, 14], [0, 21], [9, 14]]) {
        const dx = cx - ox, yy = -cy + 12;
        if (yy > 0 && yy < h && Math.abs(dx) < (h - yy) * 0.34 + 1.5) on = true;
      }
      break;
    case 'thread':      // 螺旋 + 丝线
      on = Math.abs(Math.hypot(cx, cy) - (9 + Math.atan2(cy, cx) * 2.6)) < 1.6 ||
           (Math.abs(cy + 16) < 1.2 && Math.abs(cx) < 20);
      break;
    case 'bolt':        // 闪电折线
      for (const [ax, ay, bx, by] of [[6,-20,-5,0],[-5,0,4,0],[4,0,-6,20]]) {
        const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
        const t = clamp(((cx - ax) * dx + (cy - ay) * dy) / L, 0, 1);
        if (Math.hypot(cx - (ax + t * dx), cy - (ay + t * dy)) < 2.4) on = true;
      }
      break;
    case 'eye': {       // 椭圆眼 + 瞳
      const e = (cx / 18) ** 2 + (cy / 10) ** 2;
      on = Math.abs(e - 1) < 0.28 || Math.hypot(cx, cy) < 4.5;
      break; }
    case 'boat':        // 船身 + 桅 + 波浪
      on = (cy > 2 && cy < 11 && Math.abs(cx) < 18 - (cy - 2) * 0.9) ||
           (Math.abs(cx) < 1.5 && cy > -18 && cy < 3) ||
           (Math.abs(cy - 16) < 1.4 && Math.abs(Math.sin(cx / 4)) > 0.3);
      break;
    case 'snow':        // 六角雪花
      for (let a = 0; a < 6; a++) {
        const th = a * Math.PI / 3, dx = Math.cos(th), dy = Math.sin(th);
        const t = cx * dx + cy * dy, s = Math.abs(-cx * dy + cy * dx);
        if (t > 0 && t < 19 && s < 1.5) on = true;
        if (t > 11 && t < 17 && Math.abs(s - (t - 11) * 0.8) < 1.5) on = true;
      }
      break;
    case 'staff':       // 牧杖（竖线 + 顶部弯钩）
      on = (Math.abs(cx + 3) < 1.8 && cy > -10 && cy < 18) ||
           Math.abs(Math.hypot(cx + 3, cy + 10) - 7) < 1.8 && cx > -3;
      break;
    case 'apple':       // 苹果 + 叶
      on = (Math.hypot(cx, cy - 3) < 14 && cy > -9) ||
           (Math.abs(cx) < 1.6 && cy > -19 && cy < -9) ||
           (Math.abs(cx - 6) < 6 && Math.abs(cy + 14) < 3 && Math.abs(cx - 6) + Math.abs(cy + 14) < 8);
      break;
    case 'allsee':      // 巨眼 + 放射
      on = Math.abs((cx / 20) ** 2 + (cy / 12) ** 2 - 1) < 0.2 || Math.hypot(cx, cy) < 6;
      for (let a = 0; a < 12; a++) {
        const th = a * Math.PI / 6, t = cx * Math.cos(th) + cy * Math.sin(th);
        if (t > 20 && t < 27 && Math.abs(-cx * Math.sin(th) + cy * Math.cos(th)) < 1.1) on = true;
      }
      break;
    case 'crown':       // 王冠锯齿
      on = (cy > 4 && cy < 12 && Math.abs(cx) < 20) ||
           (cy > -10 && cy <= 4 && Math.abs((cx + 20) % 10 - 5) < (cy + 10) * 0.5);
      break;
    case 'sisters':     // 三圆 + 连线
      for (const ox of [-13, 0, 13]) if (Math.hypot(cx - ox, cy + 3) < 5.2) on = true;
      on = on || (Math.abs(cy - 12) < 1.4 && Math.abs(cx) < 18);
      break;
    case 'tentacle': {  // 螺旋触须
      const a = Math.atan2(cy, cx), rr = Math.hypot(cx, cy);
      on = Math.abs(rr - (3 + a * 3.4 + 10)) < 2.2 && a > -Math.PI;
      break; }
    case 'generic':
      on = Math.abs(Math.abs(cx) - Math.abs(cy)) < 1.6 && Math.abs(cx) < 12;
      break;
  }
  return on;
}

/** 区域分类：0 圆外 / 1 底色 / 2 刻纹 / 3 金环 / 4 图腾 */
function sigilRegion(kind, x, y) {
  const cx = x - 31.5, cy = y - 31.5, r = Math.hypot(cx, cy);
  if (r > 31) return 0;
  if (r > 28) return 3;
  if (sigilMask(kind, cx, cy)) return 4;
  if (r < 27 && (Math.abs(cx + cy) + Math.abs(cx - cy)) % 17 < 1) return 2;
  return 1;
}

/**
 * 一个棋子一整套 PBR 贴纸（4 张 64×64 PNG，全部内嵌进它的 GLB）：
 *   base   基础颜色贴图  → baseColorTexture
 *   normal 浮雕法线贴图  → normalTexture（由高度场中心差分求得）
 *   orm    金属粗糙贴图  → metallicRoughnessTexture（G=roughness, B=metallic）
 *   glow   符文辉光贴图  → emissiveTexture
 */
function sigilSuite(faction, kind) {
  const S = SIGIL_SIZE, [fr, fg, fb] = COLORS[faction] || COLORS.aesir;
  const region = new Uint8Array(S * S), height = new Float32Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const q = sigilRegion(kind, x, y);
    region[y * S + x] = q;
    height[y * S + x] = [0, 0.30, 0.19, 0.64, 0.93][q];
  }
  // 高度场轻微平滑，让浮雕边缘不是硬台阶
  const sm = new Float32Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let s = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= S || yy >= S) continue;
      s += height[yy * S + xx]; n++;
    }
    sm[y * S + x] = s / n;
  }
  const at = (arr, x, y) => arr[clamp(y, 0, S - 1) * S + clamp(x, 0, S - 1)];
  const base = makePNG(S, S, (x, y) => {
    const q = region[y * S + x], k = clamp(1 - Math.hypot(x - 31.5, y - 31.5) / 30, 0, 1);
    switch (q) {
      case 0: return [18, 24, 44, 255];
      case 3: return [224, 190, 112, 255];
      case 4: return [244, 226, 178, 255];
      case 2: return [clamp(40 + fr * 0.34 * k, 0, 255), clamp(46 + fg * 0.34 * k, 0, 255),
                     clamp(66 + fb * 0.34 * k, 0, 255), 255];
      default: return [clamp(22 + fr * 0.34 * k, 0, 255), clamp(28 + fg * 0.34 * k, 0, 255),
                      clamp(48 + fb * 0.34 * k, 0, 255), 255];
    }
  });
  const normal = makePNG(S, S, (x, y) => {
    const strength = 3.4;
    const dx = (at(sm, x + 1, y) - at(sm, x - 1, y)) * strength;
    const dy = (at(sm, x, y + 1) - at(sm, x, y - 1)) * strength;
    const len = Math.hypot(-dx, dy, 1);
    return [Math.round(((-dx / len) * 0.5 + 0.5) * 255),
            Math.round(((dy / len) * 0.5 + 0.5) * 255),
            Math.round(((1 / len) * 0.5 + 0.5) * 255), 255];
  });
  // glTF metallicRoughnessTexture：G = roughness，B = metallic（线性，非 sRGB）
  const orm = makePNG(S, S, (x, y) => {
    const q = region[y * S + x];
    const [rough, metal] = [[0.9, 0.05], [0.82, 0.12], [0.66, 0.30], [0.18, 0.95], [0.24, 0.86]][q];
    return [0, Math.round(rough * 255), Math.round(metal * 255), 255];
  });
  const glow = makePNG(S, S, (x, y) => {
    const q = region[y * S + x];
    if (q === 4) return [255, 228, 166, 255];
    if (q === 3) return [126, 96, 42, 255];
    if (q === 2) return [26, 30, 44, 255];
    return [0, 0, 0, 255];
  });
  return { base, normal, orm, glow };
}

/** 圆形徽章贴纸（带 alpha）：每枚棋子脚下一枚，随棋子移动，呼应参考图的圆形棋子 */
function decalPNG() {
  const S = 128;
  return makePNG(S, S, (x, y) => {
    const cx = x - 63.5, cy = y - 63.5, r = Math.hypot(cx, cy), a = Math.atan2(cy, cx);
    if (r > 62) return [0, 0, 0, 0];
    const fade = clamp((62 - r) / 6, 0, 1);
    let R = 30, G = 38, B = 60, A = 0;
    if (r > 56 && r < 60) { R = 224; G = 190; B = 112; A = 210; }         // 金环
    else if (r > 50 && r < 55) { R = 120; G = 140; B = 190; A = 120; }     // 内环
    else if (r > 44 && r < 48) { R = 90; G = 104; B = 140; A = 90; }       // 刻度环
    else if (r > 46 && r < 56 && Math.abs(Math.sin(a * 12)) > 0.96) { R = 200; G = 172; B = 100; A = 150; }
    else if (r > 26 && r < 44 && (Math.abs(cx + cy) + Math.abs(cx - cy)) % 19 < 1.3) {
      R = 70; G = 84; B = 120; A = 70;                                      // 刻纹
    } else if (r < 44) { R = 26; G = 32; B = 54; A = 54; }                  // 中心暗底
    return [R, G, B, Math.round(A * fade)];
  });
}

/** 接地软阴影贴片（带 alpha）：径向渐变黑，垫在每枚棋子与立体格子之间，
 *  弥补 shadowMap 在斜视角下的接触感，让棋子「坐」在台面上而不是浮着。 */
function shadowPNG() {
  const S = 128;
  return makePNG(S, S, (x, y) => {
    const r = Math.hypot(x - 63.5, y - 63.5) / 62;
    if (r >= 1) return [0, 0, 0, 0];
    const a = Math.pow(1 - r, 2.1) * (r < 0.42 ? 1 : (1 - r) / 0.58);
    return [4, 6, 14, Math.round(clamp(a, 0, 1) * 205)];
  });
}

/* ============================================================
 * 5. 十三套建模定义
 *    统一「徽章底座（专属图腾贴图）+ 金环 + 台座」，其上按角色设定叠加专属立体构件
 * ============================================================ */
const P = (geo, args, o = {}) => ({ geo, args, ...o });
const BASE = [
  P('lathe', [[[0, 0], [0.42, 0], [0.42, 0.055], [0.36, 0.075], [0.30, 0.09]]],
    { color: '#2a3350', metal: 0.45, rough: 0.55 }),
  P('disk', [0.34], { pos: [0, 0.092, 0], color: '#ffffff', metal: 0.1, rough: 0.8, tex: true }),
  P('torus', [0.375, 0.022], { pos: [0, 0.09, 0], color: '#d8b45e', metal: 0.85, rough: 0.3, anim: 'Spin' }),
  P('torus', [0.30, 0.012], { pos: [0, 0.105, 0], color: '#e5c87a', metal: 0.8, rough: 0.35 }),
  P('lathe', [[[0, 0], [0.20, 0], [0.19, 0.06], [0.14, 0.10]]],
    { pos: [0, 0.10, 0], color: '#3c4666', metal: 0.4, rough: 0.6, tint: true })
];
/** 常用构件快捷方式 */
const crystal = (x, z, h, r, color) => P('lathe', [[[0, 0], [r, 0], [r * 0.85, h * 0.2], [0, h]]],
  { pos: [x, 0.16, z], color, metal: 0.3, rough: 0.35 });
const spike = (x, z, h, r, color, anim) => P('lathe', [[[0, 0], [r, 0], [0, h]]],
  { pos: [x, 0.16, z], color, metal: 0.35, rough: 0.4, anim });
const orb = (x, y, z, r, color, anim) => P('sphere', [r], { pos: [x, y, z], color, metal: 0.3, rough: 0.35, anim });

const UNIT_MODELS = {
  /* 1 持盾英灵：圆盾 + 盾面凸徽 + 顶部枪尖 */
  shield_bearer: {
    faction: 'aesir', sigil: 'shield', label: '持盾英灵',
    parts: [
      P('lathe', [[[0, 0], [0.27, 0], [0.28, 0.05], [0.26, 0.09], [0, 0.09]]],
        { pos: [0, 0.17, 0.10], rot: [Math.PI / 2.5, 0, 0], color: '#7f9fd8', metal: 0.55, rough: 0.4, tint: true }),
      P('torus', [0.215, 0.022], { pos: [0, 0.30, 0.18], rot: [Math.PI / 2.5, 0, 0], color: '#e5c87a', metal: 0.85, rough: 0.3 }),
      orb(0, 0.33, 0.22, 0.075, '#ffd97a', 'Pulse'),
      P('lathe', [[[0, 0], [0.045, 0], [0.035, 0.55], [0.06, 0.60], [0, 0.76]]],
        { pos: [0.24, 0.14, 0], color: '#c9d6ee', metal: 0.5, rough: 0.4 }),
      spike(-0.14, -0.10, 0.42, 0.10, '#6f9cf0')
    ]
  },
  /* 2 谎焰侍者：火盆 + 三层火焰锥 + 火星 */
  flame_servant: {
    faction: 'jotunn', sigil: 'flame', label: '谎焰侍者',
    parts: [
      P('lathe', [[[0, 0], [0.22, 0], [0.24, 0.06], [0.20, 0.14], [0.16, 0.16]]],
        { pos: [0, 0.14, 0], color: '#5b3030', metal: 0.5, rough: 0.55 }),
      P('lathe', [[[0, 0], [0.17, 0], [0.12, 0.30], [0, 0.62]]],
        { pos: [0, 0.28, 0], color: '#ff8a45', metal: 0.1, rough: 0.5, anim: 'Float' }),
      spike(-0.13, 0.06, 0.42, 0.085, '#ffb05a', 'Float'),
      spike(0.13, -0.04, 0.38, 0.08, '#ff6a4a', 'Float'),
      orb(0, 0.92, 0, 0.055, '#ffe9a8', 'Pulse')
    ]
  },
  /* 3 纺命侍女：纺锤双锥 + 环绕线环 + 悬线 */
  thread_maiden: {
    faction: 'fate', sigil: 'thread', label: '纺命侍女',
    parts: [
      P('lathe', [[[0, 0], [0.10, 0], [0.13, 0.16], [0.10, 0.34], [0, 0.50]]],
        { pos: [0, 0.16, 0], color: '#d7c0f0', metal: 0.3, rough: 0.45, anim: 'Spin' }),
      P('lathe', [[[0, 0], [0.10, 0], [0.13, 0.16], [0.10, 0.34], [0, 0.50]]],
        { pos: [0, 0.66, 0], rot: [Math.PI, 0, 0], color: '#c9a8ea', metal: 0.3, rough: 0.45 }),
      P('torus', [0.20, 0.014], { pos: [0, 0.42, 0], rot: [0.35, 0, 0.2], color: '#e5c87a', metal: 0.8, rough: 0.3, anim: 'Spin' }),
      P('torus', [0.15, 0.012], { pos: [0, 0.52, 0], rot: [-0.4, 0.6, 0], color: '#f0e0ff', metal: 0.4, rough: 0.4, anim: 'Spin' }),
      orb(0, 1.02, 0, 0.05, '#ffe9a8', 'Pulse')
    ]
  },
  /* 4 雷槌之主：锤柄 + 方锤头 + 闪电折线 */
  thunder_lord: {
    faction: 'aesir', sigil: 'bolt', label: '雷槌之主',
    parts: [
      P('lathe', [[[0, 0], [0.055, 0], [0.05, 0.62], [0.065, 0.66]]],
        { pos: [0, 0.14, 0], color: '#6b533a', metal: 0.25, rough: 0.75 }),
      P('box', [0.46, 0.30, 0.32], { pos: [0, 0.78, 0], color: '#8ea8d8', metal: 0.75, rough: 0.35, tint: true }),
      P('box', [0.50, 0.05, 0.36], { pos: [0, 0.94, 0], color: '#e5c87a', metal: 0.85, rough: 0.28 }),
      P('box', [0.07, 0.30, 0.06], { pos: [-0.30, 0.52, 0.16], rot: [0, 0, -0.7], color: '#ffe27a', metal: 0.3, rough: 0.4, anim: 'Pulse' }),
      P('box', [0.07, 0.24, 0.06], { pos: [-0.19, 0.36, 0.16], rot: [0, 0, 0.6], color: '#ffe27a', metal: 0.3, rough: 0.4, anim: 'Pulse' })
    ]
  },
  /* 5 灰眼执政官：单眼球 + 冠环 + 权杖底座 */
  grey_eye: {
    faction: 'olympus', sigil: 'eye', label: '灰眼执政官',
    parts: [
      P('lathe', [[[0, 0], [0.16, 0], [0.13, 0.24], [0.10, 0.34]]],
        { pos: [0, 0.14, 0], color: '#c9ad6a', metal: 0.6, rough: 0.45 }),
      orb(0, 0.58, 0, 0.24, '#ece4cf', 'Float'),
      P('disk', [0.115], { pos: [0, 0.58, 0.235], rot: [Math.PI / 2, 0, 0], color: '#5a6f9c', metal: 0.4, rough: 0.3 }),
      orb(0, 0.58, 0.255, 0.055, '#1b2440', null),
      P('torus', [0.29, 0.025], { pos: [0, 0.58, 0], rot: [Math.PI / 2, 0, 0], color: '#e5c87a', metal: 0.85, rough: 0.28, anim: 'Spin' })
    ]
  },
  /* 6 渡魂女王：船身 + 桅杆 + 三角帆 + 船首 */
  ferry_queen: {
    faction: 'fate', sigil: 'boat', label: '渡魂女王',
    parts: [
      P('box', [0.62, 0.14, 0.26], { pos: [0, 0.24, 0], color: '#4b3c62', metal: 0.3, rough: 0.7 }),
      P('lathe', [[[0, 0], [0.07, 0], [0, 0.18]]], { pos: [-0.34, 0.28, 0], rot: [0, 0, -Math.PI / 2], color: '#a982d8', metal: 0.4, rough: 0.5 }),
      P('lathe', [[[0, 0], [0.07, 0], [0, 0.18]]], { pos: [0.34, 0.28, 0], rot: [0, 0, Math.PI / 2], color: '#a982d8', metal: 0.4, rough: 0.5 }),
      P('lathe', [[[0, 0], [0.022, 0], [0.018, 0.70]]], { pos: [0, 0.30, 0], color: '#d8c9a0', metal: 0.2, rough: 0.7 }),
      P('box', [0.30, 0.44, 0.012], { pos: [0.13, 0.68, 0], rot: [0, 0, -0.18], color: '#d6c4ec', metal: 0.1, rough: 0.85, tint: true }),
      orb(0, 1.02, 0, 0.05, '#ffe9a8', 'Pulse')
    ]
  },
  /* 7 霜巨人之嗣：冰晶簇 + 肩甲 + 核心棱柱 */
  frost_heir: {
    faction: 'jotunn', sigil: 'snow', label: '霜巨人之嗣',
    parts: [
      P('lathe', [[[0, 0], [0.20, 0], [0.16, 0.34], [0.13, 0.50], [0, 0.58]]],
        { pos: [0, 0.14, 0], color: '#9fd4e8', metal: 0.35, rough: 0.25, tint: true }),
      crystal(-0.22, 0.06, 0.52, 0.10, '#bfe8f4'),
      crystal(0.22, -0.04, 0.44, 0.09, '#8fc8e0'),
      crystal(0.05, 0.22, 0.36, 0.08, '#d8f2fa'),
      crystal(-0.06, -0.22, 0.32, 0.07, '#a8dcec'),
      P('box', [0.54, 0.10, 0.16], { pos: [0, 0.44, 0], color: '#e2705f', metal: 0.5, rough: 0.5 }),
      orb(0, 0.78, 0, 0.07, '#ffffff', 'Pulse')
    ]
  },
  /* 8 深渊牧者：牧杖 + 弯钩环 + 环绕触须 */
  deep_shepherd: {
    faction: 'olympus', sigil: 'staff', label: '深渊牧者',
    parts: [
      P('lathe', [[[0, 0], [0.035, 0], [0.03, 0.82], [0.045, 0.86]]],
        { pos: [-0.05, 0.14, 0], color: '#c9ad6a', metal: 0.6, rough: 0.45 }),
      P('torus', [0.11, 0.028], { pos: [0.06, 0.98, 0], rot: [Math.PI / 2, 0, 0], color: '#e5c87a', metal: 0.85, rough: 0.3, anim: 'Spin' }),
      P('lathe', [[[0, 0], [0.075, 0], [0.055, 0.22], [0.03, 0.42], [0, 0.50]]],
        { pos: [0.22, 0.14, 0.08], rot: [0.3, 0, -0.5], color: '#6a9c86', metal: 0.3, rough: 0.5, anim: 'Float' }),
      P('lathe', [[[0, 0], [0.065, 0], [0.045, 0.18], [0, 0.36]]],
        { pos: [-0.22, 0.14, -0.10], rot: [-0.3, 0, 0.6], color: '#7fb098', metal: 0.3, rough: 0.5, anim: 'Float' }),
      orb(0.06, 1.02, 0, 0.055, '#ffe9a8', 'Pulse')
    ]
  },
  /* 9 金苹果祭司：祭台 + 金苹果 + 叶与梗 */
  apple_priest: {
    faction: 'olympus', sigil: 'apple', label: '金苹果祭司',
    parts: [
      P('lathe', [[[0, 0], [0.19, 0], [0.17, 0.14], [0.21, 0.19], [0.20, 0.23]]],
        { pos: [0, 0.14, 0], color: '#8a7448', metal: 0.55, rough: 0.5 }),
      orb(0, 0.60, 0, 0.245, '#e8bf52', 'Float'),
      P('lathe', [[[0, 0], [0.018, 0], [0.014, 0.14]]],
        { pos: [0, 0.82, 0], color: '#6b533a', metal: 0.2, rough: 0.8 }),
      P('box', [0.18, 0.02, 0.09], { pos: [0.11, 0.88, 0], rot: [0, 0.3, 0.35], color: '#7fbf74', metal: 0.15, rough: 0.7 }),
      P('torus', [0.29, 0.018], { pos: [0, 0.40, 0], color: '#e5c87a', metal: 0.85, rough: 0.3, anim: 'Spin' })
    ]
  },
  /* 10 独眼之誓：巨眼 + 虹膜环 + 放射光芒 */
  all_seeing: {
    faction: 'aesir', sigil: 'allsee', label: '独眼之誓',
    parts: [
      P('lathe', [[[0, 0], [0.22, 0], [0.20, 0.16], [0.16, 0.26]]],
        { pos: [0, 0.14, 0], color: '#4a5a86', metal: 0.5, rough: 0.45 }),
      orb(0, 0.62, 0, 0.30, '#f0eee2', 'Float'),
      P('torus', [0.16, 0.045], { pos: [0, 0.62, 0.27], rot: [Math.PI / 2, 0, 0], color: '#6f9cf0', metal: 0.6, rough: 0.3, tint: true, anim: 'Spin' }),
      orb(0, 0.62, 0.30, 0.10, '#141c38', null),
      ...[0, 1, 2, 3, 4, 5, 6, 7].map(k => {
        const a = k * Math.PI / 4;
        return P('box', [0.05, 0.22, 0.05], {
          pos: [Math.cos(a) * 0.40, 0.62, Math.sin(a) * 0.40],
          rot: [0, -a, 0], color: '#ffe27a', metal: 0.5, rough: 0.35, anim: 'Pulse'
        });
      })
    ]
  },
  /* 11 焚世谎者：王冠尖 + 双翼 + 面具 */
  world_liar: {
    faction: 'jotunn', sigil: 'crown', label: '焚世谎者',
    parts: [
      P('lathe', [[[0, 0], [0.19, 0], [0.16, 0.30], [0.13, 0.44]]],
        { pos: [0, 0.14, 0], color: '#6b2f2c', metal: 0.45, rough: 0.5 }),
      P('box', [0.26, 0.30, 0.05], { pos: [0, 0.56, 0.10], color: '#e8d2a0', metal: 0.35, rough: 0.5, tint: true }),
      P('torus', [0.19, 0.028], { pos: [0, 0.76, 0], color: '#e5c87a', metal: 0.9, rough: 0.25 }),
      ...[-0.18, -0.06, 0.06, 0.18].map((x, k) => spike(x, 0, 0.30 - Math.abs(x) * 0.5 + 0.16, 0.055, '#ff8a45', 'Float')),
      P('box', [0.36, 0.20, 0.02], { pos: [-0.38, 0.52, 0], rot: [0, 0, 0.35], color: '#ff7a4a', metal: 0.2, rough: 0.6, anim: 'Float' }),
      P('box', [0.36, 0.20, 0.02], { pos: [0.38, 0.52, 0], rot: [0, 0, -0.35], color: '#ff7a4a', metal: 0.2, rough: 0.6, anim: 'Float' })
    ]
  },
  /* 12 纺命三姐妹：三头 + 纱幔 + 命运线轮 */
  three_sisters: {
    faction: 'fate', sigil: 'sisters', label: '纺命三姐妹',
    parts: [
      P('lathe', [[[0, 0], [0.27, 0], [0.24, 0.22], [0.20, 0.40], [0.16, 0.52]]],
        { pos: [0, 0.14, 0], color: '#6a5388', metal: 0.3, rough: 0.6, tint: true }),
      orb(-0.17, 0.70, 0.05, 0.115, '#efe0f6', 'Float'),
      orb(0, 0.76, -0.05, 0.12, '#f3e8fa', 'Float'),
      orb(0.17, 0.70, 0.05, 0.115, '#e6d4f2', 'Float'),
      P('lathe', [[[0, 0], [0.21, 0], [0.13, 0.20], [0, 0.30]]],
        { pos: [0, 0.82, 0], color: '#c9a8ea', metal: 0.25, rough: 0.7 }),
      P('torus', [0.30, 0.016], { pos: [0, 0.36, 0], rot: [0.25, 0, 0.1], color: '#ffe27a', metal: 0.7, rough: 0.35, anim: 'Spin' }),
      orb(0, 1.16, 0, 0.055, '#ffe9a8', 'Pulse')
    ]
  },
  /* 13 召唤物：深渊触须（螺旋渐细 + 吸盘点） */
  summon_tentacle: {
    faction: 'olympus', sigil: 'tentacle', label: '深渊触须',
    parts: [
      ...[0, 1, 2, 3, 4, 5].map(k => {
        const a = k * 0.85, rr = 0.06 + k * 0.045;
        return P('lathe', [[[0, 0], [0.095 - k * 0.012, 0], [0, 0.17]]], {
          pos: [Math.cos(a) * rr, 0.16 + k * 0.13, Math.sin(a) * rr],
          rot: [Math.cos(a) * 0.5, 0, -Math.sin(a) * 0.5],
          color: k % 2 ? '#7fb098' : '#6a9c86', metal: 0.3, rough: 0.5, anim: 'Float'
        });
      }),
      orb(0.10, 1.02, 0.24, 0.06, '#ffe9a8', 'Pulse')
    ]
  }
};

/* ============================================================
 * 6. 输出
 * ============================================================ */
// 通用棋子石面贴图（回退模板用）
const piecePNG = makePNG(64, 64, (x, y) => {
  const cx = x - 31.5, cy = y - 31.5;
  const diag = Math.abs(cx + cy) + Math.abs(cx - cy);
  const line = diag % 22 < 1.6;
  const rune = (Math.abs(cx) < 2 && Math.abs(cy) < 12) || (Math.abs(cy) < 2 && Math.abs(cx) < 12) ||
               (Math.abs(Math.abs(cx) - Math.abs(cy)) < 1.3 && Math.abs(cx) < 9);
  const shade = 222 - Math.floor(Math.abs(cx) / 4) - Math.floor(Math.abs(cy) / 8);
  if (rune) return [206, 170, 92, 255];
  if (line) return [168, 176, 190, 255];
  return [shade, shade + 4, Math.min(255, shade + 12), 255];
});
fs.writeFileSync(path.join(TEXTURES, 'piece.png'), piecePNG);

// 棋盘贴图：8 列 x 4 行，上两行偏冷（敌方）、下两行偏暖（我方）
const boardPNG = makePNG(512, 256, (x, y) => {
  const col = Math.floor(x / 64), row = Math.floor(y / 64), ix = x % 64, iy = y % 64;
  const grid = ix < 2 || iy < 2, dark = (col + row) % 2 === 0, player = row >= 2;
  let r, g, b;
  if (grid) { r = 92; g = 104; b = 128; }
  else if (dark) { r = player ? 74 : 58; g = player ? 70 : 68; b = player ? 66 : 88; }
  else { r = player ? 104 : 84; g = player ? 96 : 94; b = player ? 86 : 120; }
  if (x < 3 || y < 3 || x > 508 || y > 252) { r = 198; g = 168; b = 96; }
  return [r, g, b, 255];
});
fs.writeFileSync(path.join(TEXTURES, 'board.png'), boardPNG);

// 圆形徽章贴纸：每枚棋子脚下一枚，随棋子移动
fs.writeFileSync(path.join(TEXTURES, 'decal.png'), decalPNG());
console.log('  public/textures/decal.png          圆形徽章贴纸 (RGBA)');
fs.writeFileSync(path.join(TEXTURES, 'shadow.png'), shadowPNG());
console.log('  public/textures/shadow.png         接地软阴影贴片 (RGBA)');

// 通用回退棋子（与早期版本一致的旋转体 + 通用符文贴纸组）
const genericSuite = sigilSuite('olympus', 'generic');
const fallback = buildGLB('PantheonPiece', [
  P('lathe', [[[0, 0], [0.42, 0], [0.42, 0.10], [0.34, 0.14], [0.28, 0.18],
               [0.24, 0.56], [0.30, 0.64], [0.22, 0.72], [0.14, 0.84], [0, 1.02]], 24],
    { color: '#ffffff', metal: 0.25, rough: 0.65, tex: true, tint: true })
], genericSuite);
fs.writeFileSync(path.join(MODELS, 'piece.glb'), fallback.glb);
console.log('  public/models/piece.glb            ' + fallback.glb.length + ' bytes (回退模板)');

// 13 套专属建模 + 每套 4 张 PBR 贴纸
const manifest = {};
for (const [key, def] of Object.entries(UNIT_MODELS)) {
  const suite = sigilSuite(def.faction, def.sigil);
  fs.writeFileSync(path.join(UNITTEX, key + '.png'), suite.base);
  fs.writeFileSync(path.join(UNITTEX, key + '_normal.png'), suite.normal);
  fs.writeFileSync(path.join(UNITTEX, key + '_orm.png'), suite.orm);
  fs.writeFileSync(path.join(UNITTEX, key + '_glow.png'), suite.glow);
  const parts = [...BASE, ...def.parts];
  const r = buildGLB(key, parts, suite);
  fs.writeFileSync(path.join(MODELS, key + '.glb'), r.glb);
  manifest[key] = {
    file: key + '.glb', label: def.label, faction: def.faction,
    sigil: 'textures/units/' + key + '.png',
    normal: 'textures/units/' + key + '_normal.png',
    orm: 'textures/units/' + key + '_orm.png',
    glow: 'textures/units/' + key + '_glow.png',
    parts: parts.length, ...r.stats, bytes: r.glb.length
  };
  console.log('  public/models/' + (key + '.glb').padEnd(24) +
    String(r.glb.length).padStart(7) + ' bytes | ' +
    String(r.stats.parts).padStart(2) + ' parts | ' +
    String(r.stats.materials).padStart(2) + ' mats | ' +
    String(r.stats.tris).padStart(4) + ' tris | 4 贴纸');
}
fs.writeFileSync(path.join(MODELS, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log('  public/models/manifest.json        ' + Object.keys(manifest).length + ' 套模型清单');
console.log('  public/textures/units/*.png        ' + Object.keys(manifest).length + ' × 4 张 PBR 贴纸');
console.log('  public/textures/board.png / piece.png / decal.png / shadow.png  基础贴纸');
