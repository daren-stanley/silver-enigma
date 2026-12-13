import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { ItemStore } from '../persistence/LocalModelStore.js';
import { loadModelFile, sniffModel } from '../companions/types/modelFiles.js';

/**
 * Items companions hold in a hand: a shared shelf every companion uses.
 * A few are built here in code; the rest are files you add on the 2D page
 * ("My items"), kept in this browser's IndexedDB like My models (never in
 * the repo). They take the same files as characters: .glb, .vrm, .fbx,
 * .pmx/.pmd, .xps, or a .zip / .7z / .rar with one.
 *
 * Item space (metres, sized for a 1.65 m person; scaled to each companion's
 * height): the origin is the grip point, which sits in the palm. +Y runs
 * along the thumb (a closed hand's "up"), +Z points out of the palm, X runs
 * along the fingers (it mirrors between hands, so keep shapes symmetric in X).
 * A built-in's "grip" is the hand shape the fingers take around it.
 */
export const PERSON_HEIGHT = 1.65;

/** Finger shapes for holding things: [curl, spread] per finger, like HAND_SHAPES. */
export const GRIPS = {
  wrap: { label: 'Wrap (cup)', fingers: { Thumb: [0.45, 0.2], Index: [0.55, 0], Middle: [0.6, 0], Ring: [0.62, -0.1], Little: [0.65, -0.2] } },
  hook: { label: 'Hook (handle)', fingers: { Thumb: [0.5, -0.1], Index: [0.85, 0], Middle: [0.9, 0], Ring: [0.9, 0], Little: [0.9, 0] } },
  flat: { label: 'Flat (phone, book)', fingers: { Thumb: [0.15, 0.4], Index: [0.35, 0], Middle: [0.4, 0], Ring: [0.45, -0.1], Little: [0.5, -0.2] } },
  fist: { label: 'Fist (stick)', fingers: { Thumb: [0.75, -0.3], Index: [1, 0], Middle: [1, 0], Ring: [1, 0], Little: [1, 0] } },
  pinch: { label: 'Pinch (small)', fingers: { Thumb: [0.5, -0.1], Index: [0.6, 0], Middle: [0.35, 0], Ring: [0.4, -0.2], Little: [0.45, -0.4] } }
};

const mat = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.05, ...extra });
/** A built-in item's main material: the part a colour swatch repaints (phone case, mug, cup sleeve, book cover, canopy). */
const paint = (color, extra = {}) => { const m = mat(color, extra); m.userData.paint = true; return m; };

/** Item colour swatches (Items tab). Built-ins repaint their main part; your own items are tinted (texture kept). */
/** Item sizes (Items tab − / +), as a multiple of the item's own size. */
export const ITEM_SCALES = [0.1, 0.15, 0.2, 0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
export const ITEM_SWATCHES = ['#ef4444', '#f97316', '#facc15', '#22c55e', '#06b6d4', '#3b82f6', '#a855f7', '#ec4899', '#f8fafc', '#1f2937'];

function phone() {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.15, 0.008), paint('#1f2937', { roughness: 0.3 }));
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.064, 0.138), mat('#0b1020', { emissive: '#2563eb', emissiveIntensity: 0.35, roughness: 0.15 }));
  screen.position.z = 0.0041;
  g.add(body, screen);
  g.position.set(0, 0.012, 0.006);
  return g;
}

function mug() {
  const g = new THREE.Group();
  const white = paint('#f1f5f9');
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.04, 0.095, 24, 1, true), white);
  body.material.side = THREE.DoubleSide;
  const bottom = new THREE.Mesh(new THREE.CircleGeometry(0.04, 24), white);
  bottom.rotation.x = Math.PI / 2;
  bottom.position.y = -0.0475;
  const coffee = new THREE.Mesh(new THREE.CircleGeometry(0.04, 24), mat('#5b3a1e', { roughness: 0.2 }));
  coffee.rotation.x = -Math.PI / 2;
  coffee.position.y = 0.035;
  const cup = new THREE.Group();
  cup.add(body, bottom, coffee);
  cup.position.z = 0.095;
  // The handle: a ring the fingers go through (its hole runs along X).
  const handle = new THREE.Mesh(new THREE.TorusGeometry(0.026, 0.007, 8, 20, Math.PI * 1.3), white);
  handle.rotation.set(0, Math.PI / 2, Math.PI * 0.85);
  handle.position.set(0, 0, 0.045);
  g.add(cup, handle);
  return g;
}

function cup() {
  const g = new THREE.Group();
  const paper = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.034, 0.11, 24), mat('#f5f0e6'));
  const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.0445, 0.0395, 0.045, 24, 1, true), paint('#a16207'));
  const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.047, 0.047, 0.012, 24), mat('#e5e7eb'));
  lid.position.y = 0.06;
  g.add(paper, sleeve, lid);
  g.position.set(0, 0.012, 0.041);
  return g;
}

function book() {
  const cover = paint('#7c2d12');
  const pages = mat('#fefce8');
  // Faces: +X, -X, +Y, -Y, +Z, -Z.
  const b = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.22, 0.03), [pages, pages, pages, pages, cover, cover]);
  const spine = new THREE.Mesh(new THREE.BoxGeometry(0.152, 0.004, 0.032), cover);
  spine.position.y = -0.111;
  const g = new THREE.Group();
  g.add(b, spine);
  g.position.set(0, 0.04, 0.018);
  return g;
}

function umbrella() {
  const g = new THREE.Group();
  const black = mat('#111827');
  const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.12, 12), mat('#78350f'));
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.78, 8), mat('#9ca3af', { metalness: 0.6 }));
  shaft.position.y = 0.43;
  const canopy = new THREE.Mesh(new THREE.ConeGeometry(0.5, 0.2, 8, 1, true), paint('#dc2626', { side: THREE.DoubleSide }));
  canopy.position.y = 0.72;
  const tip = new THREE.Mesh(new THREE.ConeGeometry(0.008, 0.05, 6), black);
  tip.position.y = 0.845;
  const stick = new THREE.Group();
  stick.add(grip, shaft, canopy, tip);
  stick.position.z = 0.03;
  g.add(stick);
  return g;
}

export const BUILT_IN_ITEMS = [
  { id: 'phone', name: 'Phone', grip: 'flat', build: phone },
  { id: 'mug', name: 'Mug', grip: 'hook', build: mug },
  { id: 'cup', name: 'Coffee cup', grip: 'wrap', build: cup },
  { id: 'book', name: 'Book', grip: 'flat', build: book },
  { id: 'umbrella', name: 'Umbrella', grip: 'fist', build: umbrella }
];

/**
 * A model file's object made ready to hold: in metres (files in cm or mm are
 * scaled down), with its middle on the grip point. Each pose can nudge it.
 */
function normalise(model) {
  const holder = new THREE.Group();
  holder.add(model);
  holder.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(holder);
  const size = box.getSize(new THREE.Vector3());
  const longest = Math.max(size.x, size.y, size.z) || 1;
  const scale = longest > 300 ? 0.001 : longest > 3 ? 0.01 : 1;
  model.scale.multiplyScalar(scale);
  const center = box.getCenter(new THREE.Vector3()).multiplyScalar(scale);
  model.position.sub(center);
  holder.userData.size = size.multiplyScalar(scale).toArray();
  return holder;
}

export class ItemLibrary {
  constructor(storage = null) {
    this.items = BUILT_IN_ITEMS.map(item => ({ ...item, builtIn: true }));
    this._templates = new Map(); // id -> Promise<Object3D>
    this.errors = [];
    this.storage = storage;
    this.colors = storage?.get('itemColors') ?? {}; // item id -> '#rrggbb': every copy of that item shows it
    this.scales = storage?.get('itemScales') ?? {}; // item id -> size multiple (0.1–2): every copy of that item
    this._live = new Map(); // item id -> Set of shown copies (recoloured / resized when changed)
  }

  /** Size picked for an item, as a multiple of its own size (1 = as made). */
  scale(id) { return this.scales[id] ?? 1; }

  /** Resize an item (every copy, held or in the room); 1 = its own size. Kept between 0.1 and 2. */
  setScale(id, scale) {
    const value = Math.round(Math.min(2, Math.max(0.1, +scale || 1)) * 100) / 100;
    if (value === 1) delete this.scales[id]; else this.scales[id] = value;
    this.storage?.set('itemScales', this.scales);
    for (const object of this._live.get(id) ?? []) {
      if (!isShown(object)) this._live.get(id).delete(object);
      else this._size(object, id);
    }
    return value;
  }

  /** One step bigger (+1) or smaller (-1) through ITEM_SCALES. */
  stepScale(id, step) {
    const now = this.scale(id);
    const index = ITEM_SCALES.reduce((best, v, i) => Math.abs(v - now) < Math.abs(ITEM_SCALES[best] - now) ? i : best, 0);
    return this.setScale(id, ITEM_SCALES[Math.min(ITEM_SCALES.length - 1, Math.max(0, index + step))]);
  }

  /** Scale a copy about the grip point (its offset from the hand shrinks / grows with it). */
  _size(object, id) {
    const s = this.scale(id);
    object.userData.basePosition ??= object.position.clone();
    object.userData.baseScale ??= object.scale.clone();
    object.position.copy(object.userData.basePosition).multiplyScalar(s);
    object.scale.copy(object.userData.baseScale).multiplyScalar(s);
  }

  /** The colour picked for an item (null = its own). */
  color(id) { return this.colors[id] ?? null; }

  /** Pick an item's colour (null = back to its own). Every copy, held or in the room, changes at once. */
  setColor(id, color) {
    if (color) this.colors[id] = color; else delete this.colors[id];
    this.storage?.set('itemColors', this.colors);
    for (const object of this._live.get(id) ?? []) {
      if (!isShown(object)) this._live.get(id).delete(object);
      else this._paint(object, id);
    }
  }

  /** Built-ins: their main part takes the colour. Your own items: every material is tinted, textures kept. */
  _paint(object, id) {
    const color = this.color(id);
    const builtIn = !!this.get(id)?.builtIn;
    object.traverse(node => {
      if (!node.isMesh) return;
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
        if (!material?.color) continue;
        material.userData.base ??= material.color.getHex();
        if (builtIn && !material.userData.paint) continue;
        material.color.setHex(material.userData.base);
        if (color) builtIn ? material.color.set(color) : material.color.multiply(new THREE.Color(color));
      }
    });
  }

  async load() {
    if (!ItemStore.available) return this.items;
    try {
      const records = await ItemStore.all();
      records.sort((a, b) => (a.added ?? 0) - (b.added ?? 0));
      for (const record of records) this.items.push(this._fromRecord(record));
    } catch (error) {
      console.warn('[items] My items could not be loaded:', error);
    }
    return this.items;
  }

  _fromRecord(record) {
    return { id: record.id, name: record.name, grip: record.grip ?? 'wrap', file: record.file, record };
  }

  get(id) { return this.items.find(item => item.id === id); }
  get uploads() { return this.items.filter(item => !item.builtIn); }
  name(id) { return this.get(id)?.name ?? 'item'; }
  /** The finger shape for holding an item: { Thumb: [curl, spread], ... }. */
  grip(id) { return GRIPS[this.get(id)?.grip]?.fingers ?? GRIPS.wrap.fingers; }

  /**
   * Add a model file as an item. Checks it loads (and finds a name) before
   * keeping it. Resolves to the item.
   */
  async add(file, name) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!sniffModel(bytes.subarray(0, 64))) throw new Error('not a model file the app can read (.glb, .vrm, .fbx, .xps, .pmx, .pmd, or a .zip / .7z / .rar with one)');
    const loaded = await loadModelFile(bytes);
    const record = {
      id: `up-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
      name: (name?.trim() || loaded.name || file.name.replace(/\.[^.]+$/, '') || 'My item').slice(0, 40),
      file: file instanceof Blob ? file : new Blob([bytes]),
      grip: 'wrap',
      added: Date.now()
    };
    if (ItemStore.available) await ItemStore.put(record);
    const item = this._fromRecord(record);
    this.items.push(item);
    this._templates.set(item.id, Promise.resolve(normalise(loaded.model)));
    return item;
  }

  async update(id, changes) {
    const item = this.get(id);
    if (!item || item.builtIn) return;
    Object.assign(item, changes);
    Object.assign(item.record, changes);
    if (ItemStore.available) await ItemStore.put(item.record);
  }

  async remove(id) {
    const item = this.get(id);
    if (!item || item.builtIn) return;
    this.items = this.items.filter(i => i !== item);
    this._templates.delete(id);
    if (this.colors[id]) { delete this.colors[id]; this.storage?.set('itemColors', this.colors); }
    if (this.scales[id]) { delete this.scales[id]; this.storage?.set('itemScales', this.scales); }
    if (ItemStore.available) await ItemStore.remove(id);
  }

  _template(id) {
    const item = this.get(id);
    if (!item) return null;
    if (!this._templates.has(id)) {
      const made = item.build
        ? Promise.resolve(item.build())
        : item.file.arrayBuffer().then(buffer => loadModelFile(new Uint8Array(buffer))).then(loaded => normalise(loaded.model));
      made.catch(error => { console.warn(`[items] "${item.name}" could not be loaded:`, error); this._templates.delete(id); });
      this._templates.set(id, made);
    }
    return this._templates.get(id);
  }

  /** A new copy of an item to put in a hand (null if the item is gone or won't load). */
  async instance(id) {
    const template = await this._template(id)?.catch(() => null);
    if (!template) return null;
    const object = cloneSkinned(template);
    object.name = `item:${id}`;
    object.traverse(node => {
      if (!node.isMesh) return;
      node.frustumCulled = false;
      // Own materials per copy, so a colour change never touches the template.
      node.material = Array.isArray(node.material) ? node.material.map(m => m.clone()) : node.material.clone();
    });
    if (!this._live.has(id)) this._live.set(id, new Set());
    this._live.get(id).add(object);
    this._paint(object, id);
    this._size(object, id);
    return object;
  }
}

/** Still in a scene (a removed item copy can be forgotten). */
function isShown(object) {
  let node = object;
  while (node.parent) node = node.parent;
  return node.isScene === true;
}
