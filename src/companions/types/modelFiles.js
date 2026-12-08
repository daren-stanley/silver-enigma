import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { MMDLoader } from 'three/examples/jsm/loaders/MMDLoader.js';
import { TGALoader } from 'three/examples/jsm/loaders/TGALoader.js';
import { unzipSync } from 'three/examples/jsm/libs/fflate.module.js';
import { isXps, parseXps, buildXpsModel } from './xps.js';

/**
 * Reads every model file the app accepts, from the bytes alone (file names
 * from the headset's file picker can't be trusted to have an extension):
 *
 *   .glb / .vrm   glTF binary
 *   .fbx          Autodesk FBX 7.x, binary or ASCII (Mixamo, Unity/Sketchfab exports)
 *   .pmx / .pmd   MikuMikuDance
 *   .xps          XNALara / XPS (game-character ports); see xps.js
 *   .zip .7z .rar any of the above plus its textures; may hold several models
 *
 * Archives are opened in the browser; nothing is uploaded. .7z and .rar use
 * 7-Zip compiled to WebAssembly (the 7z-wasm package, LGPL + unRAR
 * restriction), downloaded only the first time one is opened. Zips made on Japanese
 * or Chinese Windows store file names in Shift-JIS or GBK while the model
 * names its textures in Unicode, so every entry is indexed under each
 * plausible decoding of its name.
 */

export const MMD_UNIT = 0.08; // MMD models are built in units of 8 cm
const BASE = 'local-model://files/';
const IMAGE = /\.(png|jpe?g|bmp|tga|gif|webp|spa|sph|dds|tif|tiff)$/i;
const MODEL = /\.(pmx|pmd|fbx|glb|vrm|xps)$/i;
const BLANK = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
const gltfLoader = new GLTFLoader();

/** 'glb' | 'fbx' | 'xps' | 'pmx' | 'pmd' | 'zip' | '7z' | 'rar' | null from a file's first bytes (pass at least 32). */
export function sniffModel(bytes) {
  const head = String.fromCharCode(...bytes.slice(0, 32));
  if (head.startsWith('glTF')) return 'glb';
  if (isXps(bytes)) return 'xps';
  if (head.startsWith('PK\x03\x04')) return 'zip';
  if (head.startsWith('7z\xBC\xAF\x27\x1C')) return '7z';
  if (head.startsWith('Rar!\x1A\x07')) return 'rar';
  if (head.startsWith('PMX ')) return 'pmx';
  if (head.startsWith('Pmd')) return 'pmd';
  if (head.startsWith('Kaydara FBX Binary')) return 'fbx';
  if (/^(﻿)?\s*; FBX/.test(head)) return 'fbx'; // ASCII FBX starts with a "; FBX 7.x" comment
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

function zipModels(entries) {
  return entries.filter(([name, data]) => nameVariants(name).some(n => MODEL.test(n)) && sniffModel(data))
    .sort((a, b) => b[1].length - a[1].length);
}

export const isArchive = kind => kind === 'zip' || kind === '7z' || kind === 'rar';

/**
 * 7-Zip in WebAssembly for .7z and .rar: extracts into its in-memory file
 * system and returns [[path, bytes]]. modelsOnly extracts just the model
 * files (for listing what's inside).
 */
async function extractWith7zip(bytes, { modelsOnly = false } = {}) {
  const [{ default: SevenZip }, { default: wasmUrl }] = await Promise.all([import('7z-wasm'), import('7z-wasm/7zz.wasm?url')]);
  const messages = [];
  const sevenZip = await SevenZip({ locateFile: () => wasmUrl, print: t => messages.push(t), printErr: t => messages.push(t) });
  const { FS } = sevenZip;
  FS.writeFile('/archive', bytes);
  // A made-up password: encrypted archives then fail instead of waiting for input.
  const args = ['x', '/archive', '-o/out', '-y', '-pmr-house-no-password', '-bso0', '-bsp0'];
  if (modelsOnly) args.push('-r', '*.pmx', '*.pmd', '*.fbx', '*.glb', '*.vrm', '*.xps', '*.PMX', '*.PMD', '*.FBX', '*.GLB', '*.VRM', '*.XPS');
  try {
    sevenZip.callMain(args);
  } catch (error) {
    if (!(error?.name === 'ExitStatus' && error.status === 0)) messages.push(String(error?.message ?? error));
  }
  const out = [];
  const walk = dir => {
    if (!FS.analyzePath(dir).exists) return;
    for (const name of FS.readdir(dir)) {
      if (name === '.' || name === '..') continue;
      const path = `${dir}/${name}`;
      if (FS.isDir(FS.stat(path).mode)) walk(path);
      else out.push([path.slice('/out/'.length), FS.readFile(path)]);
    }
  };
  walk('/out');
  if (!out.length) {
    const text = messages.join(' ');
    if (/password|encrypted/i.test(text)) throw new Error('the archive is password-protected; extract it on a computer and zip the files without a password');
    throw new Error(`could not open the archive${text ? ` (${text.slice(0, 200)})` : ''}`);
  }
  return out;
}

/** [[path, bytes]] for every file in a .zip, .7z or .rar. */
async function archiveEntries(bytes, kind, options = {}) {
  if (kind === 'zip') {
    const filter = options.modelsOnly ? file => MODEL.test(file.name) : undefined;
    return Object.entries(unzipSync(bytes, filter ? { filter } : undefined));
  }
  return extractWith7zip(bytes, options);
}

/**
 * The models inside an archive (some hold several characters or outfits):
 * [{ entry, path, name, kind, size }], biggest first. entry is what
 * loadModelFile takes to pick one.
 */
export async function listArchiveModels(bytes) {
  const archive = sniffModel(bytes);
  if (!isArchive(archive)) return [];
  const entries = await archiveEntries(bytes, archive, { modelsOnly: true });
  return zipModels(entries).map(([entry, data]) => {
    const path = readableName(nameVariants(entry));
    const kind = sniffModel(data);
    const fileName = path.split('/').pop().replace(MODEL, '');
    return { entry, path, kind, name: (kind === 'pmx' || kind === 'pmd' ? mmdModelName(data) : '') || fileName, size: data.length };
  });
}

/**
 * Pick the model out of an archive (entry, or the biggest) and index the
 * other files by their path relative to it, and by bare file name as a fallback.
 */
async function openArchive(bytes, kind, entry) {
  const entries = (await archiveEntries(bytes, kind)).filter(([, data]) => data.length);
  const models = zipModels(entries);
  if (!models.length) throw new Error('no model (.glb, .vrm, .fbx, .xps, .pmx, .pmd) inside the archive (a .blend has to be exported from Blender first)');
  const chosen = entry ? models.find(([name]) => name === entry) : models[0];
  if (!chosen) throw new Error(`"${entry}" is not in the archive any more`);
  const [modelName, modelBytes] = chosen;
  const files = new Map();
  const byName = new Map();
  const urls = [];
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
  return { modelBytes, modelPath: readableName(nameVariants(modelName)), files, byName, urls };
}

/** The character's own name inside a .vrm (VRM 1.0 meta.name, 0.x meta.title), else ''. */
function gltfModelName(json) {
  const meta = json?.extensions?.VRMC_vrm?.meta ?? json?.extensions?.VRM?.meta;
  return String(meta?.name ?? meta?.title ?? '').trim();
}

/**
 * A loading manager that serves the zip's files for BASE-relative URLs.
 * Missing textures (or a bare model without its textures) render untextured
 * instead of failing. done resolves once every texture has loaded.
 */
function zipManager({ files = new Map(), byName = new Map() } = {}, extra = {}) {
  const manager = new THREE.LoadingManager();
  manager.setURLModifier(url => {
    if (!url.startsWith(BASE)) return url;
    const path = normalise(decodeURIComponent(url.slice(BASE.length)));
    if (extra[path]) return extra[path];
    return files.get(path) ?? byName.get(path.split('/').pop()) ?? BLANK;
  });
  manager.addHandler(/\.tga$/i, new TGALoader(manager));
  const done = new Promise(resolve => { manager.onLoad = resolve; });
  return { manager, done };
}

/**
 * Load any accepted model file. Resolves to { model, kind, gltf, name } where
 * name is the character's own name from the file (VRM meta, MMD header) or,
 * inside an archive, the model's file name ('' when neither), and model is an Object3D in roughly metres (MMD is scaled from its 8 cm units; other
 * odd sizes are handled by the caller) and gltf is set for .glb/.vrm.
 */
export async function loadModelFile(bytes, { entry, url } = {}) {
  let kind = sniffModel(bytes);
  if (!kind) throw new Error('not a model file the app can read (.glb, .vrm, .fbx, .xps, .pmx, .pmd, or a .zip / .7z / .rar with one)');
  let zip = null;
  let modelBytes = bytes;
  if (isArchive(kind)) {
    zip = await openArchive(bytes, kind, entry);
    modelBytes = zip.modelBytes;
    kind = sniffModel(modelBytes);
  }
  const buffer = modelBytes.buffer.slice(modelBytes.byteOffset, modelBytes.byteOffset + modelBytes.byteLength);
  try {
    const fileName = zip?.modelPath?.split('/').pop().replace(MODEL, '') ?? '';
    if (kind === 'glb') {
      const gltf = await gltfLoader.parseAsync(buffer, url ? THREE.LoaderUtils.extractUrlBase(url) : '');
      return { kind, gltf, model: gltf.scene, name: gltfModelName(gltf.parser.json) || fileName };
    }
    if (kind === 'fbx') {
      const { manager, done } = zipManager(zip ?? {});
      manager.itemStart('fbx'); // keeps onLoad from firing before parse has queued its textures
      let model;
      try {
        model = new FBXLoader(manager).parse(buffer, BASE);
      } catch (error) {
        throw new Error(`could not read the FBX (${error.message}). FBX 7.x is supported; re-export older files from Blender.`);
      } finally {
        manager.itemEnd('fbx');
      }
      await done;
      return { kind, model, name: fileName };
    }
    if (kind === 'xps') {
      const { manager, done } = zipManager(zip ?? {});
      manager.itemStart('xps');
      let model;
      try {
        model = buildXpsModel(THREE, parseXps(modelBytes), new THREE.TextureLoader(manager), file => BASE + file);
      } catch (error) {
        throw new Error(`could not read the XPS model (${error.message})`);
      } finally {
        manager.itemEnd('xps');
      }
      await done;
      return { kind, model, name: fileName };
    }
    // MMD
    const modelUrl = URL.createObjectURL(new Blob([modelBytes]));
    zip?.urls.push(modelUrl);
    const { manager, done } = zipManager(zip ?? {}, { 'model.pmx': modelUrl });
    const mesh = await new Promise((resolve, reject) => new MMDLoader(manager).load(`${BASE}model.pmx`, resolve, undefined, reject));
    await done;
    if (!zip) URL.revokeObjectURL(modelUrl);
    mesh.name ||= 'mmd-model';
    const model = new THREE.Group();
    model.name = 'mmd';
    model.add(mesh);
    model.scale.setScalar(MMD_UNIT);
    return { kind, model, name: mmdModelName(modelBytes) || fileName };
  } finally {
    zip?.urls.forEach(u => URL.revokeObjectURL(u));
  }
}
