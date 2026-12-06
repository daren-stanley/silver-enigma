import * as THREE from 'three';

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
const LIMBS = {
  lHand: { root: 'lUpperArm', mid: 'lForearm', pole: [0.4, -0.6, -0.7], label: 'left hand' },
  rHand: { root: 'rUpperArm', mid: 'rForearm', pole: [-0.4, -0.6, -0.7], label: 'right hand' },
  lFoot: { root: 'lThigh', mid: 'lShin', pole: [0.1, 0, 1], label: 'left foot' },
  rFoot: { root: 'rThigh', mid: 'rShin', pole: [-0.1, 0, 1], label: 'right foot' }
};
export const GRAB_JOINTS = Object.keys(LIMBS);

export class WireframeHumanoid {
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
    this._drag = null;  // { end, target } while a hand or foot is being moved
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
    this._segment(j.spine, 0.46, 0.14, { sx: 1.35 * b, sz: 0.75 * b, up: true });
    this._segment(j.neck, 0.12, 0.035, { up: true });
    // Head with eyes + nose so facing direction reads clearly in passthrough
    const head = this._wire(new THREE.IcosahedronGeometry(0.11, 1));
    head.scale.set(0.9, 1.1, 0.95);
    head.position.y = 0.09;
    j.head.add(head);
    const eyeMaterial = new THREE.MeshBasicMaterial({ color: this.eyeColor });
    this.eyeMaterial = eyeMaterial;
    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.014, 8, 6), eyeMaterial);
      eye.position.set(side * 0.038, 0.11, 0.095);
      j.head.add(eye);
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
  }

  // ---------------------------------------------------------------- poses --
  get pose() { return this.poses[this.poseKey]; }
  get poseLabel() { return this.pose?.label ?? this.poseKey; }

  setPose(key, immediate = false) {
    if (!this.poses[key]) key = this.poseOrder[0];
    this._held = {};
    this._drag = null;
    this.poseKey = key;
    this._applyPoseTargets(0);
    if (immediate) {
      for (const name in this._target) this._current[name].copy(this._target[name]);
      this._hipsY = this._targetHipsY();
      this._writeJoints();
    }
    return key;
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
    const y = this._tmp.setFromMatrixPosition(this.root.matrixWorld).y;
    return Math.max(0, y) / this.scale;
  }

  _targetHipsY() {
    const pose = this.pose;
    if (pose?.seated) return SEAT_OFFSET;
    return pose?.hipsHeight ?? STAND_HIPS;
  }

  _applyPoseTargets(time) {
    const pose = this.pose ?? {};
    const euler = new THREE.Euler(0, 0, 0, EULER_ORDER);
    for (const name in this._target) {
      const angles = pose.joints?.[name] ?? [0, 0, 0];
      euler.set(angles[0] * DEG, angles[1] * DEG, angles[2] * DEG, EULER_ORDER);
      const anim = pose.animate?.[name];
      if (anim) {
        const wobble = Math.sin(time * (anim.speed ?? 4)) * (anim.amplitude ?? 15) * DEG;
        euler[anim.axis ?? 'z'] += wobble;
      }
      if (name === 'spine' && this.breathing) euler.x += Math.sin(time * 1.6) * 1.2 * DEG;
      this._target[name].setFromEuler(euler);
    }
    if (pose.seated) this._solveSeatedLegs(pose);
    for (const name in this._held) this._target[name].copy(this._held[name]);
  }

  /** Two-bone IK in the sagittal plane: hips on the seat, feet on the floor. */
  _solveSeatedLegs(pose) {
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
      this._target[`${s}Thigh`].setFromEuler(euler);
      euler.set(knee, 0, 0, EULER_ORDER);
      this._target[`${s}Shin`].setFromEuler(euler);
      euler.set(-(thigh + knee), 0, 0, EULER_ORDER);
      this._target[`${s}Foot`].setFromEuler(euler);
    }
  }

  _writeJoints() {
    for (const name in this._current) this.joints[name].quaternion.copy(this._current[name]);
    this.joints.hips.position.y = this._hipsY;
  }

  // ------------------------------------------------------- limb dragging --
  get heldJoints() { return Object.keys(this._held); }
  static limbLabel(end) { return LIMBS[end]?.label ?? end; }

  /** World position of a hand or foot as the user sees it. */
  grabJointWorld(joint, target = new THREE.Vector3()) {
    return this.joints[joint].getWorldPosition(target);
  }

  /** The grabbable hand / foot closest to a world point, within maxDistance metres. */
  nearestGrabJoint(point, maxDistance) {
    let best = null;
    const p = new THREE.Vector3();
    for (const joint of GRAB_JOINTS) {
      const distance = this.grabJointWorld(joint, p).distanceTo(point);
      if (distance <= maxDistance && (!best || distance < best.distance)) best = { joint, distance };
    }
    return best;
  }

  startLimbDrag(end) {
    this._drag = { end, target: this.grabJointWorld(end) };
  }

  /** Where the dragged hand / foot should be, in world space. */
  dragLimb(worldTarget) {
    this._drag?.target.copy(worldTarget);
  }

  endLimbDrag() {
    this._drag = null;
  }

  /** Restore limbs left in place (from a saved layout). */
  setHeld(held) {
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

  /** Two-bone IK: shoulder/hip and elbow/knee turn so the hand/foot reaches the target. */
  _solveLimb(end, worldTarget) {
    const { root, mid, pole } = LIMBS[end];
    const rootJ = this.joints[root], midJ = this.joints[mid], endJ = this.joints[end];
    rootJ.parent.updateWorldMatrix(true, false);
    const local = rootJ.parent.worldToLocal(this._driverTarget(end, worldTarget)).sub(rootJ.position);
    const L1 = midJ.position.length(), L2 = endJ.position.length();
    const length = local.length();
    if (length < 1e-4) return;
    const d = THREE.MathUtils.clamp(length, Math.abs(L1 - L2) + 1e-3, L1 + L2 - 1e-3);
    const u = local.divideScalar(length);
    const w = new THREE.Vector3().fromArray(pole).normalize();
    w.addScaledVector(u, -w.dot(u));
    if (w.lengthSq() < 1e-6) w.set(0, 0, 1).addScaledVector(u, -u.z);
    w.normalize();
    const a = Math.acos(THREE.MathUtils.clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1));
    const upper = u.clone().multiplyScalar(Math.cos(a)).addScaledVector(w, Math.sin(a));
    const lower = u.clone().multiplyScalar(d).addScaledVector(upper, -L1).normalize();
    const qRoot = new THREE.Quaternion().setFromUnitVectors(midJ.position.clone().normalize(), upper);
    lower.applyQuaternion(qRoot.clone().invert());
    const qMid = new THREE.Quaternion().setFromUnitVectors(endJ.position.clone().normalize(), lower);
    for (const [name, q] of [[root, qRoot], [mid, qMid]]) {
      this._held[name] = q;
      this._target[name].copy(q);
      this._current[name].copy(q);
    }
    this._writeJoints();
  }

  // ----------------------------------------------------------- per frame --
  update(delta, viewerPosition) {
    this._clock += delta;
    this._applyPoseTargets(this._clock);
    const blend = 1 - Math.exp(-9 * delta);
    for (const name in this._current) this._current[name].slerp(this._target[name], blend);
    this._hipsY = THREE.MathUtils.lerp(this._hipsY, this._targetHipsY(), blend);
    this._writeJoints();
    if (this._drag) this._solveLimb(this._drag.end, this._drag.target);
    if (viewerPosition && this.lookAtUser) this._lookAt(viewerPosition, delta);
    this._updateHitProxy();
    this._updateAccessories(this._clock);
    if (this.selected) {
      const pulse = 0.55 + 0.45 * Math.sin(this._clock * 5);
      this.lineMaterial.color.copy(this.color).lerp(this.highlightColor, pulse * 0.6);
      this.ring.material.opacity = 0.45 + pulse * 0.4;
    }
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

  serialize() {
    return {
      packageId: this.packageId,
      position: this.root.position.toArray().map(v => +v.toFixed(4)),
      yaw: +this.root.rotation.y.toFixed(4),
      pose: this.poseKey,
      ...(this.heldJoints.length ? { held: Object.fromEntries(Object.entries(this._held).map(([k, q]) => [k, q.toArray().map(v => +v.toFixed(5))])) } : {}),
      style: structuredClone(this.style)
    };
  }

  dispose() {
    disposeObject(this.root);
  }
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
