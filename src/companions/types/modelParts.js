import * as THREE from 'three';

/**
 * The parts of a loaded model, for the Parts view (check / correct what the
 * import made of each one): every mesh, or every material of a mesh that has
 * many (MMD, some XPS), with its name, material, texture, size and the bone
 * that moves it. Keyed by traversal index of the package template (the same
 * order every companion's copy traverses in): "12" or "12:3" (mesh 12,
 * material 3).
 *
 * A part is tagged 'body' (always shown), 'hidden' (never shown) or a
 * clothes group (taken off / put on in the headset's Clothes tab). The tags
 * the user sets are saved with the model ("My models" record.parts):
 *   { groups: [{ label, worn }], tags: { "12": 0, "12:3": "body", "14": "hidden" } }
 * (a number is a group index). They replace the automatic garment search.
 */
export function partKey(node, slot) { return slot === undefined || slot === null ? `${node}` : `${node}:${slot}`; }

export function listParts(root) {
  const nodes = [];
  root.traverse(node => nodes.push(node));
  const parts = [];
  nodes.forEach((node, index) => {
    if (!node.isMesh || !node.material) return;
    const list = Array.isArray(node.material) ? node.material : null;
    const geometry = node.geometry;
    const count = geometry.index ? geometry.index.count : geometry.attributes.position?.count ?? 0;
    const groups = list && list.length > 1 && geometry.groups.length ? geometry.groups : null;
    const rigidBone = node.isSkinnedMesh ? null : boneAncestor(node);
    const add = (slot, material, start, length) => parts.push({
      key: partKey(index, slot), node: index, slot, mesh: node, material,
      name: node.userData.xps?.name ?? node.name ?? '',
      materialName: material?.name ?? '',
      triangles: Math.round(length / 3),
      bone: node.isSkinnedMesh ? mainBone(node, start, length) : rigidBone?.name ?? null,
      rigid: !node.isSkinnedMesh && !!rigidBone,
      shown: node.visible && material?.visible !== false
    });
    if (groups) {
      const used = new Set();
      for (const group of groups) {
        const slot = group.materialIndex ?? 0;
        if (used.has(slot) || !list[slot]) continue;
        used.add(slot);
        const length = groups.filter(g => (g.materialIndex ?? 0) === slot).reduce((n, g) => n + Math.min(g.count, count - g.start), 0);
        add(slot, list[slot], group.start, length);
      }
    } else add(undefined, list ? list[0] : node.material, 0, count);
  });
  return parts;
}

/** The nearest bone above a mesh that isn't skinned (a sword in a hand bone). */
function boneAncestor(node) {
  for (let p = node.parent; p; p = p.parent) if (p.isBone) return p;
  return null;
}

/** The bone that carries most of a skinned mesh's weight (over the index range start..start+length). */
function mainBone(mesh, start, length) {
  const geometry = mesh.geometry;
  const skinIndex = geometry.attributes.skinIndex, skinWeight = geometry.attributes.skinWeight;
  const bones = mesh.skeleton?.bones;
  if (!skinIndex || !skinWeight || !bones?.length) return null;
  const index = geometry.index;
  const sums = new Float64Array(bones.length);
  const seen = new Uint8Array(skinIndex.count);
  const end = Math.min(start + length, index ? index.count : skinIndex.count);
  const step = Math.max(1, Math.floor((end - start) / 60000)); // big meshes: a sample is plenty
  for (let i = start; i < end; i += step) {
    const v = index ? index.getX(i) : i;
    if (seen[v]) continue;
    seen[v] = 1;
    for (let k = 0; k < 4; k++) {
      const w = skinWeight.getComponent(v, k);
      if (w > 0) sums[skinIndex.getComponent(v, k)] += w;
    }
  }
  let best = -1;
  for (let b = 0; b < sums.length; b++) if (best < 0 || sums[b] > sums[best]) best = b;
  return best >= 0 && sums[best] > 0 ? bones[best].name : null;
}

/** Tags for every part from what the automatic search found (garments: [{ label, worn, parts }]). */
export function autoTags(parts, garments) {
  const tags = {};
  for (const part of parts) tags[part.key] = 'body';
  garments.forEach((garment, i) => { for (const p of garment.parts) tags[partKey(p.node, p.slot)] = i; });
  return { groups: garments.map(({ label, worn }) => ({ label, worn })), tags };
}

/**
 * Garments from saved tags, and the template made to match: body parts shown,
 * hidden ones hidden (so an XPS alternate tagged body shows, a stray prop
 * tagged hidden never does). Returns garments as findGarments does.
 */
export function garmentsFromTags(root, saved) {
  const nodes = [];
  root.traverse(node => nodes.push(node));
  const groups = (saved.groups ?? []).map(group => ({ label: group.label || 'Part', worn: group.worn !== false, parts: [] }));
  for (const [key, tag] of Object.entries(saved.tags ?? {})) {
    const [n, s] = key.split(':');
    const node = nodes[+n];
    if (!node?.isMesh) continue;
    const slot = s === undefined ? undefined : +s;
    if (typeof tag === 'number') { groups[tag]?.parts.push(slot === undefined ? { node: +n } : { node: +n, slot }); continue; }
    const visible = tag !== 'hidden';
    if (slot === undefined) node.visible = visible;
    else if (Array.isArray(node.material) && node.material[slot]) node.material[slot].visible = visible;
  }
  // Group parts start shown (the garment's worn state decides on each companion).
  for (const group of groups) {
    for (const { node, slot } of group.parts) {
      if (slot === undefined) nodes[node].visible = true;
      else nodes[node].material[slot].visible = true;
    }
  }
  const used = new Set();
  return groups.filter(group => group.parts.length).map(group => {
    let id = group.label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'part';
    while (used.has(id)) id += '+';
    used.add(id);
    return { id, ...group };
  });
}

/** A small picture of a material's texture (data URL), or null. */
export function textureThumb(material, size = 56) {
  const image = material?.map?.image;
  if (!image || !(image.width || image.videoWidth)) return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (image instanceof ImageData) {
      const tmp = document.createElement('canvas');
      tmp.width = image.width; tmp.height = image.height;
      tmp.getContext('2d').putImageData(image, 0, 0);
      ctx.drawImage(tmp, 0, 0, size, size);
    } else ctx.drawImage(image, 0, 0, size, size);
    return canvas.toDataURL('image/png');
  } catch { return null; }
}

/** A texture's name for the list ("Body_diffuse.png"), or ''. */
export function textureName(material) {
  const map = material?.map;
  if (!map) return '';
  if (map.name) return map.name;
  const src = map.image?.currentSrc ?? map.image?.src ?? '';
  return src && !src.startsWith('blob:') && !src.startsWith('data:') ? decodeURIComponent(src.split('/').pop().split('?')[0]) : '';
}

export const COLOR_HEX = material => material?.color instanceof THREE.Color ? `#${material.color.getHexString()}` : '#888888';
