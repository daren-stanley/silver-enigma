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

/** The model's own name from a .pmx / .pmd header (no full parse). */
export function mmdModelName(bytes) {
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (sniffModel(bytes) === 'pmd') {
      // "Pmd", version float, 20-byte Shift-JIS name
      return new TextDecoder('shift_jis').decode(bytes.subarray(7, 27)).replace(/\0.*$/s, '').trim();
    }
    // "PMX ", version float, globals count, globals (first is text encoding: 0 UTF-16LE, 1 UTF-8), name
    const globals = view.getUint8(8);
    const utf8 = view.getUint8(9) === 1;
    const at = 9 + globals;
    const length = view.getInt32(at, true);
    return new TextDecoder(utf8 ? 'utf-8' : 'utf-16le').decode(bytes.subarray(at + 4, at + 4 + length)).trim();
  } catch {
    return '';
  }
}

/** Of several decodings of a name, the one that reads most like real text. */
function readableName(variants) {
  const score = text => [...text].reduce((sum, c) => {
    const code = c.codePointAt(0);
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3040 && code <= 0x30ff)) return sum + 2; // kanji/hanzi, kana
    if (code >= 0xff61 && code <= 0xff9f) return sum - 3; // half-width katakana: usually a wrong guess
    if (code >= 0x80 && code < 0x300) return sum - 1;      // Latin-1 accents: undecoded bytes
    return sum;
  }, 0);
  return [...variants].sort((a, b) => score(b) - score(a))[0];
}

function zipModels(entries) {
  return entries.filter(([name]) => nameVariants(name).some(n => /\.(pmx|pmd)$/i.test(n)))
    .sort((a, b) => b[1].length - a[1].length);
}

/**
 * The models inside an MMD zip (some zips hold several characters or outfits):
 * [{ entry, path, name, size }], biggest first. entry is what loadMmd takes.
 */
export function listMmdModels(bytes) {
  if (sniffModel(bytes) !== 'zip') return [];
  const entries = Object.entries(unzipSync(bytes, { filter: file => /\.(pmx|pmd)$/i.test(file.name) }));
  return zipModels(entries).map(([entry, data]) => {
    const variants = nameVariants(entry);
    const path = readableName(variants);
    return { entry, path, name: mmdModelName(data) || path.split('/').pop().replace(/\.(pmx|pmd)$/i, ''), size: data.length };
  });
}

/**
 * Load an MMD model from a .zip (model + textures) or a bare .pmx/.pmd.
 * In a zip with several models, entry (from listMmdModels) picks one;
 * otherwise the biggest is used. Resolves to a Group in metres holding the
 * SkinnedMesh, once its textures have loaded.
 */
export async function loadMmd(bytes, { entry } = {}) {
  const kind = sniffModel(bytes);
  let modelBytes = bytes;
  const files = new Map(); // normalised path relative to the model -> blob URL
  const byName = new Map(); // file name only -> blob URL (fallback)
  const urls = [];

  if (kind === 'zip') {
    const entries = Object.entries(unzipSync(bytes)).filter(([, data]) => data.length);
    const models = zipModels(entries);
    if (!models.length) throw new Error('no .pmx or .pmd model inside the zip');
    const chosen = entry ? models.find(([name]) => name === entry) : models[0];
    if (!chosen) throw new Error(`"${entry}" is not in the zip any more`);
    const [modelName, data] = chosen;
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
