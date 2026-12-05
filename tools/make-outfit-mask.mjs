#!/usr/bin/env node
/**
 * Make a first-pass outfit mask for a rigged .glb companion.
 *
 *   node tools/make-outfit-mask.mjs model.glb [--material cloth] [--out outfit-mask.png]
 *                                   [--zones zones.json] [--skin-tolerance 25]
 *
 * The mask is a PNG laid over the model's texture: red = zone 1, green =
 * zone 2, blue = zone 3 (default zones: top, skirt, socks). It is built from
 * the model itself:
 *   1. every triangle of the clothing material is assigned to a body region
 *      from the bones that move it (arms + spine → top, hips + thighs → skirt,
 *      shins + feet → socks);
 *   2. texels that look like skin (the colour of the head/hand areas) are left
 *      out, so bare arms and legs aren't recoloured.
 * It's a starting point: open it over the texture in Krita/Photopea/GIMP to
 * touch it up if a zone catches too much or too little.
 *
 * zones.json (optional) for other wardrobes, e.g. trousers:
 *   [{ "id": "top", "label": "Top", "joints": ["spine", "lUpperArm", "lForearm", "rUpperArm", "rForearm"] },
 *    { "id": "trousers", "label": "Trousers", "joints": ["hips", "lThigh", "rThigh", "lShin", "rShin"] },
 *    { "id": "shoes", "label": "Shoes", "joints": ["lFoot", "rFoot"] }]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { PNG } from 'pngjs';
import { JOINTS, mapBones, sanitizeName } from '../src/companions/types/boneMap.js';

const DEFAULT_ZONES = [
  { id: 'top', label: 'Top', joints: ['spine', 'lUpperArm', 'lForearm', 'rUpperArm', 'rForearm'] },
  { id: 'skirt', label: 'Skirt', joints: ['hips', 'lThigh', 'rThigh'] },
  { id: 'socks', label: 'Socks', joints: ['lShin', 'rShin', 'lFoot', 'rFoot'] }
];
const SKIN_JOINTS = ['head', 'neck', 'lHand', 'rHand'];
const CHANNELS = ['r', 'g', 'b'];

const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const file = args.find(a => a.endsWith('.glb'));
if (!file) { console.error('Usage: node tools/make-outfit-mask.mjs model.glb [--material name] [--out outfit-mask.png] [--zones zones.json]'); process.exit(1); }
const zones = option('zones') ? JSON.parse(readFileSync(option('zones'), 'utf8')) : DEFAULT_ZONES;
if (zones.length > 3) { console.error('One mask holds up to 3 zones (red, green, blue). Run the tool again with --zones for more, into a second mask file.'); process.exit(1); }
const skinTolerance = Number(option('skin-tolerance', 25));
const out = option('out', 'outfit-mask.png');

// ---------------------------------------------------------------- parse glb --
const data = readFileSync(file);
if (data.toString('ascii', 0, 4) !== 'glTF') throw new Error('Not a .glb file');
const jsonLength = data.readUInt32LE(12);
const gltf = JSON.parse(data.toString('utf8', 20, 20 + jsonLength));
const binStart = 20 + jsonLength + 8;
const bin = data.subarray(binStart, binStart + data.readUInt32LE(20 + jsonLength));

const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const TYPES = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
function accessor(index) {
  const a = gltf.accessors[index];
  const view = gltf.bufferViews[a.bufferView];
  const Type = TYPES[a.componentType];
  const n = COMPONENTS[a.type];
  const stride = view.byteStride ?? n * Type.BYTES_PER_ELEMENT;
  const base = (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const max = { 5121: 255, 5123: 65535, 5120: 127, 5122: 32767 }[a.componentType];
  const out = new Float64Array(a.count * n);
  const dv = new DataView(bin.buffer, bin.byteOffset);
  const read = { 5120: 'getInt8', 5121: 'getUint8', 5122: 'getInt16', 5123: 'getUint16', 5125: 'getUint32', 5126: 'getFloat32' }[a.componentType];
  for (let i = 0; i < a.count; i++) {
    for (let c = 0; c < n; c++) {
      let v = dv[read](base + i * stride + c * Type.BYTES_PER_ELEMENT, true);
      if (a.normalized && max) v /= max;
      out[i * n + c] = v;
    }
  }
  return out;
}
function image(index) {
  const img = gltf.images[index];
  const view = gltf.bufferViews[img.bufferView];
  const bytes = bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
  if (img.mimeType && img.mimeType !== 'image/png') throw new Error(`texture is ${img.mimeType}; this tool reads PNG textures only`);
  return PNG.sync.read(Buffer.from(bytes));
}

// ------------------------------------------------------------ bones → zones --
const skin = gltf.skins?.[0];
if (!skin) throw new Error('model has no skeleton');
const nodes = gltf.nodes.map(n => ({ name: sanitizeName(n.name), children: [] }));
gltf.nodes.forEach((n, i) => (n.children ?? []).forEach(c => { nodes[c].parent = nodes[i]; nodes[i].children.push(nodes[c]); }));
const { map, missing } = mapBones(skin.joints.map(i => nodes[i]));
if (missing.length) throw new Error(`bones not found for ${missing.join(', ')}; run tools/inspect-model.mjs`);
const jointOf = new Map(JOINTS.map(j => [map[j], j]));
// Each skin joint belongs to its nearest mapped ancestor (skirt bones → thigh, hair → head…).
const regionOfSkinJoint = skin.joints.map(i => {
  for (let node = nodes[i]; node; node = node.parent) if (jointOf.has(node)) return jointOf.get(node);
  return null;
});
const zoneOfJoint = {};
zones.forEach((zone, z) => zone.joints.forEach(j => { zoneOfJoint[j] = z; }));

// ----------------------------------------------------------------- material --
// Default: the textured material with the most vertices moved mainly by
// clothing-zone bones (so hair and face materials are skipped).
const materialName = option('material');
const usage = new Map();
for (const mesh of gltf.meshes) for (const p of mesh.primitives) {
  if (p.material === undefined || !p.attributes.JOINTS_0) continue;
  const joints = accessor(p.attributes.JOINTS_0);
  const weights = accessor(p.attributes.WEIGHTS_0);
  let score = 0;
  for (let v = 0; v < joints.length / 4; v++) {
    let best = 0;
    for (let c = 1; c < 4; c++) if (weights[v * 4 + c] > weights[v * 4 + best]) best = c;
    if (zoneOfJoint[regionOfSkinJoint[joints[v * 4 + best]]] !== undefined) score++;
  }
  usage.set(p.material, (usage.get(p.material) ?? 0) + score);
}
const materialIndex = materialName
  ? gltf.materials.findIndex(m => m.name === materialName)
  : [...usage.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? -1;
if (materialIndex < 0) throw new Error(`material "${materialName}" not found. Materials: ${gltf.materials.map(m => m.name).join(', ')}`);
const material = gltf.materials[materialIndex];
const textureIndex = material.pbrMetallicRoughness?.baseColorTexture?.index;
if (textureIndex === undefined) throw new Error(`material "${material.name}" has no texture`);
const base = image(gltf.textures[textureIndex].source);
const W = base.width;
const H = base.height;
console.log(`Material "${material.name}", texture ${W}×${H}`);

// --------------------------------------------------------------- rasterise --
const zoneOf = new Int8Array(W * H).fill(-1);  // zone per texel (-1 none)
const skinArea = new Uint8Array(W * H);          // texels on head/hands
function rasterise(uv, fill) {
  const [x0, y0, x1, y1, x2, y2] = uv;
  const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2))), maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1, x2)));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2))), maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1, y2)));
  const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
  if (Math.abs(area) < 1e-9) return;
  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
    const px = x + 0.5, py = y + 0.5;
    const w0 = ((x1 - px) * (y2 - py) - (x2 - px) * (y1 - py)) / area;
    const w1 = ((x2 - px) * (y0 - py) - (x0 - px) * (y2 - py)) / area;
    const w2 = 1 - w0 - w1;
    if (w0 >= -0.01 && w1 >= -0.01 && w2 >= -0.01) fill(y * W + x);
  }
}
let triangles = 0;
for (const mesh of gltf.meshes) for (const p of mesh.primitives) {
  if (p.material !== materialIndex) continue;
  const uvs = accessor(p.attributes.TEXCOORD_0);
  const joints = accessor(p.attributes.JOINTS_0);
  const weights = accessor(p.attributes.WEIGHTS_0);
  const count = gltf.accessors[p.attributes.POSITION].count;
  const indices = p.indices !== undefined ? accessor(p.indices) : Array.from({ length: count }, (_, i) => i);
  for (let t = 0; t < indices.length; t += 3) {
    const scores = new Float64Array(zones.length + 1); // last = skin areas
    const uv = [];
    for (let k = 0; k < 3; k++) {
      const v = indices[t + k];
      uv.push(uvs[v * 2] * W, uvs[v * 2 + 1] * H); // glTF UV origin is the image's top-left
      for (let c = 0; c < 4; c++) {
        const region = regionOfSkinJoint[joints[v * 4 + c]];
        const w = weights[v * 4 + c];
        if (!w || !region) continue;
        if (zoneOfJoint[region] !== undefined) scores[zoneOfJoint[region]] += w;
        else if (SKIN_JOINTS.includes(region)) scores[zones.length] += w;
      }
    }
    let best = -1, bestScore = 0;
    scores.forEach((s, i) => { if (s > bestScore) { best = i; bestScore = s; } });
    if (best < 0) continue;
    triangles++;
    if (best === zones.length) rasterise(uv, i => { skinArea[i] = 1; });
    else rasterise(uv, i => { if (zoneOf[i] < 0) zoneOf[i] = best; });
  }
}

// ----------------------------------------------------------- skin colours --
// The most common colours on head/hand areas are taken as skin tones.
const buckets = new Map();
for (let i = 0; i < W * H; i++) {
  if (!skinArea[i]) continue;
  const key = (base.data[i * 4] >> 3) << 10 | (base.data[i * 4 + 1] >> 3) << 5 | (base.data[i * 4 + 2] >> 3);
  buckets.set(key, (buckets.get(key) ?? 0) + 1);
}
const skinTones = [...buckets.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
  .map(([key]) => [((key >> 10) & 31) * 8 + 4, ((key >> 5) & 31) * 8 + 4, (key & 31) * 8 + 4]);
const isSkin = i => skinTones.some(([r, g, b]) =>
  Math.hypot(base.data[i * 4] - r, base.data[i * 4 + 1] - g, base.data[i * 4 + 2] - b) < skinTolerance);

// ------------------------------------------------------------- write mask --
const mask = new PNG({ width: W, height: H });
const stats = zones.map(() => ({ texels: 0, skin: 0 }));
for (let i = 0; i < W * H; i++) {
  mask.data[i * 4 + 3] = 255;
  const z = zoneOf[i];
  if (z < 0 || base.data[i * 4 + 3] < 10) continue;
  if (isSkin(i)) { stats[z].skin++; continue; }
  mask.data[i * 4 + z] = 255;
  stats[z].texels++;
}
// Grow zones by 2 px so texture filtering doesn't leave seams at island edges.
for (let pass = 0; pass < 2; pass++) {
  const copy = Buffer.from(mask.data);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = (y * W + x) * 4;
    for (let c = 0; c < zones.length; c++) {
      if (copy[i + c]) continue;
      if (copy[i + c - 4] || copy[i + c + 4] || copy[i + c - W * 4] || copy[i + c + W * 4]) mask.data[i + c] = 255;
    }
  }
}
writeFileSync(out, PNG.sync.write(mask));

const total = W * H;
console.log(`Triangles assigned: ${triangles}`);
console.log(`Skin tones found: ${skinTones.map(c => '#' + c.map(v => v.toString(16).padStart(2, '0')).join('')).join(', ')}`);
zones.forEach((zone, z) => console.log(`  ${CHANNELS[z]}  ${zone.label.padEnd(10)} ${(100 * stats[z].texels / total).toFixed(1)}% of texture` +
  (stats[z].skin ? ` (left out ${(100 * stats[z].skin / total).toFixed(1)}% as skin)` : '')));
console.log(`\nWrote ${out}. Add to the companion's manifest.json:\n`);
console.log(JSON.stringify({ outfit: {
  material: material.name,
  zones: zones.map((zone, z) => ({ id: zone.id, label: zone.label, mask: basename(out), channel: CHANNELS[z] }))
} }, null, 2));
