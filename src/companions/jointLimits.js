import * as THREE from 'three';

/**
 * Joint range-of-movement limits for the driver skeleton (every companion's
 * poses run on it, so one set of limits fits every model).
 *
 * A joint's local rotation is split into swing (where the bone points) and
 * twist (turn about the bone's own axis, local Y for every driver joint):
 *   x  swing about the joint's X axis (bend forward / back)
 *   z  swing about its Z axis (out / in, lean left / right)
 *   y  twist about the bone (turn in / out, look left / right)
 * all in degrees, as [min, max]. Small angles match the pose files' Euler
 * angles, so the signs are the ones the poses use:
 *   arms / legs hang down: -x = forward, +x = back; +z = towards the
 *   character's left (out for left limbs, in for right ones)
 *   spine / neck / head point up: +x = forward, +z = lean right, +y = turn left
 * Swing is limited inside an ellipse (each quadrant uses its own two limits),
 * so a shoulder can't reach both "fully forward" and "fully out" at once.
 *
 * Limits are soft: a drag that asks for more gets a little give, then the
 * joint stops; push about BREAK degrees past and it breaks through (that
 * joint is free until the pose changes). "Limits: off" turns them all off.
 */
export const DEG = Math.PI / 180;
export const SOFT = 8;   // degrees of give past a limit before it stops
export const BREAK = 30; // degrees asked past a limit that break through it

const L = (x, y, z) => ({ x, y, z });
// Left side; the right side mirrors z and y (see mirror()).
const LEFT = {
  UpperArm: L([-170, 60], [-90, 90], [-45, 170]),
  Forearm: L([-150, 5], [-80, 80], [-10, 10]),
  Hand: L([-25, 35], [-90, 90], [-80, 70]),
  Thigh: L([-125, 30], [-40, 45], [-30, 45]),
  Shin: L([-5, 150], [-30, 30], [-5, 5]),
  Foot: L([-25, 50], [-30, 30], [-35, 20])
};
export const mirror = limits => L([...limits.x], [-limits.y[1], -limits.y[0]], [-limits.z[1], -limits.z[0]]);

export const DEFAULT_LIMITS = {
  spine: L([-30, 90], [-45, 45], [-35, 35]),
  neck: L([-45, 60], [-50, 50], [-40, 40]),
  head: L([-40, 40], [-70, 70], [-30, 30]),
  ...Object.fromEntries(Object.entries(LEFT).flatMap(([part, limits]) => [[`l${part}`, limits], [`r${part}`, mirror(limits)]]))
};
/** Limited joints, in bone-tree order (the hips are the whole body: never limited). */
export const LIMITED = ['spine', 'neck', 'head', 'lUpperArm', 'lForearm', 'lHand', 'rUpperArm', 'rForearm', 'rHand', 'lThigh', 'lShin', 'lFoot', 'rThigh', 'rShin', 'rFoot'];
export const AXES = ['x', 'z', 'y'];

export const JOINT_NAMES = {
  hips: 'Hips (whole body)', spine: 'Spine', neck: 'Neck', head: 'Head',
  lUpperArm: 'Left shoulder', lForearm: 'Left elbow', lHand: 'Left wrist',
  rUpperArm: 'Right shoulder', rForearm: 'Right elbow', rHand: 'Right wrist',
  lThigh: 'Left hip', lShin: 'Left knee', lFoot: 'Left ankle',
  rThigh: 'Right hip', rShin: 'Right knee', rFoot: 'Right ankle'
};
/** Parent of each joint in the bone tree. */
export const JOINT_PARENT = {
  spine: 'hips', neck: 'spine', head: 'neck',
  lUpperArm: 'spine', lForearm: 'lUpperArm', lHand: 'lForearm',
  rUpperArm: 'spine', rForearm: 'rUpperArm', rHand: 'rForearm',
  lThigh: 'hips', lShin: 'lThigh', lFoot: 'lShin',
  rThigh: 'hips', rShin: 'rThigh', rFoot: 'rShin'
};
/**
 * Minor bones (every other bone of a rigged model: fingers, eyes, hair, skirt…), keyed 'x:<bone name>'.
 * Measured from the bone's rest rotation in its own frame (+Y along the bone, to its child), so
 * x / z swing it and y twists it. Defaults by bone group (Bones tab); wide, as these are guesses.
 */
export const isMinor = joint => typeof joint === 'string' && joint.startsWith('x:');
const MINOR_DEFAULTS = {
  Fingers: L([-90, 90], [-20, 20], [-30, 30]),
  Face: L([-30, 30], [-15, 15], [-30, 30]),
  other: L([-90, 90], [-60, 60], [-90, 90])
};
export const minorDefault = group => MINOR_DEFAULTS[group] ?? MINOR_DEFAULTS.other;
export const MINOR_AXES = { x: { name: 'Swing front / back', min: '−', max: '+' }, z: { name: 'Swing sideways', min: '−', max: '+' }, y: { name: 'Twist', min: '−', max: '+' } };

/** The same bone on the other side (Left↔Right, _L↔_R, L_↔R_, .l↔.r, 左↔右), if `has(name)`. */
export function otherBoneName(name, has) {
  const swaps = [
    [/Left/g, 'Right'], [/Right/g, 'Left'], [/left/g, 'right'], [/right/g, 'left'], [/LEFT/g, 'RIGHT'], [/RIGHT/g, 'LEFT'],
    [/左/g, '右'], [/右/g, '左'],
    [/(^|[^A-Za-z])L(?=[^a-z]|$)/g, '$1R'], [/(^|[^A-Za-z])R(?=[^a-z]|$)/g, '$1L'],
    [/(^|[^A-Za-z])l(?=[^a-z]|$)/g, '$1r'], [/(^|[^A-Za-z])r(?=[^a-z]|$)/g, '$1l']
  ];
  for (const [from, to] of swaps) {
    from.lastIndex = 0;
    if (!from.test(name)) continue;
    const other = name.replace(from, to);
    if (other !== name && has(other)) return other;
  }
  return null;
}

export const otherSide = joint => (/^l[A-Z]/.test(joint) ? `r${joint.slice(1)}` : /^r[A-Z]/.test(joint) ? `l${joint.slice(1)}` : null);

/** What an axis does for a joint: { name, min, max } (words for the min and max ends). */
export function axisInfo(joint, axis) {
  const part = joint.replace(/^[lr](?=[A-Z])/, '');
  const right = joint.startsWith('r');
  const body = ['spine', 'neck', 'head'].includes(joint);
  if (body) {
    if (axis === 'x') return { name: joint === 'spine' ? 'Bend' : 'Nod', min: 'back / up', max: 'forward / down' };
    if (axis === 'z') return { name: 'Lean', min: 'left', max: 'right' };
    return { name: 'Turn', min: 'right', max: 'left' };
  }
  const outIn = right ? { min: 'out', max: 'in' } : { min: 'in', max: 'out' };
  if (axis === 'y') return { name: 'Twist', ...(right ? { min: 'out', max: 'in' } : { min: 'in', max: 'out' }) };
  if (part === 'Forearm') return axis === 'x' ? { name: 'Bend', min: 'bent', max: 'over-straight' } : { name: 'Sideways', ...outIn };
  if (part === 'Shin') return axis === 'x' ? { name: 'Bend', min: 'over-straight', max: 'bent' } : { name: 'Sideways', ...outIn };
  if (part === 'Foot') return axis === 'x' ? { name: 'Toes', min: 'up', max: 'down' } : { name: 'Sole', ...(right ? { min: 'out', max: 'in' } : { min: 'in', max: 'out' }) };
  if (part === 'Hand') return axis === 'x' ? { name: 'Fingers', min: 'forward', max: 'back' } : { name: 'Bend', ...(right ? { min: 'back of hand', max: 'palm side' } : { min: 'palm side', max: 'back of hand' }) };
  return axis === 'x' ? { name: 'Swing', min: 'forward', max: 'back' } : { name: 'Raise', ...outIn };
}

// ------------------------------------------------------------ swing-twist --
const _t = new THREE.Quaternion();
const _s = new THREE.Quaternion();
const _v = new THREE.Vector3();

/** A local rotation as { x, z, y } degrees (swing about X and Z, twist about Y). */
export function decompose(q, out = {}) {
  // q = swing · twist, twist about Y.
  let tw = q.w, ty = q.y;
  const n = Math.hypot(tw, ty);
  if (n < 1e-9) { tw = 1; ty = 0; } else { tw /= n; ty /= n; }
  if (tw < 0) { tw = -tw; ty = -ty; }
  _t.set(0, ty, 0, tw);
  _s.copy(q).multiply(_t.invert()); // swing = q · twist⁻¹ (y ≈ 0)
  if (_s.w < 0) _s.set(-_s.x, -_s.y, -_s.z, -_s.w);
  const sinHalf = Math.hypot(_s.x, _s.z);
  const angle = 2 * Math.atan2(sinHalf, _s.w);
  const k = sinHalf > 1e-9 ? angle / sinHalf : 2;
  out.x = _s.x * k / DEG;
  out.z = _s.z * k / DEG;
  out.y = 2 * Math.atan2(ty, tw) / DEG;
  return out;
}

/** Back from { x, z, y } degrees to a quaternion. */
export function compose({ x = 0, y = 0, z = 0 }, out = new THREE.Quaternion()) {
  _v.set(x * DEG, 0, z * DEG);
  const angle = _v.length();
  if (angle > 1e-9) out.setFromAxisAngle(_v.divideScalar(angle), angle);
  else out.identity();
  return out.multiply(_t.setFromAxisAngle(_v.set(0, 1, 0), y * DEG));
}

/** Nearest point on an ellipse (semi-axes a, b) to (px, py), first quadrant only. */
function nearestOnEllipse(a, b, px, py) {
  let tx = Math.SQRT1_2, ty = Math.SQRT1_2;
  for (let i = 0; i < 4; i++) {
    const x = a * tx, y = b * ty;
    const ex = (a * a - b * b) * tx ** 3 / a;
    const ey = (b * b - a * a) * ty ** 3 / b;
    const rx = x - ex, ry = y - ey, qx = px - ex, qy = py - ey;
    const r = Math.hypot(rx, ry), qn = Math.hypot(qx, qy) || 1e-9;
    tx = Math.min(1, Math.max(0, (qx * r / qn + ex) / a));
    ty = Math.min(1, Math.max(0, (qy * r / qn + ey) / b));
    const t = Math.hypot(tx, ty);
    tx /= t; ty /= t;
  }
  return [a * tx, b * ty];
}

/** { x, z, y } kept inside the limits (nearest allowed rotation); returns { x, z, y, over } (over = degrees moved). */
export function clampAngles(angles, limits) {
  const { x, z, y } = angles;
  // Swing: inside the ellipse of this quadrant's two limits.
  let sx = x, sz = z;
  const has0 = r => r[0] <= 0 && r[1] >= 0;
  if (has0(limits.x) && has0(limits.z)) {
    const ax = Math.max(0.5, x >= 0 ? limits.x[1] : -limits.x[0]);
    const az = Math.max(0.5, z >= 0 ? limits.z[1] : -limits.z[0]);
    if ((x / ax) ** 2 + (z / az) ** 2 > 1) {
      const [ex, ez] = nearestOnEllipse(ax, az, Math.abs(x), Math.abs(z));
      sx = Math.sign(x) * ex;
      sz = Math.sign(z) * ez;
    }
  }
  // A range that doesn't include 0 (a knee that must stay a little bent) is a plain box.
  sx = Math.min(limits.x[1], Math.max(limits.x[0], sx));
  sz = Math.min(limits.z[1], Math.max(limits.z[0], sz));
  const ty = Math.min(limits.y[1], Math.max(limits.y[0], y));
  return { x: sx, z: sz, y: ty, over: Math.hypot(x - sx, z - sz, y - ty) };
}

export function withinLimits(q, limits, slack = 0.5) {
  if (!limits) return true;
  const a = decompose(q);
  return clampAngles(a, limits).over <= slack;
}

/**
 * Keep a joint rotation inside its limits.
 * soft: a little give past the limit, growing slower the further you push.
 * Returns { q, over } (over = degrees asked past the limit; 0 = inside).
 */
export function limitRotation(q, limits, { soft = true } = {}) {
  const a = decompose(q);
  const c = clampAngles(a, limits);
  if (c.over <= 1e-3) return { q, over: 0 };
  const k = soft ? SOFT * (1 - Math.exp(-c.over / SOFT)) / c.over : 0;
  const out = compose({ x: c.x + (a.x - c.x) * k, z: c.z + (a.z - c.z) * k, y: c.y + (a.y - c.y) * k }, new THREE.Quaternion());
  return { q: out, over: c.over };
}

// ---------------------------------------------------- blends (animations) --
/**
 * How to blend joint rotation qa → qb within the limits: 'short' (the usual
 * shortest turn), 'long' (the other way round: the short way leaves the
 * limits, e.g. an arm swinging through its back), or 'clamp' (both leave
 * them: kept inside as it goes). Keyframes themselves past a limit: 'free'.
 */
export function blendPath(qa, qb, limits) {
  if (!limits || !withinLimits(qa, limits) || !withinLimits(qb, limits)) return 'free';
  const q = new THREE.Quaternion();
  const ok = long => { for (let i = 1; i < 10; i++) if (!withinLimits(slerpPath(qa, qb, i / 10, long, q), limits, 1)) return false; return true; };
  if (ok(false)) return 'short';
  if (ok(true)) return 'long';
  return 'clamp';
}

const _rel = new THREE.Quaternion();
const _axis = new THREE.Vector3();
/** Slerp qa → qb; long = round the other way (more than 180°). */
export function slerpPath(qa, qb, t, long, out = new THREE.Quaternion()) {
  if (!long) return out.slerpQuaternions(qa, qb, t);
  _rel.copy(qa).invert().multiply(qb);
  if (_rel.w < 0) _rel.set(-_rel.x, -_rel.y, -_rel.z, -_rel.w);
  const sinHalf = Math.hypot(_rel.x, _rel.y, _rel.z);
  if (sinHalf < 1e-6) return out.copy(qa);
  const angle = 2 * Math.atan2(sinHalf, _rel.w);
  _axis.set(-_rel.x, -_rel.y, -_rel.z).divideScalar(sinHalf);
  return out.copy(qa).multiply(_t.setFromAxisAngle(_axis, t * (2 * Math.PI - angle)));
}

// ------------------------------------------------------------------ store --
const isRange = r => Array.isArray(r) && r.length === 2 && r.every(Number.isFinite) && r[0] <= r[1];
const cleanJoint = limits => {
  const out = {};
  for (const axis of AXES) if (isRange(limits?.[axis])) out[axis] = limits[axis].map(v => Math.round(Math.max(-180, Math.min(180, v))));
  return out;
};

/**
 * Limits for every character: the defaults, then the package manifest's
 * "limits", then changes made in the Rig view (saved in this browser,
 * storage key "limits": { packageId: { joint: { x: [min, max] … } } }).
 * version goes up on every change so cached blend checks start again.
 */
/** Furthest a bone can be moved from where the model has it, per axis (mm). */
export const MAX_OFFSET = 40;

function cleanOffsets(value) {
  const out = {};
  for (const [bone, v] of Object.entries(value ?? {})) {
    if (!Array.isArray(v) || v.length !== 3) continue;
    const c = v.map(n => Math.min(MAX_OFFSET, Math.max(-MAX_OFFSET, +n || 0)));
    if (c.some(n => n !== 0)) out[bone] = c;
  }
  return out;
}

/** Furthest an animated bone move can go from where the bone sits, per axis (mm). */
export const MAX_MOVE = 100;
/** What an axis gets when it is first unlocked for animating (mm each way). */
export const DEFAULT_MOVE = 40;
export const MOVE_AXES = ['x', 'y', 'z']; // the character's left, up, forward
export const MOVE_NAMES = { x: 'Left / right', y: 'Up / down', z: 'Back / front' };

/** { boneName: { x: [min, max] … } } mm: only unlocked axes are listed; every range includes 0. */
function cleanMoves(value) {
  const out = {};
  for (const [bone, axes] of Object.entries(value ?? {})) {
    if (!axes || typeof axes !== 'object') continue;
    const clean = {};
    for (const axis of MOVE_AXES) {
      const r = axes[axis];
      if (!Array.isArray(r) || r.length !== 2) continue;
      const lo = Math.round(Math.min(0, Math.max(-MAX_MOVE, +r[0] || 0)));
      const hi = Math.round(Math.max(0, Math.min(MAX_MOVE, +r[1] || 0)));
      clean[axis] = [lo, hi];
    }
    if (Object.keys(clean).length) out[bone] = clean;
  }
  return out;
}

export class JointLimits {
  constructor(storage) {
    this.storage = storage;
    this.overrides = storage?.get('limits') ?? {};
    this.offsets = storage?.get('boneOffsets') ?? {}; // { packageId: { boneName: [x, y, z] mm } } bone locations moved in the Rig view
    this.moves = storage?.get('boneMoves') ?? {};     // { packageId: { boneName: { x: [min, max] } } } bone moves unlocked for animating
    this.version = 1;
    this._cache = new Map();
    this.onChange = () => {};
  }

  /** Full limits for a package: { joint: { x, y, z } } for every LIMITED joint. */
  for(pkg) {
    const id = pkg?.id;
    const cached = this._cache.get(id);
    if (cached?.version === this.version) return cached.limits;
    const manifest = pkg?.manifest?.limits ?? {};
    const mine = this.overrides[id] ?? {};
    const limits = {};
    for (const joint of LIMITED) {
      limits[joint] = { ...DEFAULT_LIMITS[joint], ...cleanJoint(manifest[joint]), ...cleanJoint(mine[joint]) };
    }
    this._cache.set(id, { version: this.version, limits });
    return limits;
  }

  /** One joint's limits: a body joint, or a minor bone ('x:<name>', defaults by its group). */
  of(pkg, joint, group = null) {
    if (!isMinor(joint)) return this.for(pkg)[joint];
    const manifest = pkg?.manifest?.limits?.[joint];
    const mine = this.overrides[pkg?.id]?.[joint];
    return { ...minorDefault(group), ...cleanJoint(manifest), ...cleanJoint(mine) };
  }

  /** Is this axis changed from the default (by the manifest or the Rig view)? */
  isChanged(pkg, joint, axis, group = null) {
    const v = this.of(pkg, joint, group)?.[axis], d = (isMinor(joint) ? minorDefault(group) : DEFAULT_LIMITS[joint])?.[axis];
    return !!v && !!d && (v[0] !== d[0] || v[1] !== d[1]);
  }

  set(packageId, joint, axis, range) {
    if ((!LIMITED.includes(joint) && !isMinor(joint)) || !AXES.includes(axis)) return;
    const r = [Math.round(range[0]), Math.round(range[1])];
    if (r[0] > r[1]) r.reverse();
    (this.overrides[packageId] ??= {})[joint] = { ...this.overrides[packageId][joint], [axis]: r };
    this._changed();
  }

  /** Back to the default (and the manifest's) for one joint, or the whole character. */
  reset(packageId, joint = null) {
    if (!this.overrides[packageId]) return;
    if (joint) delete this.overrides[packageId][joint];
    if (!joint || !Object.keys(this.overrides[packageId]).length) delete this.overrides[packageId];
    this._changed();
  }

  /** Copy one side's joint to the other side, mirrored. */
  mirrorJoint(pkg, joint, other = otherSide(joint), group = null) {
    if (!other) return null;
    const m = mirror(this.of(pkg, joint, group));
    for (const axis of AXES) this.set(pkg.id, other, axis, m[axis]);
    return other;
  }

  // ------------------------------------------------ bone locations (mm) --
  /** { boneName: [x, y, z] } mm in the character's own axes (x = its left, y = up, z = forward): manifest "boneOffsets" under mine. */
  offsetsFor(pkg) {
    return { ...cleanOffsets(pkg?.manifest?.boneOffsets), ...(this.offsets[pkg?.id] ?? {}) };
  }

  offset(pkg, bone) { return this.offsetsFor(pkg)[bone] ?? [0, 0, 0]; }

  /** Move a bone (mm, each axis kept within ±MAX_OFFSET); [0, 0, 0] puts it back. */
  setOffset(packageId, bone, value) {
    const v = value.map(n => Math.round(Math.min(MAX_OFFSET, Math.max(-MAX_OFFSET, +n || 0)) * 10) / 10);
    const mine = this.offsets[packageId] ??= {};
    if (v.every(n => n === 0)) delete mine[bone]; else mine[bone] = v;
    if (!Object.keys(mine).length) delete this.offsets[packageId];
    this._changed();
  }

  resetOffsets(packageId) {
    if (!this.offsets[packageId]) return;
    delete this.offsets[packageId];
    this._changed();
  }

  // -------------------------------------- animated bone moves (unlocked) --
  /**
   * Bones that may be moved (not just turned) while posing / animating: { boneName: { x: [min, max] … } } mm,
   * along the character's own axes (x = its left, y = up, z = forward), measured from where the bone sits
   * (its location above included). Every axis is locked unless listed. Manifest "boneMoves" under mine.
   */
  movesFor(pkg) {
    return { ...cleanMoves(pkg?.manifest?.boneMoves), ...(this.moves[pkg?.id] ?? {}) };
  }

  moveOf(pkg, bone) { return this.movesFor(pkg)[bone] ?? {}; }

  /** Unlock one axis of a bone with a range (mm, min <= 0 <= max), or lock it again (null). */
  setMoveAxis(pkg, bone, axis, range) {
    if (!MOVE_AXES.includes(axis)) return;
    const axes = { ...this.moveOf(pkg, bone) };
    if (range) axes[axis] = range; else delete axes[axis];
    const mine = this.moves[pkg.id] ??= {};
    const clean = cleanMoves({ [bone]: axes })[bone];
    // Locked everywhere: an empty entry still hides a manifest unlock, so keep {} only when the manifest has one.
    if (clean) mine[bone] = clean;
    else if (pkg?.manifest?.boneMoves?.[bone]) mine[bone] = {};
    else delete mine[bone];
    if (!Object.keys(mine).length) delete this.moves[pkg.id];
    this._changed();
  }

  /**
   * Copy a bone's location and its unlocked moves to the bone on the other side, mirrored
   * (x is the character's left, so it flips; up and forward stay).
   */
  mirrorBone(pkg, from, to) {
    if (!from || !to || from === to) return;
    const o = this.offset(pkg, from);
    this.setOffset(pkg.id, to, [-o[0], o[1], o[2]]);
    const moves = this.moveOf(pkg, from);
    for (const axis of MOVE_AXES) {
      const r = moves[axis];
      this.setMoveAxis(pkg, to, axis, r ? (axis === 'x' ? [-r[1], -r[0]] : [...r]) : null);
    }
  }

  resetMoves(packageId) {
    if (!this.moves[packageId]) return;
    delete this.moves[packageId];
    this._changed();
  }

  /** What to send to another device: this character's changes, by id and name. */
  export(pkg) {
    const out = { type: 'mr-house-limits', version: 1, packageId: pkg.id, name: pkg.manifest?.name ?? pkg.id, limits: structuredClone(this.overrides[pkg.id] ?? {}) };
    if (this.offsets[pkg.id]) out.boneOffsets = structuredClone(this.offsets[pkg.id]);
    if (this.moves[pkg.id]) out.boneMoves = structuredClone(this.moves[pkg.id]);
    return out;
  }

  /** Take limits from export(): onto pkg (or the package with the same id). Returns the number of joints. */
  import(data, pkg) {
    if (data?.type !== 'mr-house-limits' || typeof data.limits !== 'object') throw new Error('not an MR House limits file');
    const limits = {};
    for (const [joint, value] of Object.entries(data.limits)) {
      if (!LIMITED.includes(joint) && !isMinor(joint)) continue;
      const clean = cleanJoint(value);
      if (Object.keys(clean).length) limits[joint] = clean;
    }
    if (Object.keys(limits).length) this.overrides[pkg.id] = limits;
    else delete this.overrides[pkg.id];
    const offsets = cleanOffsets(data.boneOffsets);
    if (Object.keys(offsets).length) this.offsets[pkg.id] = offsets;
    else delete this.offsets[pkg.id];
    const moves = cleanMoves(data.boneMoves);
    if (Object.keys(moves).length) this.moves[pkg.id] = moves;
    else delete this.moves[pkg.id];
    this._changed();
    return Object.keys(limits).length;
  }

  _changed() {
    this.version++;
    this.storage?.set('limits', this.overrides);
    this.storage?.set('boneOffsets', this.offsets);
    this.storage?.set('boneMoves', this.moves);
    this.onChange();
  }
}
