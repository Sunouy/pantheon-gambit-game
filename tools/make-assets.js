/* make-assets.js — 程序化生成 3D 视图所需的基础资产（零第三方依赖）
 *
 *   node tools/make-assets.js
 *
 * 产出：
 *   public/models/piece.glb     神格棋子 GLB 模型（底座 + 柱身 + 宝石尖顶，内嵌 PNG 贴图）
 *   public/textures/piece.png   棋子基础贴图（同时内嵌进 GLB）
 *   public/textures/board.png   8x4 棋盘基础贴图
 *
 * 实现方式：纯 Node 手写 PNG（zlib）与 GLB 二进制容器 / glTF 2.0 JSON，
 * 不依赖 three、gltf-pipeline 或任何 npm 包，便于在任何机器上复现。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const MODELS = path.join(ROOT, 'public', 'models');
const TEXTURES = path.join(ROOT, 'public', 'textures');
fs.mkdirSync(MODELS, { recursive: true });
fs.mkdirSync(TEXTURES, { recursive: true });

/* ---------- 1. 极简 PNG 编码器（RGBA8，filter 0） ---------- */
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
    raw[p++] = 0; // filter: none
    for (let x = 0; x < w; x++) {
      const c = pixel(x, y);
      raw[p++] = c[0]; raw[p++] = c[1]; raw[p++] = c[2]; raw[p++] = c[3];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

/* ---------- 2. 基础贴图 ---------- */
// 棋子贴图：浅色石面 + 菱形刻纹 + 金色符文点，偏亮以便与阵营色相乘
const piecePNG = makePNG(64, 64, (x, y) => {
  const cx = x - 31.5, cy = y - 31.5;
  const diag = Math.abs(cx + cy) + Math.abs(cx - cy);        // 菱形网格
  const line = diag % 22 < 1.6;
  const rune = (Math.abs(cx) < 2 && Math.abs(cy) < 12) ||
               (Math.abs(cy) < 2 && Math.abs(cx) < 12) ||
               (Math.abs(Math.abs(cx) - Math.abs(cy)) < 1.3 && Math.abs(cx) < 9);
  const shade = 222 - Math.floor(Math.abs(cx) / 4) - Math.floor(Math.abs(cy) / 8);
  if (rune) return [206, 170, 92, 255];
  if (line) return [168, 176, 190, 255];
  return [shade, shade + 4, Math.min(255, shade + 12), 255];
});
fs.writeFileSync(path.join(TEXTURES, 'piece.png'), piecePNG);

// 棋盘贴图：8 列 x 4 行，上两行偏冷（敌方区）、下两行偏暖（我方区）
const boardPNG = makePNG(512, 256, (x, y) => {
  const col = Math.floor(x / 64), row = Math.floor(y / 64);
  const ix = x % 64, iy = y % 64;
  const grid = ix < 2 || iy < 2;
  const dark = (col + row) % 2 === 0;
  const player = row >= 2;
  let r, g, b;
  if (grid) { r = 92; g = 104; b = 128; }
  else if (dark) { r = player ? 74 : 58; g = player ? 70 : 68; b = player ? 66 : 88; }
  else { r = player ? 104 : 84; g = player ? 96 : 94; b = player ? 86 : 120; }
  // 外边框
  if (x < 3 || y < 3 || x > 508 || y > 252) { r = 198; g = 168; b = 96; }
  return [r, g, b, 255];
});
fs.writeFileSync(path.join(TEXTURES, 'board.png'), boardPNG);

/* ---------- 3. 棋子几何：绕 Y 轴旋转体（lathe） ---------- */
// profile: [半径, 高度]，自底心向上收尖，形成底座 + 柱身 + 宝石尖顶
const PROFILE = [
  [0.00, 0.00], [0.42, 0.00], [0.42, 0.10], [0.34, 0.14],
  [0.28, 0.18], [0.24, 0.56], [0.30, 0.64], [0.22, 0.72],
  [0.14, 0.84], [0.00, 1.02]
];
const SEG = 24;
const positions = [], normals = [], uvs = [], indices = [];
// 累积弧长用于 v 坐标
let total = 0;
const vAt = PROFILE.map((p, i) => {
  if (i > 0) total += Math.hypot(p[0] - PROFILE[i - 1][0], p[1] - PROFILE[i - 1][1]);
  return total;
});
for (let i = 0; i < PROFILE.length; i++) {
  const [r, y] = PROFILE[i];
  const prev = PROFILE[Math.max(0, i - 1)], next = PROFILE[Math.min(PROFILE.length - 1, i + 1)];
  const dr = next[0] - prev[0], dy = next[1] - prev[1];
  const nl = Math.hypot(dy, dr) || 1;
  for (let j = 0; j <= SEG; j++) {
    const a = (j / SEG) * Math.PI * 2;
    const c = Math.cos(a), s = Math.sin(a);
    positions.push(r * c, y, r * s);
    normals.push((dy * c) / nl, -dr / nl, (dy * s) / nl);
    uvs.push(j / SEG, vAt[i] / total);
  }
}
for (let i = 0; i < PROFILE.length - 1; i++) {
  for (let j = 0; j < SEG; j++) {
    const a = i * (SEG + 1) + j, b = a + SEG + 1;
    indices.push(a, b, a + 1, a + 1, b, b + 1);
  }
}

function f32(arr) { const b = Buffer.alloc(arr.length * 4); arr.forEach((v, i) => b.writeFloatLE(v, i * 4)); return b; }
function u16(arr) { const b = Buffer.alloc(arr.length * 2); arr.forEach((v, i) => b.writeUInt16LE(v, i * 2)); return b; }
function pad4(buf, fill) {
  const n = (4 - (buf.length % 4)) % 4;
  return n ? Buffer.concat([buf, Buffer.alloc(n, fill)]) : buf;
}

/* ---------- 4. 组装 GLB ---------- */
const chunks = [];
let offset = 0;
const views = [];
function addView(buf, target) {
  buf = pad4(buf, 0);
  const v = { buffer: 0, byteOffset: offset, byteLength: buf.length };
  if (target) v.target = target;
  views.push(v);
  chunks.push(buf);
  offset += buf.length;
  return views.length - 1;
}
const posView = addView(f32(positions), 34962);
const nrmView = addView(f32(normals), 34962);
const uvView = addView(f32(uvs), 34962);
const idxView = addView(u16(indices), 34963);
const imgView = addView(piecePNG, 0); // image bufferView 不带 target
const bin = Buffer.concat(chunks);

const min = [0, 0, 0], max = [0, 0, 0];
for (let i = 0; i < positions.length; i += 3) {
  for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], positions[i + k]); max[k] = Math.max(max[k], positions[i + k]); }
}
const gltf = {
  asset: { version: '2.0', generator: 'Pantheon Gambit make-assets.js' },
  scene: 0,
  scenes: [{ name: 'PantheonScene', nodes: [0] }],
  nodes: [{ name: 'PantheonPiece', mesh: 0 }],
  meshes: [{ name: 'CarvedChessPiece', primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
  materials: [{
    name: 'CarvedStone',
    pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0.25, roughnessFactor: 0.65 },
    doubleSided: true
  }],
  textures: [{ sampler: 0, source: 0 }],
  samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }],
  images: [{ name: 'pieceTexture', mimeType: 'image/png', bufferView: imgView }],
  accessors: [
    { bufferView: posView, componentType: 5126, count: positions.length / 3, type: 'VEC3', min, max },
    { bufferView: nrmView, componentType: 5126, count: normals.length / 3, type: 'VEC3' },
    { bufferView: uvView, componentType: 5126, count: uvs.length / 2, type: 'VEC2' },
    { bufferView: idxView, componentType: 5123, count: indices.length, type: 'SCALAR' }
  ],
  bufferViews: views,
  buffers: [{ byteLength: bin.length }]
};
const jsonBuf = pad4(Buffer.from(JSON.stringify(gltf), 'utf8'), 0x20);
const binBuf = pad4(bin, 0);
const header = Buffer.alloc(12);
header.writeUInt32LE(0x46546c67, 0);   // 'glTF'
header.writeUInt32LE(2, 4);            // version
header.writeUInt32LE(12 + 8 + jsonBuf.length + 8 + binBuf.length, 8);
const jsonHeader = Buffer.alloc(8);
jsonHeader.writeUInt32LE(jsonBuf.length, 0); jsonHeader.writeUInt32LE(0x4e4f534a, 4);
const binHeader = Buffer.alloc(8);
binHeader.writeUInt32LE(binBuf.length, 0); binHeader.writeUInt32LE(0x004e4942, 4);
const glb = Buffer.concat([header, jsonHeader, jsonBuf, binHeader, binBuf]);
fs.writeFileSync(path.join(MODELS, 'piece.glb'), glb);

console.log('generated:');
console.log('  public/models/piece.glb   ' + glb.length + ' bytes (' + positions.length / 3 + ' verts, ' + indices.length / 3 + ' tris)');
console.log('  public/textures/piece.png  ' + piecePNG.length + ' bytes');
console.log('  public/textures/board.png  ' + boardPNG.length + ' bytes');
