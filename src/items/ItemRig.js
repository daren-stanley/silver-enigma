import * as THREE from 'three';
import { PERSON_HEIGHT } from './ItemLibrary.js';

/**
 * Where an item can go on a companion (a "spot"), and the item objects
 * themselves. Spots are the body joints (hands hold things in the palm and
 * close their fingers round them; the others carry things: a hat, a bag on
 * the hip, a watch on the wrist…), and on rigged models every other named
 * bone ("x:<bone>": hair, tail, ears, the pink helpers), reached by letting
 * go of an item next to it.
 *
 * Each held item is { id, at: [x, y, z], turn: [x, y, z] }: at is how far it
 * was nudged from the spot's own place (metres for a 1.65 m person, scaled to
 * the companion's height) and turn how far it was turned (degrees, YXZ, in
 * the spot's frame). Body spots' frames are the figure's at rest (+Y up,
 * +Z forward, -Y down a limb) turned with the bone, so a saved pose fits
 * every character; an x: spot uses its bone's own frame.
 */
const n = (x, y, z) => new THREE.Vector3(x, y, z);
const handTurn = side => {
  // Item +Y along the thumb (+Z of the hand frame), +Z out of the palm (palms face in).
  const out = n(side, 0, 0).negate();
  const up = n(0, 0, 1);
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(up, out), up, out));
};

export const SPOTS = {
  lHand: { joint: 'lHand', label: 'Left hand', short: 'L hand', hand: 'l', pos: n(-0.025, -0.075, 0), quat: handTurn(1) },
  rHand: { joint: 'rHand', label: 'Right hand', short: 'R hand', hand: 'r', pos: n(0.025, -0.075, 0), quat: handTurn(-1) },
  head: { joint: 'head', label: 'Head', pos: n(0, 0.2, 0) },
  neck: { joint: 'neck', label: 'Neck', pos: n(0, 0.04, 0.06) },
  chest: { joint: 'spine', label: 'Chest', pos: n(0, 0.3, 0.12) },
  back: { joint: 'spine', label: 'Back', pos: n(0, 0.3, -0.14) },
  hips: { joint: 'hips', label: 'Hip', pos: n(0.17, 0, 0) },
  lUpperArm: { joint: 'lUpperArm', label: 'Left upper arm', short: 'L upper arm', pos: n(0, -0.13, 0) },
  rUpperArm: { joint: 'rUpperArm', label: 'Right upper arm', short: 'R upper arm', pos: n(0, -0.13, 0) },
  lForearm: { joint: 'lForearm', label: 'Left wrist', short: 'L wrist', pos: n(0, -0.22, 0) },
  rForearm: { joint: 'rForearm', label: 'Right wrist', short: 'R wrist', pos: n(0, -0.22, 0) },
  lThigh: { joint: 'lThigh', label: 'Left thigh', short: 'L thigh', pos: n(0, -0.2, 0) },
  rThigh: { joint: 'rThigh', label: 'Right thigh', short: 'R thigh', pos: n(0, -0.2, 0) },
  lShin: { joint: 'lShin', label: 'Left ankle', short: 'L ankle', pos: n(0, -0.36, 0) },
  rShin: { joint: 'rShin', label: 'Right ankle', short: 'R ankle', pos: n(0, -0.36, 0) },
  lFoot: { joint: 'lFoot', label: 'Left foot', short: 'L foot', pos: n(0, -0.03, 0.08) },
  rFoot: { joint: 'rFoot', label: 'Right foot', short: 'R foot', pos: n(0, -0.03, 0.08) }
};
/** The spots in the Items tab (the rest: let go of an item next to them). */
export const MENU_SPOTS = ['lHand', 'rHand', 'head', 'neck', 'chest', 'back', 'hips', 'lForearm', 'rForearm', 'lFoot', 'rFoot'];
const ZERO = n(0, 0, 0);
export const TRACK = 'track'; // the item track's "spot" (not a bone: it rides on the companion root)
const NO_TURN = new THREE.Quaternion();
const DEG = Math.PI / 180;

export function spotLabel(spot) {
  if (spot?.startsWith('x:')) return `"${spot.slice(2)}" bone`;
  return SPOTS[spot]?.label ?? spot;
}

export class ItemRig {
  /** Set once by the app: the shared ItemLibrary. */
  static library = null;

  constructor(companion) {
    this.companion = companion;
    this.shown = new Map(); // spot -> { id, group, object, scale }
    this._m = new THREE.Matrix4();
    this._m2 = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._v = new THREE.Vector3();
    this._pos = new THREE.Vector3();
    this._at = new THREE.Vector3();
    this._s = new THREE.Vector3();
    this._k = new THREE.Vector3();
    this._e = new THREE.Euler(0, 0, 0, 'YXZ');
  }

  get k() { return this.companion.height / PERSON_HEIGHT; }

  /** The node an item at this spot rides on (null: this companion has no such bone). */
  anchor(spot) {
    if (spot?.startsWith('x:')) return this.companion.boneNode?.(spot.slice(2)) ?? null;
    const def = SPOTS[spot];
    return def ? this.companion.itemAnchor(def.joint) : null;
  }

  has(spot) { return !!this.anchor(spot); }

  _base(spot) {
    const def = SPOTS[spot];
    return { pos: def?.pos ?? ZERO, quat: def?.quat ?? NO_TURN };
  }

  /** The anchor's world matrix without its scale (metres, so items keep their real size). */
  _frame(anchor, target) {
    anchor.updateWorldMatrix(true, false);
    const s = this._v.setFromMatrixScale(anchor.matrixWorld);
    return target.copy(anchor.matrixWorld).multiply(this._m2.makeScale(1 / s.x, 1 / s.y, 1 / s.z));
  }

  /** The item's place in the spot's frame (metric), as a matrix. */
  _local(spot, entry, target) {
    const k = this.k;
    const base = this._base(spot);
    const pos = this._pos.copy(base.pos);
    if (entry?.at) pos.add(this._at.fromArray(entry.at));
    pos.multiplyScalar(k);
    const q = this._q.copy(base.quat);
    if (entry?.turn) q.multiply(new THREE.Quaternion().setFromEuler(this._e.set(entry.turn[0] * DEG, entry.turn[1] * DEG, entry.turn[2] * DEG, 'YXZ')));
    return target.compose(pos, q, this._k.setScalar(k));
  }

  /** World point where an item at this spot sits by default (drop targets). */
  spotWorld(spot, target = new THREE.Vector3()) {
    const anchor = this.anchor(spot);
    if (!anchor) return null;
    this._frame(anchor, this._m);
    return target.copy(this._base(spot).pos).multiplyScalar(spot.startsWith('x:') ? 0 : this.k).applyMatrix4(this._m);
  }

  /** Per frame: show what `items` says, where it says. */
  sync(items) {
    for (const [spot, shown] of this.shown) {
      if (spot === TRACK) continue; // the item track: syncTrack
      if (items[spot]?.id !== shown.id || !this.anchor(spot)) this._remove(spot);
    }
    for (const [spot, entry] of Object.entries(items)) {
      if (!entry?.id) continue;
      const anchor = this.anchor(spot);
      if (!anchor) continue; // e.g. another model's bone
      let shown = this.shown.get(spot);
      if (!shown) shown = this._add(spot, entry.id, anchor);
      if (!shown.group.parent) continue;
      // group.matrix = (undo the anchor's scale) × place in the spot frame.
      if (!shown.scale) {
        anchor.updateWorldMatrix(true, false);
        shown.scale = new THREE.Vector3().setFromMatrixScale(anchor.matrixWorld);
      }
      const s = shown.scale;
      this._local(spot, entry, shown.group.matrix);
      shown.group.matrix.premultiply(this._m2.makeScale(1 / s.x, 1 / s.y, 1 / s.z));
      shown.group.matrixWorldNeedsUpdate = true;
    }
  }

  /**
   * The item track's item (Animate → Item track): on the companion's root,
   * where place says ({ p: figure units, q }, root space); none if id is null.
   */
  syncTrack(id, place, scale) {
    let shown = this.shown.get(TRACK);
    if (shown && shown.id !== id) { this._remove(TRACK); shown = null; }
    if (!id || !place) return;
    shown ??= this._add(TRACK, id, this.companion.root);
    shown.group.matrix.compose(this._pos.copy(place.p).multiplyScalar(scale), place.q, this._k.setScalar(this.k));
    shown.group.matrixWorldNeedsUpdate = true;
  }

  _add(spot, id, anchor) {
    const group = new THREE.Group();
    group.name = `item-spot:${spot}`;
    group.matrixAutoUpdate = false;
    group.userData.spot = spot;
    anchor.add(group);
    const shown = { id, group, object: null };
    this.shown.set(spot, shown);
    const library = ItemRig.library;
    library?.instance(id).then(object => {
      if (this.shown.get(spot) !== shown) return;
      if (!object) { shown.missing = true; return; }
      shown.object = object;
      group.add(object);
    });
    return shown;
  }

  _remove(spot) {
    const shown = this.shown.get(spot);
    if (!shown) return;
    shown.group.removeFromParent();
    this.shown.delete(spot);
  }

  /** The item object at a spot that's loaded and visible (null if none). */
  objectAt(spot) { return this.shown.get(spot)?.object ? this.shown.get(spot).group : null; }

  /** An item's grab point (its middle), world space; null if not shown. */
  handleWorld(spot, target = new THREE.Vector3()) {
    const object = this.shown.get(spot)?.object;
    if (!object) return null;
    object.updateWorldMatrix(true, false);
    return object.getWorldPosition(target);
  }

  /** Spots with a visible item. */
  get spots() { return [...this.shown.keys()].filter(spot => this.shown.get(spot).object); }

  /**
   * The held item whose grab point (the dot in its middle) is within reach of
   * a world point: { spot, distance }, nearest. Only the middle counts, so an
   * item next to a joint doesn't get in the way of grabbing the joint.
   */
  itemNear(point, reach) {
    let best = null;
    const p = new THREE.Vector3();
    for (const spot of this.spots) {
      if (spot === TRACK && !this.companion._trackEdit) continue; // a saved animation's item: only while making one
      const distance = this.handleWorld(spot, p).distanceTo(point);
      if (distance <= reach && (!best || distance < best.distance)) best = { spot, distance };
    }
    return best;
  }

  /** at / turn that put an item at `spot` where the world matrix `world` says. */
  entryFromWorld(spot, world) {
    const anchor = this.anchor(spot);
    if (!anchor) return null;
    this._frame(anchor, this._m);
    const local = this._m.invert().multiply(world);
    const pos = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    local.decompose(pos, q, s);
    const k = this.k;
    const base = this._base(spot);
    const at = pos.divideScalar(k).sub(base.pos).toArray().map(v => Math.round(v * 1000) / 1000 || 0);
    q.premultiply(base.quat.clone().invert());
    this._e.setFromQuaternion(q, 'YXZ');
    const turn = [this._e.x, this._e.y, this._e.z].map(v => Math.round(v / DEG * 10) / 10 || 0);
    const entry = {};
    if (at.some(v => v)) entry.at = at;
    if (turn.some(v => v)) entry.turn = turn;
    return entry;
  }

  /** The item group's world matrix now. */
  worldMatrix(spot, target = new THREE.Matrix4()) {
    const group = this.shown.get(spot)?.group;
    if (!group) return null;
    group.updateWorldMatrix(true, false);
    return target.copy(group.matrixWorld);
  }

  /**
   * The spot nearest a world point, within maxDistance: body spots (where an
   * item would sit) and, on rigged models, every other bone.
   */
  nearestSpot(point, maxDistance) {
    return this.spotsNear(point, maxDistance)[0] ?? null;
  }

  /** Every spot / bone within maxDistance of a world point, nearest first: [{ spot, distance }]. */
  spotsNear(point, maxDistance) {
    const out = [];
    const p = new THREE.Vector3();
    const consider = (spot, at) => {
      const distance = at.distanceTo(point);
      if (distance <= maxDistance) out.push({ spot, distance });
    };
    for (const spot of Object.keys(SPOTS)) if (this.spotWorld(spot, p)) consider(spot, p);
    for (const name of this.companion.itemBoneNames?.() ?? []) {
      const bone = this.companion.boneNode(name);
      if (bone) consider(`x:${name}`, bone.getWorldPosition(p));
    }
    return out.sort((x, y) => x.distance - y.distance);
  }

  dispose() {
    for (const spot of [...this.shown.keys()]) this._remove(spot);
  }
}
