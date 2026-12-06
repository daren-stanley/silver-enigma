/**
 * XNALara / XPS models (.xps binary, and the older header-less .mesh), common
 * for game-character ports. No three.js loader exists, so this reads the
 * format directly (layout as in the XNALara-io-Tools Blender add-on):
 *
 *   [header]   magic 323232, version, "XNAaraL", settings block (skipped)
 *   bones      name, parent index (int16, -1 = root), rest position (world)
 *   meshes     name, UV layer count, textures (file name + UV layer),
 *              vertices (position, normal, RGBA, UVs [+ tangents in old
 *              versions], bone indices + weights [variable count from v3]),
 *              triangles (uint32 ×3)
 *
 * parseXps() is plain JavaScript (runs in Node for tools and tests);
 * buildXpsModel() turns the result into three.js skinned meshes.
 */

const MAGIC = 323232;

class Reader {
  constructor(bytes) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.at = 0;
    this.utf8 = new TextDecoder('utf-8');
  }
  u8() { return this.view.getUint8(this.at++); }
  u16() { const v = this.view.getUint16(this.at, true); this.at += 2; return v; }
  i16() { const v = this.view.getInt16(this.at, true); this.at += 2; return v; }
  u32() { const v = this.view.getUint32(this.at, true); this.at += 4; return v; }
  f32() { const v = this.view.getFloat32(this.at, true); this.at += 4; return v; }
  skip(n) { this.at += n; }
  /** .NET BinaryWriter string: 7-bit encoded length, then UTF-8. */
  string() {
    let length = 0;
    let shift = 0;
    for (;;) {
      const b = this.u8();
      length |= (b & 0x7f) << shift;
      if (b < 0x80) break;
      shift += 7;
    }
    const text = this.utf8.decode(this.bytes.subarray(this.at, this.at + length));
    this.at += length;
    return text;
  }
}

/** True if the bytes start like an .xps file (header magic). */
export function isXps(bytes) {
  return bytes.length >= 4 && new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true) === MAGIC;
}

export function parseXps(bytes) {
  const r = new Reader(bytes);
  let major = 1;
  let minor = 0;
  let hasHeader = false;
  if (r.view.getUint32(0, true) === MAGIC) {
    hasHeader = true;
    r.u32();
    major = r.u16();
    minor = r.u16();
    r.string(); // "XNAaraL"
    const settingsLength = r.u32(); // in 4-byte units
    r.string(); // machine name
    r.string(); // user name
    r.string(); // files
    r.skip(settingsLength * 4); // settings (default pose, flags): not needed
  }
  // Old versions (and header-less .mesh) store a tangent per UV layer;
  // version 3+ stores a variable number of bone weights per vertex.
  const hasTangents = !hasHeader || (major <= 2 && minor <= 12);
  const variableWeights = hasHeader && major >= 3;

  const bones = [];
  const boneCount = r.u32();
  for (let i = 0; i < boneCount; i++) {
    const name = r.string();
    const parent = r.i16();
    bones.push({ name, parent, position: [r.f32(), r.f32(), r.f32()] });
  }

  const meshes = [];
  const meshCount = r.u32();
  for (let m = 0; m < meshCount; m++) {
    const name = r.string() || `mesh${m}`;
    const uvLayers = r.u32();
    const textures = [];
    const textureCount = r.u32();
    for (let t = 0; t < textureCount; t++) {
      const file = r.string().split(/[\\/]/).pop();
      textures.push({ file, uvLayer: r.u32() });
    }
    const count = r.u32();
    const positions = new Float32Array(count * 3);
    const normals = new Float32Array(count * 3);
    const colors = new Uint8Array(count * 4);
    const uvs = new Float32Array(count * 2); // first UV layer
    const skinIndex = new Uint16Array(count * 4);
    const skinWeight = new Float32Array(count * 4);
    for (let v = 0; v < count; v++) {
      for (let k = 0; k < 3; k++) positions[v * 3 + k] = r.f32();
      for (let k = 0; k < 3; k++) normals[v * 3 + k] = r.f32();
      for (let k = 0; k < 4; k++) colors[v * 4 + k] = r.u8();
      for (let layer = 0; layer < uvLayers; layer++) {
        const u = r.f32(), w = r.f32();
        if (layer === 0) { uvs[v * 2] = u; uvs[v * 2 + 1] = w; }
        if (hasTangents) r.skip(16);
      }
      if (boneCount) {
        const n = variableWeights ? r.u16() : 4;
        const index = [];
        const weight = [];
        for (let k = 0; k < n; k++) index.push(r.i16());
        for (let k = 0; k < n; k++) weight.push(r.f32());
        // Keep the four strongest influences, normalised.
        const order = index.map((_, k) => k).sort((a, b) => weight[b] - weight[a]).slice(0, 4);
        const total = order.reduce((sum, k) => sum + Math.max(weight[k], 0), 0) || 1;
        order.forEach((k, slot) => {
          skinIndex[v * 4 + slot] = Math.max(index[k], 0);
          skinWeight[v * 4 + slot] = Math.max(weight[k], 0) / total;
        });
      }
    }
    const faceCount = r.u32();
    const indices = new Uint32Array(faceCount * 3);
    for (let i = 0; i < indices.length; i++) indices[i] = r.u32();
    meshes.push({ name, uvLayers, textures, positions, normals, colors, uvs, skinIndex, skinWeight, indices });
  }
  return { version: hasHeader ? `${major}.${minor}` : 'mesh', bones, meshes, bytesRead: r.at, bytesTotal: bytes.length };
}

// Render groups whose textures use alpha (XNALara's numbering); the others are opaque.
const ALPHA_GROUPS = new Set([6, 7, 8, 9, 11, 12, 13, 15, 17, 19, 25, 26, 28, 30, 31, 32, 34, 36, 38, 40, 42]);

/**
 * "5_+ClothNormal_1.0_0_0.001" → { group: 5, name: 'ClothNormal', hidden: false }.
 * XPS mesh names carry a render group and optional parts: "+name" shown by
 * default, "-name" hidden (alternative clothes and the like).
 */
export function xpsMeshInfo(raw) {
  const match = /^(\d+)_(.*)$/.exec(raw);
  const group = match ? Number(match[1]) : 0;
  let name = (match ? match[2] : raw).split('_')[0] || raw;
  let hidden = false;
  if (name.startsWith('-')) { hidden = true; name = name.slice(1); } else if (name.startsWith('+')) name = name.slice(1);
  return { group, name, hidden };
}

/**
 * Build three.js skinned meshes from parseXps() output. textureUrl(file)
 * resolves a texture file name; loader is a THREE.TextureLoader.
 */
export function buildXpsModel(THREE, parsed, textureLoader, textureUrl) {
  const bones = parsed.bones.map(b => Object.assign(new THREE.Bone(), { name: b.name }));
  const model = new THREE.Group();
  model.name = 'xps';
  parsed.bones.forEach((b, i) => {
    const p = b.position;
    if (b.parent >= 0 && b.parent < bones.length && b.parent !== i) {
      const q = parsed.bones[b.parent].position;
      bones[i].position.set(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
      bones[b.parent].add(bones[i]);
    } else {
      bones[i].position.set(p[0], p[1], p[2]);
      model.add(bones[i]);
    }
  });
  model.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones); // inverses from the rest pose just set up

  const textures = new Map();
  const texture = file => {
    if (!textures.has(file)) {
      const t = textureLoader.load(textureUrl(file));
      t.flipY = false; // XPS UVs start at the top-left
      t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      textures.set(file, t);
    }
    return textures.get(file);
  };

  for (const mesh of parsed.meshes) {
    const info = xpsMeshInfo(mesh.name);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(mesh.uvs, 2));
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(mesh.skinIndex, 4));
    geometry.setAttribute('skinWeight', new THREE.BufferAttribute(mesh.skinWeight, 4));
    geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
    const alpha = ALPHA_GROUPS.has(info.group);
    const diffuse = mesh.textures[0]?.file;
    const material = new THREE.MeshStandardMaterial({
      name: info.name,
      map: diffuse ? texture(diffuse) : null,
      side: THREE.DoubleSide,
      roughness: 0.85,
      metalness: 0,
      transparent: alpha,
      alphaTest: alpha ? 0.02 : 0,
      depthWrite: true
    });
    const skinned = new THREE.SkinnedMesh(geometry, material);
    skinned.name = info.name;
    skinned.visible = !info.hidden;
    skinned.userData.xps = info;
    model.add(skinned);
    skinned.bind(skeleton);
  }
  return model;
}
