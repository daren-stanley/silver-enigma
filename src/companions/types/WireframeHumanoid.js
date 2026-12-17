import { fineGroup } from './boneGroups.js';
import * as THREE from 'three';
import { JointLimits, LIMITED, blendPath, slerpPath, clampAngles, decompose, compose, JOINT_NAMES } from '../jointLimits.js';
import { FINE_LABELS, HAND_SHAPES, FINGERS } from './fineBones.js';
import { ItemRig } from '../../items/ItemRig.js';

const cloneItems = items => Object.fromEntries(Object.entries(items ?? {}).filter(([, e]) => e?.id).map(([spot, e]) => [spot, structuredClone(e)]));

/**
 * Procedural wireframe humanoid companion.
 *
 * Everything that makes one companion different from another (colour, height,
 * poses, head-tracking limits) comes from its package manifest under
 * public/companions/<id>/. This class only knows how to build a skeleton,
 * blend between poses, bend the legs for seated poses and turn the head
 * towards the viewer.
 *
 * Conventions: the figure faces +Z, its left side is +X, limbs hang along -Y.
 * Pose angles are degrees [x, y, z], Euler order YXZ, relative to rest.
 */

const DEG = Math.PI / 180;
const EULER_ORDER = 'YXZ';

// Rest skeleton for a 1.75 m figure: [name, parent, offset from parent joint].
const SKELETON = [
  ['hips', null, [0, 0.95, 0]],
  ['spine', 'hips', [0, 0.08, 0]],
  ['neck', 'spine', [0, 0.45, 0]],
  ['head', 'neck', [0, 0.1, 0]],
  ['lUpperArm', 'spine', [0.19, 0.4, 0]],
  ['lForearm', 'lUpperArm', [0, -0.29, 0]],
  ['lHand', 'lForearm', [0, -0.26, 0]],
  ['rUpperArm', 'spine', [-0.19, 0.4, 0]],
  ['rForearm', 'rUpperArm', [0, -0.29, 0]],
  ['rHand', 'rForearm', [0, -0.26, 0]],
  ['lThigh', 'hips', [0.1, -0.05, 0]],
  ['lShin', 'lThigh', [0, -0.43, 0]],
  ['lFoot', 'lShin', [0, -0.42, 0]],
  ['rThigh', 'hips', [-0.1, -0.05, 0]],
  ['rShin', 'rThigh', [0, -0.43, 0]],
  ['rFoot', 'rShin', [0, -0.42, 0]]
];
const BASE_HEIGHT = 1.75;
const STAND_HIPS = 0.95;
const THIGH = 0.43;
const SHIN = 0.42;
const ANKLE = 0.05;
const SEAT_OFFSET = 0.1; // hips joint height above the seat surface

// Hands and feet can be grabbed and moved; the limb bends with two-bone IK.
// pole: which way the elbow / knee points (in the limb parent's space).
// flex: elbows bend about their -X axis (forearm forward), knees about +X (shin back).
const LIMBS = {
  lHand: { root: 'lUpperArm', mid: 'lForearm', pole: [0.4, -0.6, -0.7], flex: -1, label: 'left hand' },
  rHand: { root: 'rUpperArm', mid: 'rForearm', pole: [-0.4, -0.6, -0.7], flex: -1, label: 'right hand' },
  lFoot: { root: 'lThigh', mid: 'lShin', pole: [0.1, 0, 1], flex: 1, label: 'left foot' },
  rFoot: { root: 'rThigh', mid: 'rShin', pole: [-0.1, 0, 1], flex: 1, label: 'right foot' }
};
const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const _angles = {}; // scratch for limit checks (many a frame)

/**
 * Everything that can be grabbed, like you'd move a real person:
 *   ik     hand / foot: the whole arm or leg follows (two-bone IK)
 *   swing  that joint turns so the grabbed point follows the controller
 *          (elbow and knee turn the upper arm / thigh, head bends the neck,
 *          chest bends the spine)
 *   twist  turning the controller turns this joint the same way
 *   move   hips: shifts the whole body away from where the companion is
 *          anchored (lean on a wall, slide along the sofa, kneel lower)
 *   ray    false: only by reaching in, not by aiming (chest and hips would
 *          otherwise get in the way of carrying the whole companion)
 */
const GRAB = {
  lHand: { ik: true, twist: 'lHand', label: 'left hand' },
  rHand: { ik: true, twist: 'rHand', label: 'right hand' },
  lFoot: { ik: true, twist: 'lFoot', label: 'left foot' },
  rFoot: { ik: true, twist: 'rFoot', label: 'right foot' },
  lForearm: { swing: 'lUpperArm', label: 'left elbow' },
  rForearm: { swing: 'rUpperArm', label: 'right elbow' },
  lShin: { swing: 'lThigh', label: 'left knee' },
  rShin: { swing: 'rThigh', label: 'right knee' },
  head: { swing: 'neck', twist: 'head', label: 'head' },
  chest: { swing: 'spine', ray: false, label: 'chest' },
  hips: { move: true, twist: 'hips', ray: false, label: 'whole body' }
};
export const GRAB_JOINTS = Object.keys(GRAB);
/**
 * Joints that can be anchored (every body grab point). An anchored joint stays
 * on its spot all the time (moving, breathing, between keyframes), not only
 * during a drag: hands / feet by IK, elbows / knees by turning the upper arm /
 * thigh, head and chest by bending the neck / spine. What the limb can't take
 * up the spine, then the pelvis, then the body's place gives (_giveBody), so a
 * body pulled against its anchors stops. Anchored hips (the default) stay put
 * unless grabbed; un-anchored hips are pulled along when a hand or foot is
 * dragged further than the limb reaches. Rigged models also anchor fingertips,
 * mouth, eyes and other bones (canAnchor).
 */
export const ANCHORABLE = Object.keys(GRAB);
/** Elbow / knee grab point (and the joint it swings) for each hand / foot. */
const MID_OF = end => LIMBS[end]?.mid;
const DEFAULT_ANCHORS = ['hips'];
const PIN_SETTLE = 0.9;     // s after a pose change before anchored joints take their spots in it
const PIN_RAMP = 0.6;       // s for anchored joints to reach the spots a keyframe brings
const PIN_FADE = 0.2;       // part of a move over which an anchor only one of its keyframes has lets go / takes hold
const PIN_TOLERANCE = 0.001; // m (1.75 m figure)
const TIP_STEP = 0.03;      // the same for a hand whose fingertips are anchored
const HOLD_MS = 4;          // most time a frame spends fitting a moved body to its anchors
const HIPS_STEP = 0.06;     // m per frame the hips may go past where the anchors held them
/**
 * Item track (Animate → Item track): an item keyframed on its own, in the
 * companion's space; linked joints follow it. Every body grab point can be
 * linked (hips = the whole body rides on the item); rigged models also link
 * fingertips, mouth, eyes and their other bones. Hands, feet, head and hips
 * also turn with the item. A linked hand / foot that can't reach bends the
 * spine, then pulls the body, up to the first anchored joint (anchors are
 * saved with the animation).
 */
export const TRACK_LINKABLE = Object.keys(GRAB);
const TRACK_TURN = { lHand: 'lHand', rHand: 'rHand', lFoot: 'lFoot', rFoot: 'rFoot', head: 'head', hips: 'hips' };
const TRACK_SOLVES = 3; // ghosts: solve passes (rigged models catch up between them)
const round = (v, k) => Math.round(v * k) / k || 0;
/** A world turn reduced to its heading (about the vertical); null if it faces straight up / down. */
const uprightTurn = q => {
  const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
  forward.y = 0;
  if (forward.lengthSq() < 1e-6) return null;
  return new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(forward.x, forward.z));
};
const LEG_JOINTS = ['lThigh', 'lShin', 'lFoot', 'rThigh', 'rShin', 'rFoot'];
const hasLegs = joints => LEG_JOINTS.some(name => joints?.[name]);

export class WireframeHumanoid {
  static limitsOn = true;     // joint limits on (wrist / Bones tab "Limits"); off = joints go anywhere
  static limitSource = null;  // JointLimits shared by every companion (set by the app)
  constructor(pkg, options = {}) {
    this.package = pkg;
    this.manifest = pkg.manifest;
    this.packageId = pkg.id;
    this.name = pkg.manifest.name ?? pkg.id;
    this.instanceId = options.instanceId ?? `${pkg.id}-${Math.random().toString(36).slice(2, 8)}`;
    this.poses = pkg.poses;
    this.poseOrder = pkg.poseOrder;

    const look = this.manifest.appearance ?? {};
    this.height = pkg.height ?? look.height ?? BASE_HEIGHT;
    this.scale = this.height / BASE_HEIGHT;
    this.build = look.build ?? 1;
    this.color = new THREE.Color(look.color ?? '#38e8ff');
    this.highlightColor = new THREE.Color(look.highlightColor ?? '#ffffff');
    this.eyeColor = new THREE.Color(look.eyeColor ?? '#ffe066');

    const behaviours = this.manifest.behaviours ?? {};
    this.lookAtUser = behaviours.lookAtUser !== false;
    this.headYawLimit = (behaviours.headYawLimit ?? 75) * DEG;
    this.headPitchLimit = (behaviours.headPitchLimit ?? 40) * DEG;
    this.breathing = behaviours.breathing !== false;

    this.root = new THREE.Group();
    this.root.name = `companion:${this.instanceId}`;
    this.root.userData.companion = this;
    this.figure = new THREE.Group();
    this.figure.scale.setScalar(this.scale);
    this.root.add(this.figure);

    this.joints = {};
    this._current = {};
    this._target = {};
    this._held = {};    // joint -> quaternion left by a limb drag; cleared by a pose change
    this._drags = new Map(); // grab point -> { end, target, turn, move } while it is being moved (one per controller)
    this.anchors = new Set(DEFAULT_ANCHORS); // see ANCHORABLE
    this._spots = new Map(); // anchored joint -> { p, q } (root space, figure units): where it stays (moves with the companion)
    this._pins = new Map();  // this frame's anchored joints -> { point, quaternion, weight } (world), from _spots or the keyframes
    this._stayed = new Set(); // anchored joints a newly picked keyframe has on the spot they were on already
    this._pinWait = 0;       // s since the pose changed (see PIN_SETTLE)
    this._limbEnds = new Map(); // anchored / linked hand or foot -> its world point this frame (GlbHumanoid lands the model's on it)
    this._dragBase = null;   // spine / hips turn when the drag started: a trunk the anchors bent goes back to that when they let it
    this._swung = new Set();
    this._aimOff = {};       // hand / foot -> what its IK target had to be off by to land on its spot
    this._fits = null;       // the body as it last fitted its anchors during this drag (see _keepFit)
    this._anchorStop = false; // the anchors held back what is being dragged in the last frame
    this.hidden = false;     // hidden in the room ("Hide" on the wrist menu)
    this._offset = new THREE.Vector3();  // body shift from the anchor, figure units (root space)
    this._heldOffset = null;             // shift left by a hips drag; cleared by a pose change
    this._heldFine = {};                 // fingers / mouth / eyes set by hand (rigged models); cleared by a pose change
    this._heldExtra = {};                // GlbHumanoid "All" mode: bone name -> local quaternion, set by hand
    this._heldMove = {};                 // GlbHumanoid unlocked bone moves: bone name -> [x, y, z] mm, set by hand
    this.fineRig = null;                 // GlbHumanoid: poses fingers, mouth, eyes
    this.hiddenGroups = new Set();       // bone groups whose dots are hidden (Bones tab; layout boneGroupsOff)
    this._limitHits = new Map();         // joint -> degrees asked past its limit in the last drag frame
    this._preview = null;                // unsaved pose shown while making an animation
    this._poseStart = 0;
    this._clock = Math.random() * 10;
    this._look = { yaw: 0, pitch: 0 };
    this._hipsY = STAND_HIPS;
    this.selected = false;
    this.legs = { thigh: THIGH, shin: SHIN }; // leg lengths for seated IK (figure units)

    this.lineMaterial = new THREE.LineBasicMaterial({ color: this.color, transparent: true, opacity: 0.9 });
    this.jointMaterial = new THREE.MeshBasicMaterial({ color: this.color, wireframe: true });
    this._buildSkeleton();
    this._buildGroundRing();
    this._buildHitProxy();
    this.style = { accessories: {}, outfit: {}, garments: {} };
    this._accessoryObjects = {};
    this._buildOutfitZones();

    this.items = {};          // spot -> { id, at, turn }: items held or worn (see ItemRig)
    this._itemsByHand = false; // items changed by hand since the pose started (beats an animation's keyframes)
    this.itemRig = new ItemRig(this);
    this._trackEdit = null;   // item track being made (Interaction's anim.track): { id, links }
    this._trackHeld = null;   // where the track item was put by hand: { p, q } (root space, figure units)
    this._trackLast = null;   // last place shown (kept when a pose without one is taken mid-edit)
    this._trackM = new THREE.Matrix4();
    this._trackPlace = { p: new THREE.Vector3(), q: new THREE.Quaternion() };

    this.poseKey = null;
    this.setPose(options.pose ?? this.manifest.defaultPose ?? this.poseOrder[0], true);
  }

  // ---------------------------------------------------------------- build --
  _wire(geometry) {
    const lines = new THREE.LineSegments(new THREE.WireframeGeometry(geometry), this.lineMaterial);
    geometry.dispose();
    return lines;
  }

  _segment(parent, length, radius, { sx = 1, sz = 1, up = false } = {}) {
    const mesh = this._wire(new THREE.CapsuleGeometry(radius, Math.max(0.01, length - radius * 2), 2, 6));
    mesh.position.y = up ? length / 2 : -length / 2;
    mesh.scale.set(sx, 1, sz);
    parent.add(mesh);
    return mesh;
  }

  _buildSkeleton() {
    for (const [name, parent, offset] of SKELETON) {
      const joint = new THREE.Group();
      joint.name = name;
      joint.rotation.order = EULER_ORDER;
      joint.position.fromArray(offset);
      joint.userData.rest = joint.position.clone();
      (parent ? this.joints[parent] : this.figure).add(joint);
      this.joints[name] = joint;
      this._current[name] = new THREE.Quaternion();
      this._target[name] = new THREE.Quaternion();
      if (!['hips', 'head'].includes(name)) {
        const knuckle = new THREE.Mesh(new THREE.OctahedronGeometry(0.022), this.jointMaterial);
        joint.add(knuckle);
      }
    }
    const b = this.build;
    const j = this.joints;
    // Pelvis and torso
    const pelvis = this._wire(new THREE.BoxGeometry(0.3 * b, 0.14, 0.18 * b, 2, 1, 1));
    pelvis.position.y = 0.0;
    j.hips.add(pelvis);
    this._torso = this._segment(j.spine, 0.46, 0.14, { sx: 1.35 * b, sz: 0.75 * b, up: true });
    this._segment(j.neck, 0.12, 0.035, { up: true });
    // Head with eyes + nose so facing direction reads clearly in passthrough
    const head = this._wire(new THREE.IcosahedronGeometry(0.11, 1));
    head.scale.set(0.9, 1.1, 0.95);
    head.position.y = 0.09;
    j.head.add(head);
    const eyeMaterial = new THREE.MeshBasicMaterial({ color: this.eyeColor });
    this.eyeMaterial = eyeMaterial;
    this._eyes = [];
    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.014, 8, 6), eyeMaterial);
      eye.position.set(side * 0.038, 0.11, 0.095);
      j.head.add(eye);
      this._eyes.push(eye);
    }
    const nose = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0.09, 0.1), new THREE.Vector3(0, 0.06, 0.125)]),
      this.lineMaterial
    );
    j.head.add(nose);
    // Limbs
    for (const s of ['l', 'r']) {
      this._segment(j[`${s}UpperArm`], 0.29, 0.045 * b);
      this._segment(j[`${s}Forearm`], 0.26, 0.038 * b);
      const hand = this._wire(new THREE.BoxGeometry(0.05, 0.09, 0.025));
      hand.position.y = -0.05;
      j[`${s}Hand`].add(hand);
      this._segment(j[`${s}Thigh`], THIGH, 0.065 * b);
      this._segment(j[`${s}Shin`], SHIN, 0.05 * b);
      const foot = this._wire(new THREE.BoxGeometry(0.08, 0.05, 0.22, 1, 1, 2));
      foot.position.set(0, -ANKLE / 2, 0.05);
      j[`${s}Foot`].add(foot);
    }
  }

  _buildGroundRing() {
    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(0.18, 0.24, 40),
      new THREE.MeshBasicMaterial({ color: this.color, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false })
    );
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = 0.005;
    this.root.add(this.ring);
  }

  _buildHitProxy() {
    // Invisible box resized every frame around the joints; controllers ray-cast
    // against it to point at / grab the companion.
    this.hitProxy = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    this.hitProxy.userData.companion = this;
    this.root.add(this.hitProxy);
    this._box = new THREE.Box3();
    this._tmp = new THREE.Vector3();
    this._tmpB = new THREE.Vector3();
    this._tmpOffset = new THREE.Vector3();
    this._breath = new THREE.Quaternion();
    this._breathEuler = new THREE.Euler();
  }

  // ---------------------------------------------------------------- poses --
  get pose() { return this._preview ?? this.poses[this.poseKey]; }
  get poseLabel() { return this.pose?.label ?? this.poseKey; }

  setPose(key, immediate = false) {
    if (!this.poses[key]) key = this.poseOrder[0];
    this._held = {};
    this._heldOffset = null;
    this._heldFine = {};
    this._heldExtra = {};
    this._heldMove = {};
    this._drags.clear();
    this._clearPins();
    this._trackHeld = null;
    this._preview = null;
    this.poseKey = key;
    this._poseStart = this._clock;
    this._takeItems(this.poses[key]);
    this._applyPoseTargets(this._clock);
    if (immediate) this._snapToTargets();
    return key;
  }

  _snapToTargets() {
    for (const name in this._target) this._current[name].copy(this._target[name]);
    this._hipsY = this._targetHipsY();
    this._offset.copy(this._targetOffset());
    this._writeJoints();
  }

  /**
   * Where the body grab points would be in a still pose (a keyframe), in root
   * space, without changing what is shown: for keyframe ghosts. The pose is
   * applied for a moment (no hand-moved joints, no look-at) and put back.
   */
  sampleJoints(pose) {
    // Exactly what is shown now (look-at, fingers, extra bones...) goes back afterwards.
    const nodes = [];
    this.root.traverse(node => nodes.push([node, node.position.clone(), node.quaternion.clone()]));
    const saved = { preview: this._preview, hipsY: this._hipsY, offset: this._offset.clone(), shift: this._trackShift?.clone() ?? null, current: {} };
    const quats = {};
    for (const name in this._current) { saved.current[name] = this._current[name].clone(); quats[name] = new THREE.Quaternion(); }
    this._preview = pose;
    this._poseTargets(quats, null);
    for (const name in quats) this._current[name].copy(quats[name]);
    this._hipsY = this._targetHipsY();
    this._offset.fromArray(pose.offset ?? [0, 0, 0]);
    this._writeJoints();
    this._afterSample();
    // The keyframe's item track: linked joints follow the item where that keyframe has it.
    const trackHeld = this._trackHeld;
    this._trackHeld = null;
    let track = null;
    if (pose.track?.links && pose.item) {
      track = this.trackPlace();
      let pins = null;
      for (let i = 0; i < TRACK_SOLVES; i++) { pins = this._solveTrack(true, pins); this._afterSample(); }
      if (this._solveTrackBones(true)) this._afterSample();
    }
    this.root.updateWorldMatrix(true, true);
    const points = {};
    for (const joint of GRAB_JOINTS) points[joint] = this.root.worldToLocal(this.grabJointWorld(joint, new THREE.Vector3()));
    // Not enumerable keys of a joint: which way head / hands / feet point, and the model's other bones.
    points.pointers = this._samplePointers();
    points.bones = this._sampleBones();
    if (track) {
      // The item: a pointer along its +Y (the thumb side of a hand holding it) with a stub out of the palm side.
      const k = this.scale;
      const from = track.p.clone().multiplyScalar(k);
      points.pointers.push({
        key: 'item',
        from,
        to: from.clone().addScaledVector(new THREE.Vector3(0, 1, 0).applyQuaternion(track.q), 0.09 * k),
        palm: from.clone().addScaledVector(new THREE.Vector3(0, 0, 1).applyQuaternion(track.q), 0.045 * k)
      });
    }
    this._trackHeld = trackHeld;
    this._preview = saved.preview;
    for (const name in saved.current) this._current[name].copy(saved.current[name]);
    this._hipsY = saved.hipsY;
    this._offset.copy(saved.offset);
    this._trackShift = saved.shift;
    for (const [node, position, quaternion] of nodes) { node.position.copy(position); node.quaternion.copy(quaternion); }
    this.root.updateWorldMatrix(true, true);
    return points;
  }

  /** GlbHumanoid: the model's body bones after the driver changed (no fingers or other bones: quicker, for solving). */
  _bodyMoved() {}

  /** GlbHumanoid: move the model's bones after the driver changed (sampleJoints). */
  _afterSample() {}

  /**
   * Direction pointers for keyframe ghosts: [grab joint, node, direction in the
   * node's own frame, length (m on a 1.75 m figure), palm direction or null].
   * The driver skeleton: +Z forward, hands hang along -Y.
   */
  _ghostPointers() {
    const j = this.joints;
    const v = (x, y, z) => new THREE.Vector3(x, y, z);
    return [
      ['head', j.head, v(0, 0, 1), 0.14, null],
      ['lHand', j.lHand, v(0, -1, 0), 0.1, v(0, 0, 1)],
      ['rHand', j.rHand, v(0, -1, 0), 0.1, v(0, 0, 1)],
      ['lFoot', j.lFoot, v(0, 0, 1), 0.14, null],
      ['rFoot', j.rFoot, v(0, 0, 1), 0.14, null]
    ];
  }

  /** [{ key, from, to, palm }] in root space, for the pose applied now (sampleJoints). */
  _samplePointers() {
    const k = this.height / BASE_HEIGHT;
    const q = new THREE.Quaternion();
    const out = [];
    for (const [key, node, dir, length, palm] of this._ghostPointers()) {
      if (!node || !dir) continue;
      node.getWorldQuaternion(q);
      const from = this.grabJointWorld(key, new THREE.Vector3());
      const to = from.clone().addScaledVector(dir.clone().applyQuaternion(q).normalize(), length * k);
      const p = palm ? from.clone().addScaledVector(palm.clone().applyQuaternion(q).normalize(), 0.045 * k) : null;
      out.push({ key, from: this.root.worldToLocal(from), to: this.root.worldToLocal(to), palm: p && this.root.worldToLocal(p) });
    }
    return out;
  }

  /** GlbHumanoid: positions of the model's other bones (fingers, hair, eyes…) for ghosts. */
  _sampleBones() { return null; }

  /** Whether a ghost bone of this group shows (Bones tab filter). */
  ghostGroupShown(group) { return !group || !this.hiddenGroups.has(group); }

  /** Show a pose that isn't in the library (an animation being made); null goes back. */
  previewPose(pose) {
    const before = this._visibleSpots();
    this._preview = pose;
    this._takeItems(pose);
    this._held = {};
    this._heldOffset = null;
    this._heldFine = {};
    this._heldExtra = {};
    this._heldMove = {};
    this._drags.clear();
    this._clearPins();
    this._trackHeld = null;
    this._poseStart = this._clock;
    // A keyframe brings its anchors (and where they are) with it.
    if (pose?.anchors && !pose.frames) {
      this.setAnchors(Object.keys(pose.anchors), pose.anchors);
      this._pinWait = 0;
      // Already on that spot (the same as the keyframe shown before): it doesn't let go while the pose moves in.
      for (const [joint, spot] of this._spots) {
        if (before[joint] && Math.hypot(...spot.p.map((v, i) => v - before[joint][i])) < 0.005) this._stayed.add(joint);
      }
    }
  }

  /** Where the body sits relative to the anchor (figure units): moved by hand, else the pose's. */
  _targetOffset() {
    if (this._heldOffset) return this._heldOffset;
    const pose = this.pose ?? {};
    if (pose.frames) return this._frameBlend(pose, this._clock).offset;
    return this._tmpOffset.fromArray(pose.offset ?? [0, 0, 0]);
  }

  cyclePose(step = 1) {
    const order = this.poseOrder;
    const index = order.indexOf(this.poseKey);
    const next = order[(index + step + order.length) % order.length];
    return this.setPose(next);
  }

  get seatHeight() {
    // Height of the surface the companion is on, in figure units. The XR
    // reference space is local-floor, so world y == height above the floor.
    this.root.updateWorldMatrix(true, false);
    const y = this._tmp.setFromMatrixPosition(this.root.matrixWorld).y + this._offset.y * this.scale;
    return Math.max(0, y) / this.scale;
  }

  _targetHipsY() {
    const pose = this.pose;
    if (pose?.seated) return SEAT_OFFSET;
    return pose?.hipsHeight ?? STAND_HIPS;
  }

  _applyPoseTargets(time) {
    this._poseTargets(this._target, time);
    for (const name in this._held) this._target[name].copy(this._held[name]);
    this._fitLimits(this._target);
  }

  /** The pose's joint rotations into `out`; time null = still (no wobble, no breathing). */
  _poseTargets(out, time) {
    const pose = this.pose ?? {};
    if (pose.frames?.length) {
      const { a, b, t } = this._frameBlend(pose, time ?? this._clock);
      const qa = this._frameInside(a), qb = this._frameInside(b);
      // Within the joint limits: the long way round where the short way leaves them, else kept inside.
      const paths = a === b ? null : this._blendPaths(a, b);
      for (const name in this._target) {
        const path = paths?.[name];
        slerpPath(qa[name], qb[name], t, path === 'long', out[name]);
        if (path === 'clamp') this._clampHard(name, out[name]);
      }
      if (pose.seated) {
        // Seated: legs fitted to the seat, except keyframes whose legs were placed by hand
        // (fixedLegs and leg angles saved). A keyframe without leg angles still sits.
        const fixed = frame => pose.fixedLegs && hasLegs(frame.joints);
        if (!fixed(a) || !fixed(b)) {
          const seat = this._seatLegs ??= Object.fromEntries(LEG_JOINTS.map(name => [name, new THREE.Quaternion()]));
          this._solveSeatedLegs(pose, seat);
          for (const name of LEG_JOINTS) out[name].slerpQuaternions(fixed(a) ? qa[name] : seat[name], fixed(b) ? qb[name] : seat[name], t);
        }
      }
      if (time !== null && this.breathing) out.spine.multiply(this._breathQ(time));
      this._fitLimits(out);
      return;
    }
    const euler = new THREE.Euler(0, 0, 0, EULER_ORDER);
    for (const name in this._target) {
      const angles = pose.joints?.[name] ?? [0, 0, 0];
      euler.set(angles[0] * DEG, angles[1] * DEG, angles[2] * DEG, EULER_ORDER);
      const anim = pose.animate?.[name];
      if (anim && time !== null) {
        const wobble = Math.sin(time * (anim.speed ?? 4)) * (anim.amplitude ?? 15) * DEG;
        euler[anim.axis ?? 'z'] += wobble;
      }
      out[name].setFromEuler(euler);
    }
    if (time !== null && this.breathing) out.spine.multiply(this._breathQ(time));
    // fixedLegs: a saved pose whose legs were placed by hand keeps them as saved.
    // (A seated pose saved without leg angles still sits, even if marked fixedLegs.)
    if (pose.seated && !(pose.fixedLegs && hasLegs(pose.joints))) this._solveSeatedLegs(pose, out);
    this._fitLimits(out);
  }

  /**
   * Keyframe animation ("frames"): each frame holds for `hold` seconds, and
   * `blend` is how long the move into it takes (the first frame's blend is
   * the move from the last frame back to the start, so it loops).
   * Returns the two frames to mix and how far between them (eased).
   */
  _frameBlend(pose, time) {
    const frames = pose.frames;
    const n = frames.length;
    const blend = f => Math.max(0, f.blend ?? 0.8);
    const hold = f => Math.max(0, f.hold ?? 0.3);
    const total = frames.reduce((sum, f) => sum + blend(f) + hold(f), 0);
    const result = this._blendResult ??= { a: null, b: null, t: 0, offset: new THREE.Vector3() };
    let t = total > 0 ? (time - this._poseStart) % total : 0;
    if (t < 0) t += total;
    let i = 0;
    for (; i < n; i++) {
      const f = frames[i];
      if (t < blend(f)) {
        const prev = frames[(i - 1 + n) % n];
        const k = t / blend(f);
        result.a = prev; result.b = f; result.t = k * k * (3 - 2 * k); // ease in and out
        break;
      }
      t -= blend(f);
      if (t < hold(f) || i === n - 1) { result.a = result.b = f; result.t = 1; break; }
      t -= hold(f);
    }
    const oa = result.a.offset ?? [0, 0, 0], ob = result.b.offset ?? [0, 0, 0];
    result.offset.fromArray(oa.map((v, j) => v + (ob[j] - v) * result.t));
    return result;
  }

  /**
   * How many times the current pose has started since it was set: 0 for a
   * still pose, then 1, 2, ... each time an animation loops back to its
   * first keyframe. Pose sounds play when this changes.
   */
  get poseStartedAt() { return this._poseStart; }

  get poseCycle() {
    const pose = this.pose;
    if (this._preview || !pose?.frames?.length) return 0;
    const total = pose.frames.reduce((sum, f) => sum + Math.max(0, f.blend ?? 0.8) + Math.max(0, f.hold ?? 0.3), 0);
    return total > 0 ? Math.floor(Math.max(0, this._clock - this._poseStart) / total) : 0;
  }

  /**
   * Which keyframe of the playing animation has just been reached: { cycle, index } (index -1 while still
   * moving into the first one), or null for a still pose. A keyframe's sound plays when this changes.
   */
  frameArrival() {
    const frames = this.pose?.frames;
    if (!frames?.length) return null;
    const blend = f => Math.max(0, f.blend ?? 0.8), hold = f => Math.max(0, f.hold ?? 0.3);
    const total = frames.reduce((sum, f) => sum + blend(f) + hold(f), 0);
    if (total <= 0) return null;
    const elapsed = Math.max(0, this._clock - this._poseStart);
    const cycle = Math.floor(elapsed / total);
    const t = elapsed - cycle * total;
    let at = 0, index = -1;
    for (let i = 0; i < frames.length; i++) {
      at += blend(frames[i]);
      if (t >= at) index = i; else break;
      at += hold(frames[i]);
    }
    return { cycle, index };
  }

  /** A frame's joint angles as quaternions (cached on the frame). */
  _frameQuats(frame) {
    if (frame._q) return frame._q;
    const euler = new THREE.Euler(0, 0, 0, EULER_ORDER);
    const q = {};
    for (const name in this._target) {
      const angles = frame.joints?.[name] ?? [0, 0, 0];
      q[name] = new THREE.Quaternion().setFromEuler(euler.set(angles[0] * DEG, angles[1] * DEG, angles[2] * DEG, EULER_ORDER));
    }
    Object.defineProperty(frame, '_q', { value: q, enumerable: false }); // not saved
    return q;
  }

  // ------------------------------------------------------- joint limits --
  /** Range-of-movement limits for this character ({ joint: { x, y, z } }, see jointLimits.js). */
  get limits() { return (WireframeHumanoid.limitSource ??= new JointLimits(null)).for(this.package); }

  /** How each joint blends from keyframe a to b ('short' / 'long' / 'clamp'), cached per pair. */
  _blendPaths(a, b) {
    if (!WireframeHumanoid.limitsOn) return null;
    const version = (WireframeHumanoid.limitSource ??= new JointLimits(null)).version;
    const cache = this._pathCache ??= new WeakMap();
    const hit = cache.get(b);
    if (hit?.a === a && hit.version === version && hit.package === this.package) return hit.paths;
    const qa = this._frameInside(a), qb = this._frameInside(b), limits = this.limits;
    const paths = {};
    for (const name of LIMITED) paths[name] = blendPath(qa[name], qb[name], limits[name]);
    cache.set(b, { a, version, package: this.package, paths });
    return paths;
  }

  /** Put a joint rotation inside its limits (in place). */
  _clampHard(name, q, limits = this.limits[name]) {
    if (!limits) return q;
    const c = clampAngles(decompose(q, _angles), limits);
    return c.over > 1e-3 ? compose(c, q) : q;
  }

  /**
   * Whole pose inside the limits (in place; nothing with Limits off). An elbow
   * / knee bent a way it can't go (a pose that bends it sideways) is first
   * posed as a real one would be: the upper and lower arm point the same way,
   * the shoulder turns to aim the elbow, the hand keeps the way it faces.
   */
  _fitLimits(quats) {
    if (!WireframeHumanoid.limitsOn) return quats;
    const limits = this.limits;
    for (const end in LIMBS) {
      const { mid } = LIMBS[end];
      if (clampAngles(decompose(quats[mid], _angles), limits[mid]).over > 0.5) this._asHinge(end, quats, limits);
    }
    for (const name of LIMITED) this._clampHard(name, quats[name], limits[name]);
    return quats;
  }

  _asHinge(end, quats, limits) {
    const { root, mid, flex } = LIMBS[end];
    const down = new THREE.Vector3(0, -1, 0);
    const upper = down.clone().applyQuaternion(quats[root]);
    const whole = quats[root].clone().multiply(quats[mid]);
    const lower = down.clone().applyQuaternion(whole);
    if (upper.angleTo(lower) < 2 * DEG) return; // straight: only its twist is out
    const faces = whole.multiply(quats[end]);
    const off = (r, m) => upper.angleTo(down.clone().applyQuaternion(r)) + lower.angleTo(down.clone().applyQuaternion(r.clone().multiply(m)));
    const plain = off(this._clampHard(root, quats[root].clone(), limits[root]), this._clampHard(mid, quats[mid].clone(), limits[mid]));
    const hinge = hingeTurns(upper, lower, flex, null);
    this._clampHard(root, hinge.root, limits[root]);
    this._clampHard(mid, hinge.mid, limits[mid]);
    if (off(hinge.root, hinge.mid) >= plain) return; // no better than just stopping at the limits
    // The forearm / shin twists as far as it may to face the hand / foot the same way; the wrist / ankle does the rest.
    const local = () => hinge.root.clone().multiply(hinge.mid).invert().multiply(faces);
    const twist = THREE.MathUtils.clamp(decompose(local(), _angles).y, ...limits[mid].y);
    hinge.mid.multiply(new THREE.Quaternion().setFromAxisAngle(Y_AXIS, twist * DEG));
    quats[end].copy(local());
    quats[root].copy(hinge.root);
    quats[mid].copy(hinge.mid);
  }

  /** A frame's joint rotations as they are shown: inside the limits (worked out once per frame and change of limits). */
  _frameInside(frame) {
    if (!WireframeHumanoid.limitsOn) return this._frameQuats(frame);
    const version = (WireframeHumanoid.limitSource ??= new JointLimits(null)).version;
    const cache = this._insideCache ??= new WeakMap();
    const hit = cache.get(frame);
    if (hit?.version === version) return hit.q;
    const raw = this._frameQuats(frame);
    const q = this._fitLimits(Object.fromEntries(Object.entries(raw).map(([name, v]) => [name, v.clone()])));
    cache.set(frame, { version, q });
    return q;
  }

  /** A body joint's angles { x, z, y } as shown (GlbHumanoid: read off the model's own bones). */
  shownAngles(joint) { return decompose(this.joints[joint].quaternion); }

  /**
   * Where limits change an animation (Animate tab): [{ from, to, joint, path }],
   * path 'long' (goes round the other way) or 'clamp' (kept inside), and
   * { frame, joint, path: 'past' } for a keyframe posed past a limit (kept inside).
   */
  limitReport(pose) {
    const frames = pose?.frames ?? [];
    if (!WireframeHumanoid.limitsOn || frames.length < 2) return [];
    const n = frames.length, out = [], limits = this.limits;
    frames.forEach((frame, i) => {
      const q = this._frameQuats(frame);
      for (const joint of LIMITED) if (clampAngles(decompose(q[joint]), limits[joint]).over > 0.5) out.push({ frame: i + 1, joint, path: 'past' });
    });
    frames.forEach((b, i) => {
      const paths = this._blendPaths(frames[(i - 1 + n) % n], b);
      for (const joint of LIMITED) if (paths[joint] === 'long' || paths[joint] === 'clamp') out.push({ from: (i - 1 + n) % n + 1, to: i + 1, joint, path: paths[joint] });
    });
    return out;
  }

  static limitName(joint) { return JOINT_NAMES[joint]?.toLowerCase() ?? joint; }

  /**
   * A rotation set by a drag or a solver, kept inside the joint's limits; notes
   * that it was stopped (red dot, buzz).
   */
  _limit(name, q, limits = this.limits[name]) {
    if (!WireframeHumanoid.limitsOn || !limits) return q;
    const c = clampAngles(decompose(q, _angles), limits);
    if (c.over <= 1e-3) return q;
    this._limitHits.set(name, Math.max(c.over, this._limitHits.get(name) ?? 0));
    return compose(c);
  }

  /** The driver joints a grab point turns. */
  static limitJoints(end) {
    const spec = GRAB[end];
    if (!spec) return [];
    if (spec.ik) return [LIMBS[end].root, LIMBS[end].mid, end];
    return [spec.swing, spec.twist].filter(Boolean);
  }

  /** While dragging: 'limit' (held at a limit), or null. */
  limitState(end) {
    if (this._anchorStop && this._drags.has(end)) return 'limit';
    return WireframeHumanoid.limitJoints(end).some(j => this._limitHits.has(j)) ? 'limit' : null;
  }

  /** Breathing: the chest rises and falls about every 4 s. */
  _breathQ(time) {
    const breath = Math.sin(time * 1.6);
    return this._breath.setFromEuler(this._breathEuler.set(-breath * 1.8 * DEG, 0, 0, EULER_ORDER));
  }

  /**
   * Blink every 2–6 s (sometimes twice): 0 open … 1 shut, about 0.15 s.
   * manifest behaviours.blinking: false turns it off.
   */
  _blinkAmount(delta) {
    if (this.manifest.behaviours?.blinking === false) return 0;
    const b = this._blinkState ??= { wait: 1 + Math.random() * 3, t: -1 };
    if (b.t < 0) {
      b.wait -= delta;
      if (b.wait <= 0) { b.t = 0; b.wait = Math.random() < 0.15 ? 0.25 : 2 + Math.random() * 4; }
      return 0;
    }
    b.t += delta;
    const DURATION = 0.16;
    if (b.t >= DURATION) { b.t = -1; return 0; }
    return Math.sin((b.t / DURATION) * Math.PI);
  }

  /** Wireframe eyes squash shut. GlbHumanoid also drives the model's blink morph. */
  _applyBlink(amount) {
    for (const eye of this._eyes ?? []) eye.scale.y = 1 - 0.9 * amount;
  }

  /** 0..1 how full the lungs are (rigged models also widen the chest). */
  get breathAmount() { return this.breathing ? (Math.sin(this._clock * 1.6) + 1) / 2 : 0; }

  /**
   * The pose as it looks now (including joints moved by hand), as a pose
   * library entry. Driver-skeleton angles, so it fits every companion.
   */
  capturePose(label) {
    const base = this.pose ?? {};
    const quats = Object.fromEntries(Object.keys(this._target).map(name => [name, new THREE.Quaternion()]));
    this._poseTargets(quats, null);
    for (const name in this._held) quats[name].copy(this._held[name]);
    this._fitLimits(quats);
    const movedLegs = LEG_JOINTS.some(name => this._held[name]);
    const euler = new THREE.Euler();
    const joints = {};
    for (const [name, q] of Object.entries(quats)) {
      // Re-fitted to each seat, unless the legs were placed by hand (now or in the pose being changed).
      if (base.seated && !movedLegs && !base.fixedLegs && LEG_JOINTS.includes(name)) continue;
      euler.setFromQuaternion(q, EULER_ORDER);
      const angles = [euler.x, euler.y, euler.z].map(v => Math.round(v / DEG * 10) / 10 || 0);
      if (angles.some(v => Math.abs(v) >= 0.1)) joints[name] = angles;
    }
    const pose = { label, custom: true, joints };
    if (base.seated) {
      pose.seated = true;
      if (base.seatDepth !== undefined) pose.seatDepth = base.seatDepth;
      if (movedLegs || base.fixedLegs) pose.fixedLegs = true;
    }
    if (base.hipsHeight !== undefined) pose.hipsHeight = base.hipsHeight;
    if (this._held.neck || this._held.head) pose.lookWeight = 0; // head placed by hand: keep it there
    else if (base.lookWeight !== undefined) pose.lookWeight = base.lookWeight;
    const offset = this._targetOffset();
    if (offset.lengthSq() > 1e-6) pose.offset = offset.toArray().map(v => Math.round(v * 1000) / 1000);
    const fine = Object.fromEntries(Object.entries(this.fineValues()).filter(([, v]) => v.some(x => Math.abs(x) > 0.005)));
    if (Object.keys(fine).length) pose.fine = fine;
    const extra = this._captureExtra?.();
    if (extra) pose.extra = extra;
    const move = this._captureMove?.();
    if (move) pose.move = move;
    pose.items = cloneItems(this.currentItems()); // empty too: the pose then puts its items down
    return pose;
  }

  // ---------------------------------------------- fingers, mouth, eyes --
  /**
   * Current fine values ({ lIndex: [curl, spread], mouth: [open], eyes: [yaw, pitch] }):
   * the pose's (blended between keyframes), with anything set by hand on top.
   */
  fineValues() {
    const pose = this.pose ?? {};
    let values;
    if (pose.frames?.length) {
      const { a, b, t } = this._frameBlend(pose, this._clock);
      values = {};
      for (const key of new Set([...Object.keys(a.fine ?? {}), ...Object.keys(b.fine ?? {})])) {
        const va = a.fine?.[key], vb = b.fine?.[key];
        const n = Math.max(va?.length ?? 0, vb?.length ?? 0);
        values[key] = Array.from({ length: n }, (_, i) => (va?.[i] ?? 0) + ((vb?.[i] ?? 0) - (va?.[i] ?? 0)) * t);
      }
    } else values = { ...pose.fine };
    // (Holding an item leaves the fingers alone: you set them, Hands tab / fine joints.)
    return Object.assign(values, this._heldFine, this._trackFine);
  }

  get fineGrabJoints() { return this.fineRig?.points ?? []; }
  get hasFingers() { return this.fineGrabJoints.some(key => key !== 'mouth' && key !== 'eyes'); }

  /** Set one fine value by hand (kept until the pose changes, saved with the room). */
  setFine(key, value) {
    this._heldFine[key] = value;
  }

  /** A hand shape (fist, point…) on side 'l', 'r' or 'both'. */
  setHandShape(side, shape) {
    const preset = HAND_SHAPES[shape];
    if (!preset) return;
    for (const s of side === 'both' ? ['l', 'r'] : [side]) {
      for (const finger of FINGERS) this._heldFine[`${s}${finger}`] = [...preset.fingers[finger]];
    }
  }

  nearestFineJoint(point, maxDistance) {
    return this.nearbyFineJoints(point, maxDistance)[0] ?? null;
  }

  // ---------------------------------------------------------- bone groups --
  /** Group label of a dot ("Fingers", "Face", or from a bone name on rigged models). */
  boneGroupOf(key) { return this.fineGrabJoints.includes(key) ? fineGroup(key) : null; }
  isDotHidden(key) { return this.hiddenGroups.size > 0 && this.hiddenGroups.has(this.boneGroupOf(key)); }
  get groupableJoints() { return [...this.fineGrabJoints]; }
  /** Fine dots not in a hidden group. */
  get shownFineJoints() { return this.fineGrabJoints.filter(key => !this.isDotHidden(key)); }
  setBoneGroupHidden(group, hidden) {
    if (hidden) this.hiddenGroups.add(group); else this.hiddenGroups.delete(group);
  }
  setHiddenGroups(list) { this.hiddenGroups = new Set(list ?? []); }

  /** Every fingertip / chin / eye dot within maxDistance, nearest first (stick up/down steps through them). */
  nearbyFineJoints(point, maxDistance) {
    const out = [];
    const p = new THREE.Vector3();
    for (const joint of this.fineGrabJoints) {
      if (this._drags.has(joint) || this.isDotHidden(joint)) continue; // already in the other hand / group hidden
      const distance = this.grabJointWorld(joint, p).distanceTo(point);
      if (distance <= maxDistance) out.push({ joint, distance });
    }
    return out.sort((a, b) => a.distance - b.distance);
  }

  /** Two-bone IK in the sagittal plane: hips on the seat, feet on the floor. */
  _solveSeatedLegs(pose, out = this._target) {
    const seat = this.seatHeight;
    const hipJointY = SEAT_OFFSET - 0.05;
    const targetY = -seat + ANKLE - hipJointY; // relative to hip joint
    let forward = pose.seatDepth ?? 0.45;
    forward = THREE.MathUtils.clamp(forward + (0.42 - seat) * 1.2, 0.3, 0.85);
    const { thigh: L1, shin: L2 } = this.legs;
    const d = Math.min(Math.hypot(forward, targetY), L1 + L2 - 0.001);
    const phi = Math.atan2(forward, -targetY); // angle from straight down, forward positive
    const cosA = (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d);
    const cosB = (L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2);
    const alpha = Math.acos(THREE.MathUtils.clamp(cosA, -1, 1));
    const beta = Math.acos(THREE.MathUtils.clamp(cosB, -1, 1));
    const thigh = -(phi + alpha);
    const knee = Math.PI - beta;
    const euler = new THREE.Euler(0, 0, 0, EULER_ORDER);
    for (const [s, splay] of [['l', 1], ['r', -1]]) {
      euler.set(thigh, 0, splay * 5 * DEG, EULER_ORDER);
      out[`${s}Thigh`].setFromEuler(euler);
      euler.set(knee, 0, 0, EULER_ORDER);
      out[`${s}Shin`].setFromEuler(euler);
      euler.set(-(thigh + knee), 0, 0, EULER_ORDER);
      out[`${s}Foot`].setFromEuler(euler);
    }
  }

  _writeJoints() {
    // The last word on limits: whatever turned a joint (also half way between two poses), it is shown inside its range.
    const limits = WireframeHumanoid.limitsOn ? this.limits : null;
    for (const name in this._current) {
      if (limits) this._clampHard(name, this._current[name], limits[name]);
      this.joints[name].quaternion.copy(this._current[name]);
    }
    this.joints.hips.position.y = this._hipsY;
    this._applyOffset(this._tmpB.copy(this._offset).multiplyScalar(this.scale));
  }

  /** Shift the visible body (metres, root space). GlbHumanoid moves its model too. */
  _applyOffset(v) { this.figure.position.copy(v); }

  // ------------------------------------------------------- limb dragging --
  get heldJoints() { return Object.keys(this._held); }
  static limbLabel(end) { return GRAB[end]?.label ?? FINE_LABELS[end] ?? (end?.startsWith?.('x:') ? `"${end.slice(2)}" bone` : end); }
  static get grabJoints() { return GRAB_JOINTS; }
  /** The joints of a hand's / foot's limb: { root, mid, flex }. */
  static limb(end) { return LIMBS[end]; }

  /** World position of a skeleton joint as the user sees it (GlbHumanoid: the model's bone). */
  _jointWorld(name, target = new THREE.Vector3()) {
    return this.joints[name].getWorldPosition(target);
  }

  /** World position of a grab point as the user sees it. */
  grabJointWorld(joint, target = new THREE.Vector3()) {
    if (this.fineRig?.has(joint)) return this.fineRig.pointWorld(joint, this.fineValues(), target);
    if (joint === 'chest') {
      // Between the shoulders and the waist, where you'd push someone's chest.
      return this._jointWorld('spine', target).lerp(this._jointWorld('neck', this._tmpB), 0.6);
    }
    if (joint === 'head') {
      // The middle of the head: as far past the head joint as the neck is long.
      const neck = this._jointWorld('neck', this._tmpB);
      return this._jointWorld('head', target).multiplyScalar(2).sub(neck);
    }
    return this._jointWorld(joint, target);
  }

  /** The grab point closest to a world point, within maxDistance metres. */
  nearestGrabJoint(point, maxDistance, { ray = false } = {}) {
    let best = null;
    const p = new THREE.Vector3();
    for (const joint of GRAB_JOINTS) {
      if (ray && GRAB[joint].ray === false) continue;
      if (this._drags.has(joint)) continue; // already in the other hand: a second grip takes another joint
      const distance = this.grabJointWorld(joint, p).distanceTo(point);
      if (distance <= maxDistance && (!best || distance < best.distance)) best = { joint, distance };
    }
    return best;
  }

  /**
   * Start moving a grab point. controllerQuaternion (world) lets hands, feet
   * and the head turn with the controller.
   */
  startLimbDrag(end, controllerQuaternion) {
    this._pinAnchored();
    this._refreshPins();
    this._takeDragBase();
    this._keepFit();
    if (this.hasExtraJoint?.(end)) {
      this._drags.set(end, { end, target: this.grabJointWorld(end), extra: true });
      return;
    }
    if (this.fineRig?.has(end)) {
      const target = this.grabJointWorld(end);
      this._drags.set(end, { end, target, fine: this.fineRig.startDrag(end, this.fineValues(), target) });
      return;
    }
    const spec = GRAB[end];
    if (!spec) return;
    if (spec.swing === 'neck') {
      // Freeze the head where it is looking now; it no longer follows you.
      this._held.neck = this.joints.neck.quaternion.clone();
      this._held.head = this.joints.head.quaternion.clone();
      this._current.neck.copy(this._held.neck);
    }
    const turn = spec.twist && controllerQuaternion ? {
      joint: spec.twist,
      start: controllerQuaternion.clone(),
      now: controllerQuaternion.clone(),
      world: this.joints[spec.twist].getWorldQuaternion(new THREE.Quaternion())
    } : null;
    const target = this.grabJointWorld(end);
    const move = spec.move ? { offset: this._offset.clone(), last: this._offset.clone(), step: HIPS_STEP, from: this.root.worldToLocal(target.clone()) } : null;
    // A hand whose fingertips are anchored goes in small steps, no further than they reach (_pinFingers).
    const tips = spec.ik && this._tipsHeld(end) ? { last: target.clone(), step: TIP_STEP, fits: { error: this._tipError(end), turns: [LIMBS[end].root, LIMBS[end].mid, end].map(name => this._current[name].clone()) } } : null;
    this._drags.set(end, { end, target, turn, move, tips });
  }

  /** Where the dragged point should be, in world space (and how the controller is turned). */
  dragLimb(worldTarget, controllerQuaternion, end = this._drags.keys().next().value) {
    const drag = this._drags.get(end);
    if (!drag) return;
    drag.target.copy(worldTarget);
    if (controllerQuaternion && drag.turn) drag.turn.now.copy(controllerQuaternion);
  }

  /** Let go of one grab point (or all of them). An anchored one stays where it was let go. */
  endLimbDrag(end) {
    const ended = end ? [end].filter(e => this._drags.has(e)) : [...this._drags.keys()];
    for (const joint of ended) this._drags.delete(joint);
    if (!this._drags.size) this._anchorStop = false;
    if (!this._drags.size && this._playsFrames) this._clearPins(); // playing: the keyframes' anchors again
    else for (const joint of ended) if (this.isAnchored(joint)) this._pinSpot(joint);
    this._takeDragBase();
  }

  /** How the spine / pelvis were when a drag started: what they ease back to when the anchors no longer bend them. */
  _takeDragBase() {
    this._swung.clear();
    this._fits = null;
    this._dragBase = { spine: this._current.spine.clone(), hips: this._current.hips.clone() };
  }

  // -------------------------------------------------------------- anchors --
  isAnchored(joint) { return this.anchors.has(joint); }
  get _anchorsChanged() { return this.anchors.size !== DEFAULT_ANCHORS.length || DEFAULT_ANCHORS.some(j => !this.anchors.has(j)); }
  /** Whether this joint / dot can be anchored (GlbHumanoid adds fingertips, face and other bones). */
  canAnchor(joint) { return ANCHORABLE.includes(joint); }
  /** Something besides the hips is anchored: the body can't simply be carried off. */
  get isTied() { return [...this.anchors].some(joint => joint !== 'hips'); }
  get _playsFrames() { return !!this.pose?.frames?.length; }

  /** Anchor / un-anchor a joint. Returns the new state, or null if it can't be anchored. */
  toggleAnchor(joint) {
    if (!this.canAnchor(joint)) return null;
    const on = !this.anchors.has(joint);
    if (on) this.anchors.add(joint);
    else { this.anchors.delete(joint); this._pins.delete(joint); this._spots.delete(joint); }
    // It stops here from now on (while a pose is still moving in: once it has).
    if (on && !this._drags.has(joint) && (this._drags.size || (this._pinWait >= PIN_SETTLE && !this._playsFrames))) this._pinSpot(joint);
    return on;
  }

  /** spots: { joint: { p, q } } where they stay (else where they are once the pose has settled). */
  setAnchors(list, spots = null) {
    this.anchors = new Set((list ?? DEFAULT_ANCHORS).filter(joint => this.canAnchor(joint)));
    this._pins.clear();
    this._spots.clear();
    for (const joint of this.anchors) if (spots?.[joint]?.p) this._spots.set(joint, structuredClone(spots[joint]));
  }

  /** Where the joints held this frame are (root space, figure units). */
  _visibleSpots() {
    return Object.fromEntries([...this._pins].map(([joint, { point }]) => [joint, this.root.worldToLocal(point.clone()).divideScalar(this.scale).toArray()]));
  }

  /** Anchors and their spots, for a keyframe ({ hips: true, lFoot: { p, q } }); null with only the usual hips. */
  captureAnchors() {
    if (!this._anchorsChanged) return null;
    return Object.fromEntries([...this.anchors].map(joint => [joint, joint === 'hips' ? true : structuredClone(this._spots.get(joint) ?? this.trackSpotFor(joint))]));
  }

  _clearPins() { this._pins.clear(); this._spots.clear(); this._stayed.clear(); this._pinWait = 0; }

  _pinHere(end) {
    const joint = end === 'chest' ? 'spine' : end;
    // A fingertip's: the way its hand faces.
    const turn = this.joints[joint] ? joint : this.fineRig?.fingers[joint] ? `${joint[0]}Hand` : null;
    return { point: this.grabJointWorld(end), quaternion: turn && this._jointWorldQuaternion(turn) };
  }

  /** An anchored joint's spot is where it is now. */
  _pinSpot(joint) {
    const spot = this.trackSpotFor(joint);
    if (!spot) return;
    this._spots.set(joint, spot);
    this._pins.set(joint, this._spotWorld(spot));
  }

  _jointWorldQuaternion(name) { return this.joints[name].getWorldQuaternion(new THREE.Quaternion()); }

  /** Anchored joints without a spot yet stay where they are now. */
  _pinAnchored() {
    for (const joint of this.anchors) if (joint !== 'hips' && !this._drags.has(joint) && !this._spots.has(joint)) this._pinSpot(joint);
  }

  /** Where the anchored joints belong this frame. */
  _refreshPins() {
    this._pins.clear();
    if (this._playsFrames && !this._drags.size) { this._spots.clear(); this._framePins(); return; }
    const ramp = this._drags.size ? 1 : Math.min(1, this._pinWait / PIN_RAMP);
    for (const [joint, spot] of this._spots) {
      const pin = (this._trackEdit && this._trackSpot(this._trackEdit, joint)) || this._spotWorld(spot);
      pin.weight = this._stayed.has(joint) ? 1 : ramp;
      this._pins.set(joint, pin);
    }
  }

  /**
   * Playing: joints anchored in both keyframes stay on their spot (or go
   * straight from one spot to the next); anchored in one only, the anchor
   * lets go just after it / takes hold just before it. An item track has its
   * own anchors, the same all through.
   */
  _framePins() {
    const track = this.pose.track;
    if (track) {
      for (const joint of track.anchors ?? []) {
        const spot = joint !== 'hips' && this.canAnchor(joint) && this._trackSpot(track, joint);
        if (spot) this._pins.set(joint, spot);
      }
      return;
    }
    const { a, b, t } = this._frameBlend(this.pose, this._clock);
    const from = a.anchors ?? {}, to = b.anchors ?? {};
    for (const joint of new Set([...Object.keys(from), ...Object.keys(to)])) {
      const sa = from[joint], sb = to[joint];
      if (!(sa ?? sb)?.p || !this.canAnchor(joint)) continue;
      const weight = sa && sb ? 1 : sa ? 1 - t / PIN_FADE : 1 - (1 - t) / PIN_FADE;
      if (weight <= 0) continue;
      const pin = this._spotWorld(sa ?? sb);
      if (sa && sb && a !== b) {
        const end = this._spotWorld(sb);
        pin.point.lerp(end.point, t);
        if (pin.quaternion && end.quaternion) pin.quaternion.slerp(end.quaternion, t);
      }
      pin.weight = weight;
      this._pins.set(joint, pin);
    }
  }

  /** How far (world metres, and which way) a target lies beyond what the limb can reach from where the body is now. */
  _overReach(end, worldTarget, k = 0.98) {
    const { root } = LIMBS[end];
    const rootJ = this.joints[root], midJ = this.joints[LIMBS[end].mid], endJ = this.joints[end];
    const from = rootJ.getWorldPosition(new THREE.Vector3());
    const to = this._driverTarget(end, worldTarget).sub(from);
    const scale = rootJ.getWorldScale(new THREE.Vector3()).x;
    const reach = (midJ.position.length() + endJ.position.length()) * scale * k;
    const length = to.length();
    return length > reach ? to.multiplyScalar((length - reach) / length) : null;
  }

  /**
   * Un-anchored hips: a hand / foot dragged further than it reaches pulls the
   * body after it; then anchored hands / feet pull it back until they reach
   * their spots again (they win), so e.g. with one foot planted the hips come
   * forward and down over it.
   */
  _pullBody(end, worldTarget) {
    const shift = this._overReach(end, worldTarget);
    if (!shift) return;
    this._shiftBody(shift);
    this._pinsPullBack();
  }

  /** After the body moved: anchored hands / feet pull it back until they reach their spots again. */
  _pinsPullBack(skip = null) {
    for (let i = 0; i < 4; i++) {
      let moved = false;
      for (const [pin, { point }] of this._pins) {
        if (!LIMBS[pin] || pin === skip) continue;
        const back = this._overReach(pin, point);
        if (back && back.length() > 0.002) { this._shiftBody(back); moved = true; }
      }
      if (!moved) break;
    }
    this._heldOffset = this._offset.clone();
  }

  /**
   * Hips free, knee / elbow of an anchored foot / hand dragged: the knee goes
   * where it can round the planted foot (shin length) and the body follows it,
   * so dragging a knee down kneels instead of fighting a straight leg.
   */
  _pullBodyByMid(end, worldTarget) {
    const foot = this._pins.get(end).point;
    const knee = this._jointWorld(LIMBS[end].mid, new THREE.Vector3());
    const shin = knee.distanceTo(this.grabJointWorld(end, new THREE.Vector3()));
    const dir = worldTarget.clone().sub(foot);
    if (dir.lengthSq() < 1e-8 || shin < 1e-4) return;
    const want = foot.clone().addScaledVector(dir.normalize(), shin);
    const shift = want.sub(knee).multiplyScalar(0.5);
    if (shift.length() < 0.001) return;
    this._shiftBody(shift);
    this._pinsPullBack();
    this._solvePins();
  }

  /** Move the body (hips and everything on them) by a world-space vector. */
  _shiftBody(worldVector) {
    const origin = this.root.getWorldPosition(new THREE.Vector3());
    const local = this.root.worldToLocal(origin.clone().add(worldVector)).sub(this.root.worldToLocal(origin.clone()));
    this._offset.addScaledVector(local, 1 / this.scale);
    this._writeJoints();
  }

  /** Anchored joint held at its spot (not while that joint itself is being moved). */
  _pinned(joint) { return this._pins.has(joint) && !this._drags.has(joint); }

  /** Put anchored joints on their spots from where the body is now: chest, head, then elbows / knees and hands / feet. */
  _solvePins() {
    if (!this._pins.size) return;
    if (this._pinned('chest')) { this._swingNow('spine', 'chest', this._pins.get('chest').point); this._bodyMoved(); }
    if (this._pinned('head')) {
      const { point, quaternion } = this._pins.get('head');
      this._swingNow('neck', 'head', point);
      this._holdWorld('head', quaternion);
    }
    for (const end of Object.keys(LIMBS)) {
      const mid = MID_OF(end);
      if (this._drags.has(mid)) continue; // solved with that drag
      if (this._pinned(mid)) {
        if (this._pinned(end)) {
          this._hingeTo(end, this._pins.get(mid).point, this._pins.get(end).point);
          this._holdWorld(end, this._pins.get(end).quaternion);
        } else this._swingNow(LIMBS[end].root, mid, this._pins.get(mid).point);
      } else if (this._pinned(end)) this._solvePin(end);
    }
    this._writeJoints();
  }

  /** One anchored joint again, after the body moved. */
  _resolvePin(joint) {
    const limb = Object.entries(LIMBS).find(([end, { mid }]) => end === joint || mid === joint);
    if (joint === 'head') this._swingNow('neck', 'head', this._pins.get('head').point);
    else if (limb && this._pinned(limb[1].mid)) this._swingNow(limb[1].root, limb[1].mid, this._pins.get(limb[1].mid).point);
    else if (limb && joint === limb[0] && !this._drags.has(limb[1].mid)) return this._solvePin(joint);
    this._bodyMoved();
  }

  /**
   * Hold an anchored hand / foot at its pin. The elbow / knee bends towards
   * poleWorld if given, else keeps bending the way it does now (so a knee you
   * moved doesn't snap back to straight ahead while another joint is moved).
   */
  _solvePin(end, poleWorld = null) {
    const { point, quaternion } = this._pins.get(end);
    this._limbTo(end, point, quaternion, poleWorld);
  }

  /**
   * IK the visible hand / foot onto a point. A rigged model's limbs have other
   * proportions than the driver's, so what is left over is aimed off next time.
   */
  _limbTo(end, point, quaternion, poleWorld = null) {
    const learnt = this._aimOff[end] ??= new THREE.Vector3(); // (last time's is a good first guess)
    const aim = point.clone().add(learnt);
    for (let i = 0; i < 4; i++) {
      const pole = poleWorld ?? this._currentPole(end);
      if (poleWorld) this._solveLimb(end, aim, pole); else this._solveLimbToSpot(end, aim, pole);
      this._bodyMoved();
      const miss = point.clone().sub(this.grabJointWorld(end, new THREE.Vector3()));
      if (miss.length() < 0.5 * PIN_TOLERANCE * this.scale) { learnt.copy(aim).sub(point).clampLength(0, 0.05 * this.scale); break; }
      if (this._overReach(end, point, 1)) { learnt.set(0, 0, 0); break; }
      aim.add(miss);
    }
    if (quaternion) this._holdWorld(end, quaternion);
    this._bodyMoved();
  }

  /**
   * Keep every anchored joint on its spot: the limbs take up what they can;
   * what is left (out of reach, past a joint limit, a knee's fixed distance
   * from the hip) the body gives, a few rounds until they all fit. The body
   * so stops where its anchors let it go no further.
   */
  _holdPins() {
    if (!this._pins.size) return;
    const tolerance = PIN_TOLERANCE * this.scale;
    const fading = [...this._pins].filter(([, pin]) => pin.weight < 1);
    if (fading.length) {
      this._bodyMoved();
      for (const [joint, pin] of fading) {
        const now = this._pinHere(joint), w = THREE.MathUtils.smoothstep(pin.weight, 0, 1);
        pin.point.lerpVectors(now.point, pin.point, w);
        if (pin.quaternion && now.quaternion) pin.quaternion.copy(now.quaternion.slerp(pin.quaternion, w));
        pin.weight = 1;
      }
    }
    {
      const rounds = this._drags.size ? 8 : 5;
      const started = performance.now();
      for (let i = 0; i < rounds && (i < 2 || performance.now() - started < HOLD_MS); i++) {
        this._solvePins();
        this._bodyMoved();
        let gave = false;
        for (const joint of this._pins.keys()) {
          if (!GRAB[joint] || !this._pinned(joint)) continue;
          const { point } = this._pins.get(joint);
          if (gave) this._resolvePin(joint); // the body has moved since: what is it short of from here?
          const left = this._drags.has(MID_OF(joint)) ? this._overReach(joint, point, 1) : point.clone().sub(this.grabJointWorld(joint, new THREE.Vector3()));
          if (left && left.length() > tolerance && this._giveBody(joint, left)) gave = true;
        }
        for (const [hand, left] of this._pinFingers()) if (left.length() > tolerance && this._giveBody(hand, left)) gave = true;
        if (!gave) return;
      }
      this._solvePins();
      this._pinFingers();
    }
  }

  /** The most any anchored body joint (not being moved) is off its spot, m. */
  _pinError() {
    let worst = 0;
    const p = new THREE.Vector3();
    for (const [joint, { point }] of this._pins) {
      if (GRAB[joint] && this._pinned(joint) && !this._drags.has(MID_OF(joint))) worst = Math.max(worst, this.grabJointWorld(joint, p).distanceTo(point));
    }
    for (const hand of ['lHand', 'rHand']) if (!this._drags.has(hand) && this._tipsHeld(hand)) worst = Math.max(worst, this._tipError(hand));
    return worst;
  }

  /**
   * Moving the body: if no way was found to keep every anchored joint on its
   * spot, the body stays as it last did (and tries a smaller step next frame),
   * so nothing anchored is ever dragged along.
   */
  _keepFit() {
    if (!this._pins.size) return; // (fits.error: the least so far, so it can't creep up frame by frame)
    const error = this._pinError(), hips = this._drags.get('hips')?.move;
    const fits = this._fits;
    if (fits && error > Math.max(3 * PIN_TOLERANCE * this.scale, fits.error + 0.0005)) {
      this._held = { ...fits.held };
      for (const name in fits.current) {
        this._current[name].copy(fits.current[name]);
        this._target[name].copy(fits.current[name]);
      }
      this._offset.copy(fits.offset);
      this._heldOffset = this._offset.clone();
      this._writeJoints();
      this._bodyMoved();
      if (hips) hips.step = Math.max(0.002, hips.step / 2);
      this._anchorStop = true;
      return;
    }
    if (hips) hips.step = Math.min(HIPS_STEP, hips.step * 1.5);
    this._fits = { error: Math.min(error, fits?.error ?? error), held: { ...this._held }, offset: this._offset.clone(), current: Object.fromEntries(Object.entries(this._current).map(([name, q]) => [name, q.clone()])) };
  }

  /** GlbHumanoid: are fingertips of this hand anchored / how far the worst is off its spot. */
  _tipsHeld() { return false; }
  _tipError() { return 0; }

  /** Moving a hand by the wrist with fingertips anchored: it stops where they can't stay on their spots (as _keepFit). */
  _keepTips({ end, tips }) {
    const error = this._tipError(end), names = [LIMBS[end].root, LIMBS[end].mid, end];
    if (error > Math.max(4 * PIN_TOLERANCE * this.scale, tips.fits.error + 0.0005)) {
      names.forEach((name, i) => this._hold(name, tips.fits.turns[i].clone()));
      this._writeJoints();
      this._bodyMoved();
      tips.step = Math.max(0.001, tips.step / 2);
      this._anchorStop = true;
    } else {
      tips.step = Math.min(TIP_STEP, tips.step * 1.5);
      tips.fits = { error: Math.min(error, tips.fits.error), turns: names.map(name => this._current[name].clone()) };
    }
    tips.last = this.grabJointWorld(end, new THREE.Vector3());
  }

  /** GlbHumanoid: hands brought to their anchored fingertips; [[hand, what it still lacks]]. */
  _pinFingers() { return []; }

  /**
   * An anchored joint falls short by `left` (world): for arms and head the
   * spine bends that way, then the pelvis tips (hips free or being moved),
   * then the body moves. False if nothing could give.
   */
  _giveBody(joint, left) {
    const rest = left.clone();
    const asked = rest.length();
    const free = !this.anchors.has('hips') || this._drags.has('hips') || (this._playsFrames && !this._drags.size);
    const limb = Object.entries(LIMBS).find(([end, { mid }]) => end === joint || mid === joint);
    const arm = limb?.[0].endsWith('Hand');
    if ((arm || joint === 'head') && !this._pinned('chest')) {
      const at = () => arm ? this._jointWorld(limb[1].root, new THREE.Vector3()) : this.grabJointWorld('head', new THREE.Vector3());
      for (const pivot of free ? ['spine', 'hips'] : ['spine']) {
        const before = at();
        this._swingPoint(pivot, before, before.clone().add(rest));
        this._writeJoints();
        this._bodyMoved();
        this._swung.add(pivot);
        rest.sub(at().sub(before));
        // Most of it gone: look again from there (the arm may take up the rest) before the body gives way.
        if (rest.length() < 0.5 * asked) return true;
      }
    }
    if (this._drags.size) this._anchorStop = true;
    if (!free) return rest.length() < 0.95 * asked;
    if (this._drags.size) {
      this._shiftBody(rest);
      this._heldOffset = this._offset.clone();
    } else this._trackShiftBody(rest);
    this._bodyMoved();
    return true;
  }

  /** Nothing being dragged: anchored joints still hold (breathing, playing). Worked out again each frame, never kept. */
  _holdStill() {
    if (!this._pins.size || this._drags.size || this.hidden) return;
    const keep = this._held, hits = this._limitHits;
    this._held = { ...keep };
    this._limitHits = new Map();
    try { this._holdPins(); } finally { this._held = keep; this._limitHits = hits; }
    this._writeJoints();
  }

  _swingNow(pivot, end, target) { this._solveSwing(pivot, end, target); this._writeJoints(); }
  /** Turn a joint to a world orientation (kept like a hand-placed joint). */
  _holdWorld(name, quaternion) {
    this.joints[name].parent.updateWorldMatrix(true, false);
    const parentQ = this.joints[name].parent.getWorldQuaternion(new THREE.Quaternion());
    this._hold(name, parentQ.invert().multiply(quaternion));
    this._writeJoints();
  }
  /** Where the elbow / knee is now, as a pole for IK; null (default bend) when the limb is nearly straight. */
  _currentPole(end) {
    const { root, mid } = LIMBS[end];
    const a = this._jointWorld(root, new THREE.Vector3()), m = this._jointWorld(mid, new THREE.Vector3());
    const e = this._jointWorld(end, new THREE.Vector3());
    const axis = e.clone().sub(a);
    const length = axis.length();
    if (length < 1e-4) return null;
    axis.divideScalar(length);
    const off = m.clone().sub(a);
    off.addScaledVector(axis, -off.dot(axis));
    if (off.length() < 0.02 * length) return null;
    return m;
  }
  /** The anchored (pinned) hand / foot whose elbow / knee this is, if any. */
  _pinnedLimbOf(mid) {
    return Object.keys(LIMBS).find(end => LIMBS[end].mid === mid && this._pinned(end)) ?? null;
  }

  get dragging() { return [...this._drags.keys()]; }

  /** Hide in the room (and from rays, tags and joint dots) without removing. */
  setHidden(hidden) {
    this.hidden = !!hidden;
    this.root.visible = !this.hidden;
    if (this.hidden) { this._drags.clear(); this._pins.clear(); this._anchorStop = false; }
  }

  /** Everything moved by hand (joints, body, fingers, bones, items, anchors, place): for undo. */
  snapshot() {
    const state = this.serialize();
    delete state.style;
    const held = this._trackHeld && { p: this._trackHeld.p.clone(), q: this._trackHeld.q.clone() };
    return { state, preview: this._preview, itemsByHand: this._itemsByHand, trackHeld: held };
  }

  /** Put back a snapshot() (and its pose, if a drop changed it, e.g. sat down on a seat). */
  restoreSnapshot({ state, preview, itemsByHand, trackHeld }) {
    if (preview !== this._preview) this.previewPose(preview);
    else if (!preview && state.pose !== this.poseKey) this.setPose(state.pose, true);
    this._drags.clear();
    this._clearPins();
    this._pinWait = PIN_SETTLE;
    this.setHeld(state.held, state.offset, state.fine, state.extra, state.move);
    this.setItems(state.items ?? {}, itemsByHand);
    this.setAnchors(state.anchors, state.spots);
    this.root.position.fromArray(state.position);
    this.root.rotation.y = state.yaw;
    this._trackHeld = trackHeld ? { p: trackHeld.p.clone(), q: trackHeld.q.clone() } : null;
    return true;
  }

  /** Restore limbs left in place (from a saved layout). */
  setHeld(held, offset, fine, extra, move) {
    this._heldFine = fine ? structuredClone(fine) : {};
    this._heldExtra = extra ? structuredClone(extra) : {};
    this._heldMove = move ? structuredClone(move) : {};
    this._heldOffset = offset ? new THREE.Vector3().fromArray(offset) : null;
    if (this._heldOffset) this._offset.copy(this._heldOffset);
    this._held = {};
    for (const [name, q] of Object.entries(held ?? {})) {
      if (!this._current[name]) continue;
      this._held[name] = new THREE.Quaternion().fromArray(q);
      this._current[name].copy(this._held[name]);
    }
  }

  /**
   * Map a target for the visible hand / foot onto the driver skeleton. The
   * wireframe is what you see, so nothing to do; GlbHumanoid scales between
   * its model's limb lengths and the driver's.
   */
  _driverTarget(end, worldTarget) { return worldTarget.clone(); }

  /** Move the dragged point: IK for hands/feet, a swing for the rest, then the controller's twist. */
  _solveDrags() {
    this._limitHits.clear();
    this._anchorStop = false;
    // A trunk the anchors bent eases back to how it was; they bend it again as far as they still must.
    for (const name of this._swung) {
      const q = this._current[name].clone().slerp(this._dragBase[name], 0.08);
      this._held[name] = q;
      this._target[name].copy(q);
      this._current[name].copy(q);
    }
    if (this._swung.size) this._writeJoints();
    // Only with anchors: else the model still stands as last shown (head turned to you), which is what is being gripped.
    const held = this._pins.size > 0;
    if (held) this._bodyMoved();
    // Body first (hips, chest, head), then arms and legs, so two controllers
    // can hold e.g. the hips and a hand, or both hands, at once.
    const rank = end => !GRAB[end] ? 5 : GRAB[end].move ? 0 : end === 'chest' ? 1 : end === 'head' ? 2 : GRAB[end].ik ? 4 : 3;
    const order = [...this._drags.values()].sort((a, b) => rank(a.end) - rank(b.end));
    // Body first; then, with the hips un-anchored, a stretched hand / foot pulls the body;
    // then anchored joints go back on their spots, holding the body back; then the limbs being moved.
    const body = order.filter(drag => rank(drag.end) <= 2), limbs = order.filter(drag => rank(drag.end) > 2);
    for (const drag of body) this._solveDrag(drag);
    if (!this.anchors.has('hips') && !this._drags.has('hips')) {
      for (const drag of limbs) if (!drag.fine && GRAB[drag.end]?.ik) this._pullBody(drag.end, drag.target);
    }
    this._holdPins();
    if (body.length) this._keepFit();
    if (held && this._lookNow && limbs.some(drag => drag.extra || drag.fine)) { this._lookNow(); this._bodyMoved(); } // hair, eyes…: on the head as shown
    for (const drag of limbs) {
      // Elbow / knee of an anchored hand / foot: the hand stays, the elbow / knee swings round towards the controller.
      const pinned = this._pinnedLimbOf(drag.end);
      if (pinned) {
        if (!this.anchors.has('hips') && !this._drags.has('hips')) this._pullBodyByMid(pinned, drag.target);
        this._solvePin(pinned, drag.target);
        this._writeJoints();
        continue;
      }
      // Hand / foot whose elbow / knee is anchored: the forearm / shin swings round the elbow / knee.
      const mid = !drag.fine && !drag.extra && GRAB[drag.end]?.ik ? MID_OF(drag.end) : null;
      if (mid && this._pinned(mid)) {
        this._hingeTo(drag.end, this._pins.get(mid).point, drag.target);
        if (drag.turn) this._holdWorld(drag.turn.joint, drag.turn.now.clone().multiply(drag.turn.start.clone().invert()).multiply(drag.turn.world));
        this._writeJoints();
        continue;
      }
      this._solveDrag(drag);
    }
    this._writeJoints(); // (the look is put on again after this)
    if (held) this._bodyMoved();
    if (held && limbs.length) this._pinFingers();
    for (const drag of limbs) if (drag.tips) this._keepTips(drag);
    const hips = this._drags.get('hips');
    if (hips?.move) hips.move.last = this._offset.clone();
  }

  _solveDrag(drag) {
    if (drag.extra) return this._solveExtra(drag);
    const { end, target, turn } = drag;
    if (drag.fine) {
      const value = this.fineRig.solve(end, target, drag.fine, this.fineValues());
      if (value) this._heldFine[end] = value;
      return;
    }
    const spec = GRAB[end];
    if (drag.tips) this._solveLimb(end, target.clone().sub(drag.tips.last).clampLength(0, drag.tips.step).add(drag.tips.last));
    else if (spec.ik) this._solveLimb(end, target);
    else if (spec.move) {
      // offset = offset at grab + how far the controller moved, in the companion's own space
      const moved = this.root.worldToLocal(target.clone()).sub(drag.move.from).divideScalar(this.scale);
      const want = drag.move.offset.clone().add(moved);
      // Anchored: on from where the anchors held it last frame, so it slides along how far they reach.
      if (this._pins.size) want.sub(drag.move.last).clampLength(0, drag.move.step).add(drag.move.last);
      this._heldOffset = want;
      this._offset.copy(this._heldOffset);
    } else this._solveSwing(spec.swing, end, target);
    if (turn) {
      // world = (controller now · controller at grab⁻¹) · joint at grab
      const world = turn.now.clone().multiply(turn.start.clone().invert()).multiply(turn.world);
      const parentQ = this.joints[turn.joint].parent.getWorldQuaternion(new THREE.Quaternion());
      this._hold(turn.joint, parentQ.invert().multiply(world));
    }
    this._writeJoints();
  }

  _hold(name, q) {
    q = this._limit(name, q);
    this._held[name] = q;
    this._target[name].copy(q);
    this._current[name].copy(q);
  }

  /**
   * Turn joint `pivot` so the grab point `end` points at the target, as seen
   * on the visible body. Works from the visible positions, so it fits rigged
   * models whose bones are longer or shorter than the driver's.
   */
  _solveSwing(pivot, end, worldTarget) {
    this._swingPoint(pivot, this.grabJointWorld(end, new THREE.Vector3()), worldTarget);
  }

  /** Turn joint `pivot` so a world point it carries (nowWorld) heads for wantWorld. */
  _swingPoint(pivot, nowWorld, wantWorld) {
    const from = this._jointWorld(pivot, new THREE.Vector3());
    const now = nowWorld.clone().sub(from);
    const want = wantWorld.clone().sub(from);
    if (now.lengthSq() < 1e-8 || want.lengthSq() < 1e-8) return;
    const delta = new THREE.Quaternion().setFromUnitVectors(now.normalize(), want.normalize());
    const joint = this.joints[pivot];
    const parentQ = joint.parent.getWorldQuaternion(new THREE.Quaternion());
    // local' = parent⁻¹ · delta · parent · local
    const q = parentQ.clone().invert().multiply(delta).multiply(parentQ).multiply(this._current[pivot]);
    this._hold(pivot, q.normalize());
  }

  /** Two-bone IK: the hand / foot to worldTarget; the elbow / knee bends towards poleWorld if given, else the limb's usual way. */
  _solveLimb(end, worldTarget, poleWorld = null) {
    const { root, mid, pole } = LIMBS[end];
    const rootJ = this.joints[root], midJ = this.joints[mid], endJ = this.joints[end];
    rootJ.parent.updateWorldMatrix(true, false);
    const local = rootJ.parent.worldToLocal(this._driverTarget(end, worldTarget)).sub(rootJ.position);
    const L1 = midJ.position.length(), L2 = endJ.position.length();
    const length = local.length();
    if (length < 1e-4) return;
    const d = THREE.MathUtils.clamp(length, Math.abs(L1 - L2) + 1e-3, L1 + L2 - 1e-3);
    const u = local.divideScalar(length);
    const w = poleWorld
      ? rootJ.parent.worldToLocal(this._driverTarget(end, poleWorld.clone())).sub(rootJ.position).normalize()
      : new THREE.Vector3().fromArray(pole).normalize();
    w.addScaledVector(u, -w.dot(u));
    if (w.lengthSq() < 1e-6) w.set(0, 0, 1).addScaledVector(u, -u.z);
    w.normalize();
    const a = Math.acos(THREE.MathUtils.clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1));
    const upper = u.clone().multiplyScalar(Math.cos(a)).addScaledVector(w, Math.sin(a));
    const lower = u.clone().multiplyScalar(d).addScaledVector(upper, -L1).normalize();
    this._hingeLimb(end, upper, lower, w.negate());
    this._writeJoints();
  }

  /**
   * Shoulder / hip and elbow / knee from the directions of the upper and lower
   * bone (in the shoulder / hip's parent space). The elbow / knee bends only
   * as a hinge, about its own X axis (so its limits mean bend / straighten);
   * the shoulder / hip twists to aim it. bendDir: which way a straight limb
   * would bend (else the way it bends now).
   */
  _hingeLimb(end, upper, lower, bendDir = null) {
    const { root, mid, flex } = LIMBS[end];
    const turns = hingeTurns(upper, lower, flex, bendDir ?? new THREE.Vector3(0, 0, -flex).applyQuaternion(this._current[root]));
    this._hold(root, turns.root);
    this._hold(mid, turns.mid);
  }

  /** Elbow / knee to midPoint and hand / foot towards endPoint (world, visible body): a hinge round the elbow / knee. */
  _hingeTo(end, midPoint, endPoint) {
    const { root } = LIMBS[end];
    const toParent = this.joints[root].parent.getWorldQuaternion(new THREE.Quaternion()).invert();
    const from = this._jointWorld(root, new THREE.Vector3());
    const upper = midPoint.clone().sub(from).applyQuaternion(toParent);
    const lower = endPoint.clone().sub(midPoint).applyQuaternion(toParent);
    if (upper.lengthSq() < 1e-10 || lower.lengthSq() < 1e-10) return;
    this._hingeLimb(end, upper.normalize(), lower.normalize());
    this._writeJoints();
  }

  // ----------------------------------------------------------- per frame --
  update(delta, viewerPosition) {
    this._clock += delta;
    this._applyPoseTargets(this._clock);
    const blend = 1 - Math.exp(-9 * delta);
    for (const name in this._current) this._current[name].slerp(this._target[name], blend);
    this._hipsY = THREE.MathUtils.lerp(this._hipsY, this._targetHipsY(), blend);
    // Last frame's pull by the item track goes; it is worked out again below.
    if (this._trackShift) { this._offset.sub(this._trackShift); this._trackShift.set(0, 0, 0); }
    this._offset.lerp(this._targetOffset(), blend);
    this._writeJoints();
    this._pinWait += delta;
    this._limbEnds.clear();
    this._tracked = false;
    this._refreshPins();
    // A head placed by hand (or anchored) stays put instead of following you.
    const looks = viewerPosition && this.lookAtUser && !this._held.neck && !this._pins.has('head') && !this._trackHoldsHead();
    this._lookNow = looks ? () => this._lookAt(viewerPosition, 0) : null;
    if (this._drags.size) this._solveDrags();
    this._solveTrack();
    if (!this._tracked) {
      this._holdStill();
      for (const [joint, { point }] of this._pins) if (LIMBS[joint] && this._pinned(joint)) this._limbEnds.set(joint, point);
    }
    this._applyBlink(this._blinkAmount(delta));
    if (this._torso) this._torso.scale.z = 0.75 * this.build * (1 + 0.06 * this.breathAmount);
    if (looks && !this._held.neck) this._lookAt(viewerPosition, delta);
    this._updateHitProxy();
    this._updateAccessories(this._clock);
    this.itemRig.sync(this.currentItems());
    this._syncTrackItem();
    this._settlePins();
    if (this.selected) {
      const pulse = 0.55 + 0.45 * Math.sin(this._clock * 5);
      this.lineMaterial.color.copy(this.color).lerp(this.highlightColor, pulse * 0.6);
      this.ring.material.opacity = 0.45 + pulse * 0.4;
    }
  }

  /** The pose has settled: anchored joints without a spot take the one they are on (GlbHumanoid: once the model is posed). */
  _settlePins() {
    if (!this._drags.size && !this._playsFrames && this._pinWait >= PIN_SETTLE) this._pinAnchored();
  }

  _lookAt(viewer, delta) {
    const neck = this.joints.neck;
    const parent = neck.parent;
    parent.updateWorldMatrix(true, false);
    const local = parent.worldToLocal(this._tmp.copy(viewer)).sub(neck.position);
    local.y -= 0.12; // eyes sit above the neck joint
    let yaw = Math.atan2(local.x, local.z);
    let pitch = -Math.atan2(local.y, Math.hypot(local.x, local.z));
    const weight = this.pose?.lookWeight ?? 1;
    // Beyond the neck's reach, ease back to centre instead of snapping.
    if (Math.abs(yaw) > this.headYawLimit + 0.6) { yaw = 0; pitch = 0; }
    yaw = THREE.MathUtils.clamp(yaw, -this.headYawLimit, this.headYawLimit) * weight;
    pitch = THREE.MathUtils.clamp(pitch, -this.headPitchLimit, this.headPitchLimit) * weight;
    this._look.yaw = THREE.MathUtils.damp(this._look.yaw, yaw, 5, delta);
    this._look.pitch = THREE.MathUtils.damp(this._look.pitch, pitch, 5, delta);
    const lookQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(this._look.pitch, this._look.yaw, 0, EULER_ORDER));
    neck.quaternion.premultiply(lookQ);
    if (!WireframeHumanoid.limitsOn) return;
    // The neck turns as far as it may; the head takes what is left, as far as it may.
    const want = neck.quaternion.clone();
    this._clampHard('neck', neck.quaternion);
    const head = this.joints.head.quaternion;
    this._clampHard('head', head.premultiply(neck.quaternion.clone().invert().multiply(want)));
  }

  _updateHitProxy() {
    this.root.updateWorldMatrix(true, true);
    this._box.makeEmpty();
    for (const name in this.joints) {
      this.joints[name].getWorldPosition(this._tmp);
      this._box.expandByPoint(this.root.worldToLocal(this._tmp));
    }
    this._box.expandByScalar(0.14 * this.scale);
    this._box.min.y = Math.min(this._box.min.y, 0);
    this._box.getCenter(this.hitProxy.position);
    this._box.getSize(this.hitProxy.scale);
  }

  setSelected(selected) {
    this.selected = selected;
    if (!selected) {
      this.lineMaterial.color.copy(this.color);
      this.ring.material.opacity = 0.35;
    }
  }

  /** Yaw so the companion faces a world-space point. */
  faceTowards(point) {
    const p = this.root.position;
    this.root.rotation.set(0, Math.atan2(point.x - p.x, point.z - p.z), 0);
  }

  // ---------------------------------------------------- accessory slots --
  /**
   * Where an accessory goes: the object to parent it to, the centre of the
   * body part in that object's space and its radius in the same units.
   * The object is oriented like the figure at rest (+Y up, +Z forward).
   * Manifest "slots": { head: { offset: [x, y, z], radius, scale } } tunes it.
   */
  getSlotAnchor(slot) {
    const defaults = {
      head: { joint: 'head', center: [0, 0.09, 0], radius: 0.11 },
      neck: { joint: 'neck', center: [0, 0.05, 0], radius: 0.06 },
      back: { joint: 'spine', center: [0, 0.3, -0.12], radius: 0.16 },
      lHand: { joint: 'lHand', center: [0, -0.05, 0], radius: 0.05 },
      rHand: { joint: 'rHand', center: [0, -0.05, 0], radius: 0.05 }
    }[slot];
    if (!defaults) return null;
    return this._tuneSlot(slot, { parent: this.joints[defaults.joint], center: new THREE.Vector3(...defaults.center), radius: defaults.radius });
  }

  _tuneSlot(slot, anchor) {
    const tune = this.manifest.slots?.[slot] ?? {};
    if (tune.offset) anchor.center.add(new THREE.Vector3(...tune.offset));
    if (tune.radius) anchor.radius = tune.radius;
    anchor.radius *= tune.scale ?? 1;
    anchor.rotation = tune.rotation ? new THREE.Euler(...tune.rotation.map(THREE.MathUtils.degToRad)) : null;
    return anchor;
  }

  /** Attach an accessory object (built in units of the slot radius). */
  setAccessory(slot, object, state) {
    this._accessoryObjects[slot]?.removeFromParent();
    disposeObject(this._accessoryObjects[slot]);
    delete this._accessoryObjects[slot];
    delete this.style.accessories[slot];
    if (!object) return;
    const anchor = this.getSlotAnchor(slot);
    if (!anchor) return;
    object.position.copy(anchor.center);
    object.scale.setScalar(anchor.radius);
    if (anchor.rotation) object.rotation.copy(anchor.rotation);
    anchor.parent.add(object);
    this._accessoryObjects[slot] = object;
    this.style.accessories[slot] = state;
  }

  setAccessoryColor(slot, color) {
    const object = this._accessoryObjects[slot];
    if (!object || !this.style.accessories[slot]) return;
    object.userData.material?.color.set(color);
    this.style.accessories[slot].color = color;
  }

  _updateAccessories(time) {
    for (const object of Object.values(this._accessoryObjects)) object.userData.update?.(time);
  }

  // ------------------------------------------------------------- outfit --
  /** Zones from manifest "outfit.zones"; swatches from "outfit.swatches". */
  get outfitZones() { return this.manifest.outfit?.zones ?? []; }
  get outfitSwatches() { return this.manifest.outfit?.swatches ?? DEFAULT_SWATCHES; }

  /** Wireframe zones colour the line segments of the joints they list. */
  _buildOutfitZones() {
    this._zoneMaterials = {};
    for (const zone of this.outfitZones) {
      const material = this.lineMaterial.clone();
      this._zoneMaterials[zone.id] = material;
      for (const name of zone.joints ?? []) {
        for (const child of this.joints[name]?.children ?? []) {
          if (child.isLineSegments) child.material = material;
        }
      }
    }
  }

  setOutfitColor(zoneId, color) {
    if (!this.outfitZones.some(zone => zone.id === zoneId)) return;
    if (color) this.style.outfit[zoneId] = color;
    else delete this.style.outfit[zoneId];
    this._applyOutfitColor(zoneId, color);
  }

  _applyOutfitColor(zoneId, color) {
    this._zoneMaterials[zoneId]?.color.set(color ?? this.color);
  }

  // ------------------------------------------------------------ clothes --
  /** Separate clothing parts that can be taken off (models only; see GlbHumanoid). */
  get garments() { return []; }

  isWorn(id) {
    const garment = this.garments.find(g => g.id === id);
    return !!garment && (this.style.garments?.[id] ?? garment.worn);
  }

  /** style.garments keeps only the parts changed from how the model comes. */
  setGarment(id, worn) {
    const garment = this.garments.find(g => g.id === id);
    if (!garment) return;
    this.style.garments ??= {};
    if (worn === garment.worn) delete this.style.garments[id];
    else this.style.garments[id] = worn;
    this._applyGarment(id, worn);
  }

  _applyGarment() {}

  applyStyle(style, accessories) {
    for (const [slot, state] of Object.entries(style?.accessories ?? {})) {
      if (state?.id) this.setAccessory(slot, accessories.build(state.id, state.color), { ...state });
    }
    for (const [zone, color] of Object.entries(style?.outfit ?? {})) this.setOutfitColor(zone, color);
    for (const [id, worn] of Object.entries(style?.garments ?? {})) this.setGarment(id, worn);
  }

  // ----------------------------------------------------------- item track --
  /**
   * The item track in force: the one being made in the Animate tab (set by
   * Interaction), else the pose's own. { id, links: { joint: { p, q } } }:
   * each linked joint's place (and turn, for hands / feet / head) in the
   * item's frame, figure units.
   */
  get track() { return this._trackEdit ?? this.pose?.track ?? null; }
  static canLink(joint) { return TRACK_LINKABLE.includes(joint); }
  /** Whether this joint / dot can be linked to the track item (GlbHumanoid adds fingertips, face and other bones). */
  canLink(joint) { return TRACK_LINKABLE.includes(joint); }
  /** Anchors in force for the item track: the live ones while it is being made, else the animation's own. */
  _trackAnchors(track = this.track) { return this._trackEdit ? this.anchors : new Set(track?.anchors ?? DEFAULT_ANCHORS); }
  /** The track turns the head (linked, or anchored while the body is pulled): no looking at you. */
  _trackHoldsHead() {
    const track = this.track;
    return !!track?.links && (!!track.links.head || (Object.keys(track.links).length > 0 && this._trackAnchors(track).has('head')));
  }

  /** Animate → Item track: the track being made (null: none; the pose's own plays). */
  setTrackEdit(track) {
    this._trackEdit = track ?? null;
    if (!track) { this._trackHeld = null; this._trackLast = null; }
  }

  /**
   * Where the track item is now: { p (root space, figure units), q } —
   * put there by hand, else the pose's (blended between keyframes), else
   * where it last was. Null with no place at all.
   */
  trackPlace() {
    if (this._trackHeld) return this._trackHeld;
    const pose = this.pose ?? {};
    const out = this._trackPlace;
    if (pose.frames?.length) {
      const { a, b, t } = this._frameBlend(pose, this._clock);
      const pa = a.item ?? b.item, pb = b.item ?? a.item;
      if (pa) {
        out.p.fromArray(pa.p).lerp(this._tmp.fromArray(pb.p), t);
        out.q.fromArray(pa.q).slerp(new THREE.Quaternion().fromArray(pb.q), t);
        return out;
      }
    } else if (pose.item) {
      out.p.fromArray(pose.item.p);
      out.q.fromArray(pose.item.q);
      return out;
    }
    return this._trackLast;
  }

  /** The track item's frame in the world (metres, no scale). */
  _trackWorld(place, target = new THREE.Matrix4()) {
    this.root.updateWorldMatrix(true, false);
    return target.compose(this._tmpB.copy(place.p).multiplyScalar(this.scale), place.q, new THREE.Vector3(1, 1, 1)).premultiply(this.root.matrixWorld);
  }

  /** Put the track item where a world matrix says (gripped by hand): kept until a keyframe is picked. */
  setTrackWorld(world) {
    this.root.updateWorldMatrix(true, false);
    const local = this.root.matrixWorld.clone().invert().multiply(world);
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    local.decompose(p, q, s);
    this._trackHeld = { p: p.divideScalar(this.scale), q };
  }

  /** The track item's place now, to save in a keyframe ({ p: [x, y, z], q: [x, y, z, w] }), or null. */
  captureTrackPlace() {
    const place = this.trackPlace();
    if (!place) return null;
    return { p: place.p.toArray().map(v => round(v, 1e4)), q: place.q.toArray().map(v => round(v, 1e5)) };
  }

  /** Where a joint is now, in the track item's frame: a link ({ p, q? }), or null. */
  trackLinkFor(joint) {
    const place = this.trackPlace();
    if (!place || !this.canLink(joint)) return null;
    const world = this._trackWorld(place, new THREE.Matrix4());
    const p = this.grabJointWorld(joint, new THREE.Vector3()).applyMatrix4(world.clone().invert()).divideScalar(this.scale);
    const link = { p: p.toArray().map(v => round(v, 1e4)) };
    const turn = TRACK_TURN[joint];
    if (turn) {
      const itemQ = new THREE.Quaternion().setFromRotationMatrix(world);
      const q = itemQ.invert().multiply(this._jointWorldQuaternion(turn));
      link.q = q.toArray().map(v => round(v, 1e5));
    }
    return link;
  }

  /**
   * Where an anchored joint is now, kept as its spot for the whole item track
   * (every keyframe and playback): { p (root space, figure units), q (world
   * turn in root space) }. Null for the hips (anchored hips = the body's place).
   */
  trackSpotFor(joint) {
    if (!this.canAnchor(joint) || joint === 'hips') return null;
    this.root.updateWorldMatrix(true, true);
    const { point, quaternion } = this._pinHere(joint);
    const p = this.root.worldToLocal(point).divideScalar(this.scale);
    const q = quaternion && this.root.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(quaternion);
    return { p: p.toArray().map(v => round(v, 1e5)), ...(q ? { q: q.toArray().map(v => round(v, 1e6)) } : {}) };
  }

  /** An anchored joint's spot for the track, in the world ({ point, quaternion }), or null if it has none saved. */
  _trackSpot(track, joint) {
    const spot = track?.spots?.[joint];
    return spot ? this._spotWorld(spot) : null;
  }

  _spotWorld(spot) {
    this.root.updateWorldMatrix(true, false);
    return {
      point: new THREE.Vector3().fromArray(spot.p).multiplyScalar(this.scale).applyMatrix4(this.root.matrixWorld),
      quaternion: spot.q ? this.root.getWorldQuaternion(new THREE.Quaternion()).multiply(new THREE.Quaternion().fromArray(spot.q)) : null,
      weight: 1
    };
  }

  /**
   * Linked joints follow the track item (after drags; a joint being dragged is
   * left to the hand). Like anchors: hands / feet by IK (elbow / knee keep
   * their bend), elbows / knees by turning the upper arm / thigh, head and
   * chest by bending the neck / spine, hips by moving (and turning) the whole
   * body. A linked hand that can't reach bends the spine towards it (unless
   * the chest is anchored); a hand / foot still short pulls the body (hips not
   * anchored). Anchored joints stay on their spots (`track.spots`: where they
   * were anchored or last let go, the same in every keyframe; older tracks
   * without spots: where the keyframe has them) and win: the body is pulled
   * back until anchored hands / feet reach them, linked hips only turn the body
   * about the vertical while a foot is anchored, and a linked elbow / knee of an
   * anchored hand / foot only sets which way it bends. Joint limits hold,
   * without breaking through. Nothing sticks: the pose's own angles and place
   * come back each frame.
   * pins: anchored joints' spots from an earlier ghost pass (returned).
   */
  _solveTrack(ghost = false, pins = null) {
    const track = this.track;
    const links = track?.links;
    if (!links || this.hidden) return pins;
    if (!Object.keys(links).some(joint => GRAB[joint])) return pins; // only finger / face / bone links (GlbHumanoid)
    const place = this.trackPlace();
    if (!place) return pins;
    const world = this._trackWorld(place, this._trackM);
    const itemQ = new THREE.Quaternion().setFromRotationMatrix(world);
    if (!ghost) this._tracked = true;
    const held = joint => !ghost && this._drags.has(joint);
    const at = joint => {
      const link = links[joint];
      if (!link || !GRAB[joint] || held(joint)) return null;
      return {
        point: new THREE.Vector3().fromArray(link.p).multiplyScalar(this.scale).applyMatrix4(world),
        quaternion: link.q ? itemQ.clone().multiply(new THREE.Quaternion().fromArray(link.q)) : null
      };
    };
    const anchors = this._trackAnchors(track);
    if (!ghost) {
      // Start from the keyframes every frame (not last frame's answer).
      for (const name in this._current) this._current[name].copy(this._target[name]);
      this._writeJoints();
      this._afterSample();
    }
    if (!pins) {
      pins = new Map();
      for (const joint of anchors) {
        if (joint === 'hips' || links[joint] || held(joint) || !GRAB[joint]) continue;
        pins.set(joint, this._trackSpot(track, joint) || (!ghost && this._pins.get(joint)) || this._pinHere(joint));
      }
    }
    // A linked hand / foot is anchored to the item: it holds back a chest / hips being moved, too.
    const free = joint => !links[joint] && (joint === 'hips' && held(joint) || !anchors.has(joint));
    // Anchored hands / feet pull the body back until they reach their spots again (they win).
    const pullBack = () => {
      for (let i = 0; i < 4; i++) {
        let back = false;
        this._afterSample();
        for (const [pin, { point }] of pins) {
          if (!LIMBS[pin]) continue;
          const pull = this._overReach(pin, point, 0.995); // only as far as it must: a planted leg may stay straight
          if (pull && pull.length() > 0.002) { this._trackShiftBody(pull); back = true; }
        }
        if (!back) break;
      }
      this._afterSample();
    };
    const keep = this._held, hits = this._limitHits;
    this._held = { ...keep };
    this._limitHits = new Map();
    try {
      const hips = at('hips');
      if (hips) {
        // Feet planted: the body turns with the item only about the vertical (tipping it would lift / twist the legs).
        const planted = pins.has('lFoot') || pins.has('rFoot');
        const turn = hips.quaternion && (planted ? uprightTurn(hips.quaternion) : hips.quaternion);
        if (turn) this._holdWorld('hips', turn);
        this._trackShiftBody(hips.point.clone().sub(this.grabJointWorld('hips', new THREE.Vector3())));
        pullBack();
      }
      const chest = at('chest');
      if (chest) { this._swingNow('spine', 'chest', chest.point); this._afterSample(); }
      // A hand / foot that can't reach: the spine bends towards it, then the body follows.
      for (const end of Object.keys(LIMBS)) {
        const e = at(end);
        if (!e || links[MID_OF(end)]) continue;
        let over = this._overReach(end, e.point);
        if (over && end.endsWith('Hand') && free('chest')) {
          const shoulder = this._jointWorld(LIMBS[end].root, new THREE.Vector3());
          this._swingPoint('spine', shoulder, shoulder.clone().add(over));
          this._writeJoints();
          this._afterSample();
          over = this._overReach(end, e.point);
        }
        if (over && free('hips')) {
          this._trackShiftBody(over);
          pullBack();
        }
      }
      if (pins.has('chest')) { this._swingNow('spine', 'chest', pins.get('chest').point); this._afterSample(); }
      const head = at('head') ?? pins.get('head');
      if (head) {
        this._swingNow('neck', 'head', head.point);
        if (head.quaternion) this._holdWorld('head', head.quaternion);
      }
      for (const end of Object.keys(LIMBS)) {
        const mid = MID_OF(end);
        if (held(end) || held(mid)) continue; // the hand has it (anchors already solved with that drag)
        const linkEnd = at(end), linkMid = at(mid);
        const pinEnd = !linkEnd && pins.get(end), pinMid = !linkMid && pins.get(mid);
        const e = linkEnd || pinEnd, m = linkMid || pinMid;
        // Anchored hand / foot: it stays on its spot; a linked elbow / knee only says which way the limb bends.
        if (pinEnd && !pinMid) this._solveLimbToSpot(end, pinEnd.point, linkMid?.point ?? this._currentPole(end));
        else if (e && m) this._hingeTo(end, m.point, e.point);
        else if (m) this._swingNow(LIMBS[end].root, mid, m.point);
        else if (e) this._solveLimb(end, e.point, this._currentPole(end));
        if (e?.quaternion) this._holdWorld(end, e.quaternion);
        if (e && !ghost) this._limbEnds.set(end, e.point);
      }
    } finally {
      this._held = keep;
      this._limitHits = hits;
    }
    // Hips being moved stay where the links held them.
    if (held('hips') && this._trackShift?.lengthSq() > 1e-10) {
      this._heldOffset = this._offset.clone();
      this._trackShift.set(0, 0, 0);
      this._drags.get('hips').move.last = this._offset.clone();
      this._anchorStop = true;
    }
    this._writeJoints();
    return pins;
  }

  /**
   * IK an anchored hand / foot onto its spot, bending towards poleWorld; if the
   * joint limits then keep it off the spot (e.g. a pole behind a knee would
   * need the hip to twist round), bend the limb its usual way instead.
   */
  _solveLimbToSpot(end, point, poleWorld) {
    this._solveLimb(end, point, poleWorld);
    const { root, mid } = LIMBS[end];
    const want = this._driverTarget(end, point);
    const missed = () => this.joints[end].getWorldPosition(new THREE.Vector3()).distanceTo(want);
    let best = missed();
    // Out of reach altogether: turning the limb doesn't help.
    const least = 0.004 * this.scale + (this._overReach(end, point, 1)?.length() ?? 0);
    if (best < least) return;
    const names = [root, mid];
    const take = () => names.map(name => [name, this._current[name].clone(), this._held[name]?.clone()]);
    let kept = take();
    const tryPole = pole => {
      this._solveLimb(end, point, pole);
      const miss = missed();
      if (miss < best - 1e-4) { best = miss; kept = take(); }
      return best < least;
    };
    // The usual way, then the elbow / knee swung round step by step (arms overhead, hands behind…).
    if (!(poleWorld && tryPole(null))) {
      const axis = point.clone().sub(this._jointWorld(root, new THREE.Vector3())).normalize();
      const side = new THREE.Vector3(Math.abs(axis.y) < 0.9 ? 0 : 1, Math.abs(axis.y) < 0.9 ? 1 : 0, 0).cross(axis).normalize();
      const base = this._jointWorld(root, new THREE.Vector3()).addScaledVector(axis, 0.2 * this.scale);
      for (let i = 0; i < 12; i++) {
        const out = side.clone().applyAxisAngle(axis, i * Math.PI / 6);
        if (tryPole(base.clone().addScaledVector(out, 0.3 * this.scale))) break;
      }
    }
    for (const [name, q, held] of kept) {
      this._current[name].copy(q);
      this._target[name].copy(q);
      if (held) this._held[name] = held; else delete this._held[name];
    }
    this._writeJoints();
  }

  /** Move the body for the item track (worked out again each frame, never kept). */
  _trackShiftBody(worldVector) {
    const before = this._offset.clone();
    this._shiftBody(worldVector);
    (this._trackShift ??= new THREE.Vector3()).add(this._offset.clone().sub(before));
  }

  /** GlbHumanoid: fingertips, mouth, eyes and other bones linked to the track item. True if any moved. */
  _solveTrackBones() { return false; }

  /** Show the track item where it is (none without a track). */
  _syncTrackItem() {
    const track = this.track;
    const place = track ? this.trackPlace() : null;
    if (place && place !== this._trackLast) {
      this._trackLast ??= { p: new THREE.Vector3(), q: new THREE.Quaternion() };
      this._trackLast.p.copy(place.p);
      this._trackLast.q.copy(place.q);
    }
    this.itemRig.syncTrack(place ? track.id : null, place, this.scale);
  }

  // ---------------------------------------------------------------- items --
  /** The node items at a body joint ride on (GlbHumanoid: an anchor on the model's bone). */
  itemAnchor(joint) { return this.joints[joint] ?? null; }

  /** A pose that lists items brings them; one that doesn't leaves what is held. */
  _takeItems(pose) {
    this._itemsByHand = false;
    if (pose?.items) this.items = cloneItems(pose.items);
  }

  /**
   * What is held now: the animation's keyframe (an item can change hands or
   * be put down part way through), unless changed by hand since it started.
   */
  currentItems() {
    const pose = this.pose;
    if (this._itemsByHand || !pose?.frames?.some(frame => frame.items)) return this.items;
    const { a, b, t } = this._frameBlend(pose, this._clock);
    return (t >= 0.5 ? b : a).items ?? this.items;
  }

  /** Change items by hand (kept until a pose with its own items is taken). */
  _editItems() {
    if (!this._itemsByHand) this.items = cloneItems(this.currentItems());
    this._itemsByHand = true;
    return this.items;
  }

  /** Put an item (id) at a spot, or take it away (null). */
  setItem(spot, id) {
    const items = this._editItems();
    if (id) items[spot] = { id };
    else delete items[spot];
  }

  /** Nudge (at / turn) an item where it is. */
  setItemPlace(spot, entry) {
    const items = this._editItems();
    if (!items[spot] || !entry) return;
    items[spot] = { id: items[spot].id, ...entry };
  }

  /** Move an item to another spot (one swaps with what was there), placed as entry says. */
  moveItem(from, to, entry) {
    const items = this._editItems();
    const moving = items[from];
    if (!moving) return;
    const there = items[to];
    delete items[from];
    if (there && from !== to) items[from] = { id: there.id };
    items[to] = { id: moving.id, ...entry };
  }

  clearItems() { this._editItems(); this.items = {}; }

  /** Restore from a saved layout. */
  setItems(items, byHand = false) {
    this.items = cloneItems(items);
    this._itemsByHand = !!byHand;
  }

  serialize() {
    return {
      packageId: this.packageId,
      position: this.root.position.toArray().map(v => +v.toFixed(4)),
      yaw: +this.root.rotation.y.toFixed(4),
      pose: this.poseKey,
      ...(this._heldOffset ? { offset: this._heldOffset.toArray().map(v => +v.toFixed(4)) } : {}),
      ...(this.hidden ? { hidden: true } : {}),
      ...(this._anchorsChanged ? { anchors: [...this.anchors] } : {}),
      ...(this._spots.size ? { spots: structuredClone(Object.fromEntries(this._spots)) } : {}),
      ...(this.hiddenGroups.size ? { boneGroupsOff: [...this.hiddenGroups] } : {}),
      ...(Object.keys(this._heldFine).length ? { fine: structuredClone(this._heldFine) } : {}),
      ...(Object.keys(this._heldExtra).length ? { extra: structuredClone(this._heldExtra) } : {}),
      ...(Object.keys(this._heldMove).length ? { move: structuredClone(this._heldMove) } : {}),
      ...(Object.keys(this.items).length ? { items: cloneItems(this.items) } : {}),
      ...(this._itemsByHand ? { itemsHand: true } : {}),
      ...(this.heldJoints.length ? { held: Object.fromEntries(Object.entries(this._held).map(([k, q]) => [k, q.toArray().map(v => +v.toFixed(5))])) } : {}),
      style: structuredClone(this.style)
    };
  }

  dispose() {
    this.itemRig.dispose(); // item meshes are shared with the item library: not disposed
    disposeObject(this.root);
  }
}

/** Shoulder / hip and elbow / knee turns for these upper / lower bone directions; straight: bends towards `straight` (null = any way). */
function hingeTurns(upper, lower, flex, straight) {
  const p = lower.clone().addScaledVector(upper, -lower.dot(upper));
  if (p.lengthSq() < 1e-8) {
    if (straight) p.copy(straight).addScaledVector(upper, -straight.dot(upper));
    if (p.lengthSq() < 1e-8) p.set(1, 0, 0).addScaledVector(upper, -upper.x);
  }
  p.normalize();
  // Bone rest direction is -Y; the bend goes towards -flex·Z.
  const y = upper.clone().negate();
  const z = p.multiplyScalar(-flex);
  const x = new THREE.Vector3().crossVectors(y, z);
  return {
    root: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)),
    mid: new THREE.Quaternion().setFromAxisAngle(X_AXIS, flex * upper.angleTo(lower))
  };
}

function disposeObject(object) {
  object?.traverse(obj => {
    obj.geometry?.dispose();
    if (obj.material) (Array.isArray(obj.material) ? obj.material : [obj.material]).forEach(m => m.dispose());
  });
}

export const DEFAULT_SWATCHES = [
  '#f8fafc', '#111827', '#64748b', '#e11d48', '#f472b6', '#fb923c', '#facc15', '#84cc16',
  '#22c55e', '#14b8a6', '#38bdf8', '#2563eb', '#6366f1', '#a855f7', '#92400e', '#d6b48c'
];
