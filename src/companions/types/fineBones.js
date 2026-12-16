import * as THREE from 'three';
import { tokens } from './boneMap.js';

/**
 * Fine bones of rigged models: fingers, mouth (jaw bone or mouth-open
 * morph) and eyes. They are not part of the shared 16-joint driver skeleton,
 * so they are posed directly on the model, as values that mean the same on
 * every rig:
 *
 *   lThumb … rLittle   [curl, spread]  curl 0 = as modelled (straight), 1 = fully bent;
 *                                       spread −1…1, + = towards the thumb side
 *   mouth              [open]          0 closed … 1 open
 *   eyes               [yaw, pitch]    degrees, + = to its left / up
 *
 * Saved poses and keyframes keep them under "fine" ({ lIndex: [0.8, 0], … }).
 * Each finger is grabbed by its tip and swings round its knuckle.
 */

export const FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Little'];
export const FINGER_KEYS = ['l', 'r'].flatMap(s => FINGERS.map(f => `${s}${f}`));

export const FINE_LABELS = Object.fromEntries([
  ...['l', 'r'].flatMap(s => FINGERS.map(f => [`${s}${f}`, `${s === 'l' ? 'left' : 'right'} ${f === 'Thumb' ? 'thumb' : `${f.toLowerCase()} finger`}`])),
  ['mouth', 'chin (mouth)'], ['eyes', 'eye direction']
]);

/** Hand shapes (Hands tab): [curl, spread] per finger. */
export const HAND_SHAPES = {
  straight: { label: 'Straight', fingers: { Thumb: [0, 0], Index: [0, 0], Middle: [0, 0], Ring: [0, 0], Little: [0, 0] } },
  open: { label: 'Open', fingers: { Thumb: [0, 0.6], Index: [0, 0.4], Middle: [0, 0], Ring: [0, -0.4], Little: [0, -0.7] } },
  relaxed: { label: 'Relaxed', fingers: { Thumb: [0.2, 0], Index: [0.25, 0], Middle: [0.3, 0], Ring: [0.35, -0.1], Little: [0.4, -0.2] } },
  fist: { label: 'Fist', fingers: { Thumb: [0.75, -0.3], Index: [1, 0], Middle: [1, 0], Ring: [1, 0], Little: [1, 0] } },
  point: { label: 'Point', fingers: { Thumb: [0.6, -0.2], Index: [0, 0], Middle: [1, 0], Ring: [1, 0], Little: [1, 0] } },
  peace: { label: 'Peace', fingers: { Thumb: [0.7, -0.3], Index: [0, 0.4], Middle: [0, -0.4], Ring: [1, 0], Little: [1, 0] } },
  thumbsup: { label: 'Thumbs up', fingers: { Thumb: [0, 0.4], Index: [1, 0], Middle: [1, 0], Ring: [1, 0], Little: [1, 0] } },
  ok: { label: 'OK', fingers: { Thumb: [0.5, 0], Index: [0.7, 0], Middle: [0.1, 0], Ring: [0.15, -0.3], Little: [0.2, -0.6] } }
};

const KIND_WORDS = [
  ['Thumb', ['thumb']], ['Index', ['index', 'pointer', 'fore']], ['Middle', ['middle', 'mid']],
  ['Ring', ['ring']], ['Little', ['little', 'pinky', 'small', 'pinkie']]
];
const SKIP = ['twist', 'roll', 'weapon', 'prop', 'item', 'dummy', 'ik', 'adj', 'sleeve', 'cloth'];
const isEndName = t => t.some(w => ['end', 'tip', 'nub', 'top'].includes(w)) || false;
const sideOf = t => (t.includes('left') || t.includes('l') ? 'l' : t.includes('right') || t.includes('r') ? 'r' : null);

/**
 * Find finger chains under each hand, the jaw and the eyes (bone names, so the
 * per-companion clone can look them up). map: the main joints from mapBones.
 */
export function findFineBones(map) {
  const out = { l: null, r: null, jaw: null, eyes: [] };
  for (const s of ['l', 'r']) out[s] = fingerChains(map[`${s}Hand`]);
  const below = [];
  map.head?.traverse(node => { if (node !== map.head && node.isBone) below.push(node); });
  const jaw = below.find(b => { const t = tokens(b.name); return t.includes('jaw') && !isEndName(t); });
  if (jaw) out.jaw = jaw.name;
  for (const s of ['l', 'r']) {
    const eye = below.find(b => {
      const t = tokens(b.name);
      return t.includes('eye') && sideOf(t) === s && !t.some(w => ['brow', 'lid', 'lash', 'highlight', 'hi', 'both'].includes(w)) && !isEndName(t);
    });
    if (eye) out.eyes.push(eye.name);
  }
  return out;
}

function fingerChains(hand) {
  if (!hand) return null;
  const boneKids = node => node.children.filter(c => c.isBone);
  const usable = node => !tokens(node.name).some(w => SKIP.includes(w));
  // A finger: follow the first child bone down. "Palm" bones with several
  // children (some rigs have them) are stepped through.
  let starts = boneKids(hand).filter(usable);
  starts = starts.flatMap(node => (boneKids(node).length >= 3 && !kindOf(node) ? boneKids(node).filter(usable) : [node]));
  const chains = [];
  for (const start of starts) {
    const nodes = [];
    for (let n = start; n && nodes.length < 5; n = boneKids(n)[0]) nodes.push(n);
    let tip = null;
    if (nodes.length > 1 && isEndName(tokens(nodes.at(-1).name))) tip = nodes.pop();
    if (nodes.length < 2) continue;
    chains.push({ nodes, tip, kind: nodes.map(kindOf).find(Boolean) ?? null });
  }
  if (chains.length < 2) return null;
  const named = chains.filter(c => c.kind);
  let assigned;
  if (named.length >= 3) assigned = named;
  else if (chains.length >= 4 && chains.length <= 5) assigned = byPosition(hand, chains);
  else return null;
  const result = {};
  for (const chain of assigned) {
    if (result[chain.kind]) continue;
    // Up to three segments; a fourth (metacarpal) at the root is left alone.
    const segments = chain.nodes.length > 3 ? chain.nodes.slice(-3) : chain.nodes;
    result[chain.kind] = { segments: segments.map(n => n.name), tip: chain.tip?.name ?? null };
  }
  return Object.keys(result).filter(k => k !== 'Thumb').length >= 2 ? result : null;
}

function kindOf(node) {
  const t = tokens(node.name);
  return KIND_WORDS.find(([, words]) => words.some(w => t.includes(w)))?.[0] ?? null;
}

/** Unnamed fingers (finger1a, finger2a…): the thumb sits apart, the rest in a row from it. */
function byPosition(hand, chains) {
  const base = c => c.nodes[0].getWorldPosition(new THREE.Vector3());
  const bases = chains.map(base);
  const apart = bases.map((b, i) => bases.reduce((sum, o, j) => sum + (i === j ? 0 : b.distanceTo(o)), 0));
  const thumb = apart.indexOf(Math.max(...apart));
  const rest = chains.map((c, i) => i).filter(i => i !== thumb).sort((a, b) => bases[a].distanceTo(bases[thumb]) - bases[b].distanceTo(bases[thumb]));
  chains[thumb].kind = 'Thumb';
  rest.forEach((i, n) => { chains[i].kind = ['Index', 'Middle', 'Ring', 'Little'][n]; });
  return chains;
}

const DEG = Math.PI / 180;
const BEND = { finger: [75, 100, 70], thumb: [25, 45, 60] };
const SPREAD = { finger: 20, thumb: 35 };
const EYE_LIMIT = [30, 20];
const JAW_OPEN = 18;
const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);

/**
 * Poses one companion's fine bones. Made in GlbHumanoid's constructor, while
 * the model is still at rest and unturned (the figure faces +Z).
 */
export class FineRig {
  constructor(companion, spec, mouthMorphs) {
    this.companion = companion;
    const model = companion.model;
    companion.root.updateMatrixWorld(true);
    const find = name => (name ? model.getObjectByName(name) : null);
    this.k = companion.height / 1.75;
    this.fingers = {};
    for (const s of ['l', 'r']) if (spec?.[s]) this._calibrateHand(s, companion.bones[`${s}Hand`], spec[s], find);

    // Head frame: how the head has turned since rest, so offsets and axes read in figure space (+Y up, +Z forward).
    this.head = companion.bones.head;
    this.headRestInv = this.head.getWorldQuaternion(new THREE.Quaternion()).invert();
    const headPos = this.head.getWorldPosition(new THREE.Vector3());
    const h = companion._headLength ?? 0.2 * this.k;
    this.mouthMorphs = mouthMorphs ?? [];
    this.jaw = this.mouthMorphs.length ? null : find(spec?.jaw);
    // The chin: below and in front of the head bone (rides on the jaw bone if there is one).
    this.chinOffset = new THREE.Vector3(0, -0.3 * h, 0.5 * h);
    if (this.jaw) {
      this.jawRest = this.jaw.quaternion.clone();
      this.chinLocal = this.jaw.worldToLocal(headPos.clone().add(this.chinOffset));
    }
    this.hasMouth = !!(this.jaw || this.mouthMorphs.length);
    this.eyes = (spec?.eyes ?? []).map(find).filter(Boolean).map(bone => ({ bone, rest: bone.quaternion.clone() }));

    this.points = [...Object.keys(this.fingers), ...(this.hasMouth ? ['mouth'] : []), ...(this.eyes.length ? ['eyes'] : [])];
    this._q = new THREE.Quaternion();
    this._q2 = new THREE.Quaternion();
    this._v = new THREE.Vector3();
  }

  has(key) { return this.points.includes(key); }

  _calibrateHand(s, hand, spec, find) {
    const world = node => node.getWorldPosition(new THREE.Vector3());
    const handQ = hand.getWorldQuaternion(new THREE.Quaternion());
    const handInv = handQ.clone().invert();
    const handPos = world(hand);
    const fingers = {};
    for (const kind of FINGERS) {
      const f = spec[kind];
      if (!f) continue;
      const bones = f.segments.map(find);
      if (bones.some(b => !b)) continue;
      const tipBone = find(f.tip);
      const joints = bones.map(b => world(b));
      const last = bones.at(-1);
      const tip = tipBone ? world(tipBone) : joints.at(-1).clone().add(joints.at(-1).clone().sub(joints.at(-2)).multiplyScalar(0.8));
      fingers[kind] = { bones, tipLocal: last.worldToLocal(tip.clone()), joints: [...joints, tip], thumb: kind === 'Thumb' };
    }
    const row = ['Index', 'Middle', 'Ring', 'Little'].filter(k => fingers[k]);
    if (row.length < 2) return;
    // Palm axes: forward (along the fingers), thumb side, palm normal.
    const forward = new THREE.Vector3();
    for (const k of row) forward.add(fingers[k].joints.at(-1).clone().sub(fingers[k].joints[0]).normalize());
    forward.normalize();
    const thumbSide = fingers[row[0]].joints[0].clone().sub(fingers[row.at(-1)].joints[0]).normalize();
    let normal = new THREE.Vector3().crossVectors(forward, thumbSide).normalize();
    // Palms face down (T-pose) or in towards the body (A/I-pose) at rest.
    const inward = -Math.sign(handPos.x - this.companion.root.position.x) || 1;
    if (-normal.y + 0.5 * inward * normal.x < 0) normal.negate();
    // In the hand's own frame, for keyframe ghosts (which way the fingers point / the palm faces).
    (this.palms ??= {})[s] = { forward: forward.clone().applyQuaternion(handInv), normal: normal.clone().applyQuaternion(handInv) };

    for (const [kind, f] of Object.entries(fingers)) {
      const d = f.joints.at(-1).clone().sub(f.joints[0]).normalize();
      const towards = f.thumb ? normal.clone().addScaledVector(thumbSide, -0.6) : normal.clone();
      const c = towards.addScaledVector(d, -towards.dot(d)).normalize();
      const curlAxis = new THREE.Vector3().crossVectors(d, c).normalize();
      const spreadAxis = normal.clone();
      if (new THREE.Vector3().crossVectors(spreadAxis, d).dot(thumbSide) < 0) spreadAxis.negate();
      const spreadDir = new THREE.Vector3().crossVectors(spreadAxis, d).normalize();
      const lengths = f.joints.slice(1).map((p, i) => p.distanceTo(f.joints[i]));
      const bend = (f.thumb ? BEND.thumb : BEND.finger).slice(-f.bones.length).map(v => v * DEG);
      this.fingers[`${s}${kind}`] = {
        hand, bones: f.bones, rest: f.bones.map(b => b.quaternion.clone()), tipLocal: f.tipLocal, lengths, bend,
        spreadMax: (f.thumb ? SPREAD.thumb : SPREAD.finger) * DEG,
        // Directions in the hand bone's own frame, so they turn with the hand.
        curlAxis: curlAxis.applyQuaternion(handInv), spreadAxis: spreadAxis.applyQuaternion(handInv),
        dir: d.applyQuaternion(handInv), bendDir: c.applyQuaternion(handInv), spreadDir: spreadDir.applyQuaternion(handInv)
      };
    }
  }

  /** Rotate `bone` (rest local `rest`) by R, given in the frame refQ (world). */
  _turn(bone, rest, refQ, R) {
    const parentQ = bone.parent.getWorldQuaternion(this._q);
    const m = parentQ.invert().multiply(refQ); // ref frame -> parent frame
    const delta = this._q2.copy(m).multiply(R).multiply(m.invert());
    bone.quaternion.copy(delta).multiply(rest);
  }

  _headFrame(target = new THREE.Quaternion()) {
    return this.head.getWorldQuaternion(target).multiply(this.headRestInv);
  }

  /** Pose every fine bone from values ({ key: [...] }); missing keys go to rest. */
  apply(values) {
    const handQ = {};
    const R = new THREE.Quaternion(), spreadQ = new THREE.Quaternion(), axis = new THREE.Vector3();
    for (const [key, f] of Object.entries(this.fingers)) {
      const [curl = 0, spread = 0] = values[key] ?? [];
      f.bones.forEach((bone, i) => bone.quaternion.copy(f.rest[i]));
      const q = handQ[key[0]] ??= f.hand.getWorldQuaternion(new THREE.Quaternion());
      spreadQ.setFromAxisAngle(f.spreadAxis, spread * f.spreadMax);
      axis.copy(f.curlAxis).applyQuaternion(spreadQ);
      f.bones.forEach((bone, i) => {
        R.setFromAxisAngle(axis, curl * f.bend[i]);
        if (i === 0) R.premultiply(spreadQ);
        this._turn(bone, f.rest[i], q, R);
      });
    }
    const open = THREE.MathUtils.clamp(values.mouth?.[0] ?? 0, 0, 1);
    for (const { mesh, index, weight } of this.mouthMorphs) mesh.morphTargetInfluences[index] = open * weight;
    const head = this._headFrame(new THREE.Quaternion());
    if (this.jaw) {
      this.jaw.quaternion.copy(this.jawRest);
      this._turn(this.jaw, this.jawRest, head, R.setFromAxisAngle(X, open * JAW_OPEN * DEG));
    }
    const [yaw = 0, pitch = 0] = values.eyes ?? [];
    for (const eye of this.eyes) {
      eye.bone.quaternion.copy(eye.rest);
      R.setFromAxisAngle(Y, yaw * DEG).multiply(spreadQ.setFromAxisAngle(X, -pitch * DEG));
      this._turn(eye.bone, eye.rest, head, R);
    }
  }

  /** Where a fine grab point is (world). values: current values (for the eye dot). */
  pointWorld(key, values, target = new THREE.Vector3()) {
    const f = this.fingers[key];
    if (f) return f.bones.at(-1).localToWorld(target.copy(f.tipLocal));
    const head = this._headFrame(this._q2);
    if (key === 'mouth') {
      if (this.jaw) return this.jaw.localToWorld(target.copy(this.chinLocal));
      const open = THREE.MathUtils.clamp(values?.mouth?.[0] ?? 0, 0, 1) * JAW_OPEN * DEG;
      return this.head.getWorldPosition(target).add(this._v.copy(this.chinOffset).applyAxisAngle(X, open).applyQuaternion(head));
    }
    if (key === 'eyes') {
      const [yaw = 0, pitch = 0] = values?.eyes ?? [];
      const look = this._v.set(Math.sin(yaw * DEG) * Math.cos(pitch * DEG), Math.sin(pitch * DEG), Math.cos(yaw * DEG) * Math.cos(pitch * DEG));
      return this._eyeCenter(target).addScaledVector(look.applyQuaternion(head), 0.07 * this.k);
    }
    return null;
  }

  _eyeCenter(target) {
    target.set(0, 0, 0);
    const p = new THREE.Vector3();
    for (const eye of this.eyes) target.add(eye.bone.getWorldPosition(p));
    return target.divideScalar(this.eyes.length);
  }

  startDrag(key, values, point) {
    return { y: point.y, mouth: values.mouth?.[0] ?? 0 };
  }

  /** New value for a grab point dragged to `target` (world). exact: no rounding (held on a spot every frame: steps would show). */
  solve(key, target, start, values, exact = false) {
    const f = this.fingers[key];
    if (f) return this._solveFinger(f, target, values[key] ?? [0, 0], exact);
    if (key === 'mouth') return [round(THREE.MathUtils.clamp(start.mouth + (start.y - target.y) / (0.05 * this.k), 0, 1))];
    if (key === 'eyes') {
      const local = this._v.copy(target).sub(this._eyeCenter(new THREE.Vector3())).applyQuaternion(this._headFrame(this._q2).invert());
      const yaw = THREE.MathUtils.clamp(Math.atan2(local.x, local.z) / DEG, -EYE_LIMIT[0], EYE_LIMIT[0]);
      const pitch = THREE.MathUtils.clamp(Math.atan2(local.y, Math.hypot(local.x, local.z)) / DEG, -EYE_LIMIT[1], EYE_LIMIT[1]);
      return [Math.round(yaw * 10) / 10, Math.round(pitch * 10) / 10];
    }
    return null;
  }

  /** Curl: the bend whose fingertip lands nearest the target; spread: the sideways angle. */
  _solveFinger(f, target, [, oldSpread], exact = false) {
    const handInv = f.hand.getWorldQuaternion(new THREE.Quaternion()).invert();
    const base = f.bones[0].getWorldPosition(new THREE.Vector3());
    const v = target.clone().sub(base).applyQuaternion(handInv);
    let spread = oldSpread;
    const along = v.dot(f.dir);
    if (along > 0.3 * v.length()) spread = THREE.MathUtils.clamp(Math.atan2(v.dot(f.spreadDir), along) / f.spreadMax, -1, 1);
    const spreadQ = new THREE.Quaternion().setFromAxisAngle(f.spreadAxis, spread * f.spreadMax);
    const x = v.dot(f.dir.clone().applyQuaternion(spreadQ));
    const y = v.dot(f.bendDir.clone().applyQuaternion(spreadQ));
    const miss = curl => {
      let px = 0, py = 0, angle = 0;
      f.lengths.forEach((length, i) => {
        angle += curl * (f.bend[i] ?? f.bend.at(-1) * 0.5);
        px += length * Math.cos(angle);
        py += length * Math.sin(angle);
      });
      return Math.hypot(px - x, py - y);
    };
    let best = 0, bestDistance = Infinity;
    for (let curl = -0.1; curl <= 1.0001; curl += 0.02) {
      const distance = miss(curl);
      if (distance < bestDistance) { bestDistance = distance; best = curl; }
    }
    if (!exact) return [round(best), round(spread)];
    let lo = Math.max(-0.1, best - 0.02), hi = Math.min(1, best + 0.02);
    for (let i = 0; i < 16; i++) {
      const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3;
      if (miss(a) < miss(b)) hi = b; else lo = a;
    }
    return [(lo + hi) / 2, spread];
  }
}

const round = v => Math.round(v * 100) / 100 || 0;

/** Mouth-open morphs: VRM "aa" / "a" expression, else common names (VRoid, MMD, ARKit). */
export const MOUTH_NAMES = /^(?:.*_)?fcl_mth_a$|^(あ|jawopen|mouth_?open|mouthopen|vrc\.v_aa|v_aa|aa|a|mth_a)$/i;
