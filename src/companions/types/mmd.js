import * as THREE from 'three';
import { MMDLoader } from 'three/examples/jsm/loaders/MMDLoader.js';
import { unzipSync } from 'three/examples/jsm/libs/fflate.module.js';

/**
 * MikuMikuDance models (.pmx / .pmd), usually shared as a .zip with the model
 * and its textures. The zip is opened in the browser; nothing is uploaded.
 *
 * Zips made on Japanese or Chinese Windows store file names in Shift-JIS or
 * GBK, while the .pmx names its textures in Unicode, so every entry is
 * indexed under each plausible decoding of its name.
 */

export const MMD_UNIT = 0.08; // MMD models are built in units of 8 cm
const BASE = 'mmd-local://model/';
const IMAGE = /\.(png|jpe?g|bmp|tga|gif|webp|spa|sph)$/i;
const BLANK = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

/** 'zip' | 'pmx' | 'pmd' | 'glb' | null from a file's first bytes. */
export function sniffModel(bytes) {
  const head = String.fromCharCode(...bytes.slice(0, 4));
  if (head === 'glTF') return 'glb';
  if (head === 'PK\x03\x04') return 'zip';
  if (head === 'PMX ') return 'pmx';
  if (head.startsWith('Pmd')) return 'pmd';
  return null;
}

const normalise = path => path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/{2,}/g, '/').toLowerCase();

function nameVariants(name) {
  const out = new Set([name]);
  // fflate decodes names without the UTF-8 flag as Latin-1: get the bytes back.
  if ([...name].every(c => c.charCodeAt(0) < 256)) {
    const bytes = Uint8Array.from(name, c => c.charCodeAt(0));
    for (const encoding of ['utf-8', 'shift_jis', 'gbk', 'big5']) {
      try { out.add(new TextDecoder(encoding, { fatal: true }).decode(bytes)); } catch { /* not this encoding */ }
    }
  }
  return [...out];
}

/**
 * Load an MMD model from a .zip (model + textures) or a bare .pmx/.pmd.
 * Resolves to a Group in metres holding the SkinnedMesh, once its textures
 * have loaded.
 */
export async function loadMmd(bytes) {
  const kind = sniffModel(bytes);
  let modelBytes = bytes;
  const files = new Map(); // normalised path relative to the model -> blob URL
  const byName = new Map(); // file name only -> blob URL (fallback)
  const urls = [];

  if (kind === 'zip') {
    const entries = Object.entries(unzipSync(bytes)).filter(([, data]) => data.length);
    const models = entries.filter(([name]) => nameVariants(name).some(n => /\.(pmx|pmd)$/i.test(n)))
      .sort((a, b) => b[1].length - a[1].length);
    if (!models.length) throw new Error('no .pmx or .pmd model inside the zip');
    const [modelName, data] = models[0];
    modelBytes = data;
    const dirs = nameVariants(modelName).map(n => normalise(n).replace(/[^/]*$/, ''));
    for (const [name, data] of entries) {
      const variants = nameVariants(name);
      if (!variants.some(n => IMAGE.test(n))) continue;
      const url = URL.createObjectURL(new Blob([data]));
      urls.push(url);
      for (const variant of variants.map(normalise)) {
        for (const dir of dirs) if (variant.startsWith(dir)) files.set(variant.slice(dir.length), url);
        byName.set(variant.split('/').pop(), url);
      }
    }
  } else if (kind !== 'pmx' && kind !== 'pmd') {
    throw new Error('not an MMD model (.pmx / .pmd, or a .zip containing one)');
  }

  const modelUrl = URL.createObjectURL(new Blob([modelBytes]));
  urls.push(modelUrl);
  const manager = new THREE.LoadingManager();
  manager.setURLModifier(url => {
    if (!url.startsWith(BASE)) return url;
    const path = normalise(decodeURIComponent(url.slice(BASE.length)));
    if (path === 'model.pmx') return modelUrl;
    // Missing textures (or a bare .pmx) render untextured instead of failing.
    return files.get(path) ?? byName.get(path.split('/').pop()) ?? BLANK;
  });
  const done = new Promise(resolve => { manager.onLoad = resolve; });
  const loader = new MMDLoader(manager);
  const mesh = await new Promise((resolve, reject) => loader.load(`${BASE}model.pmx`, resolve, undefined, reject));
  await done;
  urls.forEach(url => URL.revokeObjectURL(url));

  mesh.name ||= 'mmd-model';
  const model = new THREE.Group();
  model.name = 'mmd';
  model.add(mesh);
  model.scale.setScalar(MMD_UNIT);
  return model;
}
