import { groupBones } from './boneGroups.js';
import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { WireframeHumanoid, GRAB_JOINTS } from './WireframeHumanoid.js';
import { JointLimits, AXES, JOINT_PARENT, compose, decompose } from '../jointLimits.js';
import { JOINTS, mapBones, vrmJointNodes } from './boneMap.js';
import { loadModelFile } from './modelFiles.js';
import { FineRig, findFineBones, MOUTH_NAMES } from './fineBones.js';
import { garmentsFromTags } from './modelParts.js';

const GHOST_MOVED = 1.5 * Math.PI / 180; // a bone turned more than this from rest shows on keyframe ghosts

const DOWN = new THREE.Vector3(0, -1, 0);
const LIMB_CHILD = {
  lUpperArm: 'lForearm', lForearm: 'lHand', rUpperArm: 'rForearm', rForearm: 'rHand',
  lThigh: 'lShin', lShin: 'lFoot', rThigh: 'rShin', rShin: 'rFoot'
};
// Hands and feet have no mapped child, so they reuse their parent's correction.
const CALIBRATE_LIKE = { lHand: 'lForearm', rHand: 'rForearm', lFoot: 'lShin', rFoot: 'rShin' };

/**
 * A rigged humanoid .glb driven by the same poses as the wireframe figure.
 *
 * The wireframe skeleton still runs underneath, invisibly, as the "driver":
 * it blends poses, bends the legs for seated poses and turns the head to the
 * viewer. Every frame its joint rotations are retargeted onto the model's
 * bones. Retargeting works in the model's own space, relative to its rest
 * pose, so T-pose and A-pose rigs with any bone axes behave the same.
 */
export class GlbHumanoid extends WireframeHumanoid {
  /** Loads the model (.glb, .vrm, .fbx, MMD .pmx/.pmd, or a .zip of one) once per package; instances clone it. */
  static async preload(pkg) {
    const { manifest } = pkg;
    if (!manifest.model) throw new Error('manifest has no "model" file');
    const url = new URL(manifest.model, pkg.folder).href;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${manifest.model}: ${response.status} ${response.statusText}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const { model, kind, gltf, name } = await loadModelFile(bytes, { entry: manifest.entry, url });
    pkg.format = kind;
    pkg.modelName = name; // the character's own name in the file ('' if none): used when the user leaves Name blank
    if (manifest.depthFix !== false) fixLayeredBlending(model);

    const bones = [];
    model.traverse(node => { if (node.isBone) bones.push(node); });
    if (!bones.length) throw new Error(`${manifest.model} has no skeleton (it must be a rigged model)`);
    // .vrm files name their humanoid bones; use those, manifest "bones" still wins.
    const vrmNodes = gltf && vrmJointNodes(gltf.parser.json);
    const vrmBones = {};
    for (const [joint, index] of Object.entries(vrmNodes ?? {})) vrmBones[joint] = (await gltf.parser.getDependency('node', index)).name;
    pkg.isVrm = !!vrmNodes;
    const { map, missing } = mapBones(bones, { ...vrmBones, ...manifest.bones });
    const boneNames = bones.map(b => b.name);
    if (missing.length) {
      // code "bones": My models shows a mapping form from these fields.
      throw Object.assign(new Error(`could not find bones for ${missing.join(', ')}. Map them by hand, or add them under "bones" in the manifest. ` +
        `Bones in the model: ${boneNames.join(', ')}`), {
        code: 'bones', missing, boneNames, model, // model: for the bone form's 3D preview
        guess: Object.fromEntries(JOINTS.filter(joint => map[joint]).map(joint => [joint, map[joint].name]))
      });
    }
    pkg.allBoneNames = boneNames;

    // Template: template → pivot (turn to face +Z, move feet to 0) → model.
    const pivot = new THREE.Group();
    pivot.add(model);
    const template = new THREE.Group();
    template.add(pivot);
    template.updateMatrixWorld(true);
    // Stand up models exported lying down (Z-up FBX and the like).
    const spineUp = map.head.getWorldPosition(new THREE.Vector3()).sub(map.hips.getWorldPosition(new THREE.Vector3())).normalize();
    if (spineUp.y < 0.7) {
      model.quaternion.premultiply(new THREE.Quaternion().setFromUnitVectors(spineUp, new THREE.Vector3(0, 1, 0)));
      template.updateMatrixWorld(true);
    }
    const lHand = map.lHand.getWorldPosition(new THREE.Vector3());
    const rHand = map.rHand.getWorldPosition(new THREE.Vector3());
    // The character's left hand is on +X when it faces +Z.
    const autoTurn = lHand.x < rHand.x ? Math.PI : 0;
    pivot.rotation.y = manifest.rotationY !== undefined ? THREE.MathUtils.degToRad(manifest.rotationY) : autoTurn;
    template.updateMatrixWorld(true);
    model.traverse(node => { if (node.isSkinnedMesh) node.computeBoundingBox?.(); });
    const box = new THREE.Box3().setFromObject(template, true);
    const hips = map.hips.getWorldPosition(new THREE.Vector3());
    pivot.position.set(-hips.x, -box.min.y, -hips.z);
    template.updateMatrixWorld(true);

    if (!manifest.outfit?.zones?.length) {
      const zones = garmentZones(model);
      if (zones.length) manifest.outfit = { ...manifest.outfit, zones };
    }
    if (manifest.outfit?.zones?.length) pkg.outfit = await loadOutfit(pkg, model, map);

    pkg.template = template;
    // The automatic search (kept for the Parts view), unless the user tagged the parts there.
    pkg.autoGarments = findGarments(template, manifest.garments);
    pkg.garments = manifest.parts ? garmentsFromTags(template, manifest.parts) : pkg.autoGarments;
    pkg.partsTagged = !!manifest.parts;
    pkg.blinks = await findBlinks(template, gltf);
    pkg.mouth = await findExpression(template, gltf, ['aa', 'a'], MOUTH_NAMES, null);
    pkg.fine = findFineBones(map);
    pkg.boneNames = Object.fromEntries(JOINTS.map(joint => [joint, map[joint].name]));
    pkg.nativeHeight = box.max.y - box.min.y;
    pkg.height = manifest.appearance?.height ?? plausibleHeight(pkg.nativeHeight);
    console.info(`[companions] ${pkg.id}: ${pkg.nativeHeight.toFixed(2)} m model, bones`, pkg.boneNames);
    return pkg;
  }

  constructor(pkg, options) {
    super(pkg, options);
    // Hide the wireframe; keep its joints as the invisible driver.
    this.figure.traverse(node => { if (node.isLine || node.isMesh) node.visible = false; });

    this.model = cloneSkinned(pkg.template);
    this.model.scale.setScalar(pkg.height / pkg.nativeHeight);
    this.root.add(this.model);
    this.model.traverse(node => {
      if (node.isSkinnedMesh || node.isMesh) node.frustumCulled = false; // bounds go stale once bones move
    });
    this.bones = {};
    for (const joint of JOINTS) this.bones[joint] = this.model.getObjectByName(pkg.boneNames[joint]);
    this._calibrate();
    this._anchors = {};
    if (pkg.outfit) this._setupOutfit(pkg.outfit);
    this._setupGarments(pkg.garments ?? []);
    this._setupLife(pkg);
    this._setupExtraBones(pkg);
    this._setupGhostBones();
  }

  // ---------------------------------------------------- keyframe ghosts --
  /**
   * Keyframe ghosts show, beside the body sticks, every other bone that a
   * keyframe moved (fingers, eyes, jaw, hair, skirt…) and pointers for which
   * way the head, hands, feet and eyes face. Rest data is read here, while
   * the model is still at rest.
   */
  _setupGhostBones() {
    this.root.updateMatrixWorld(true);
    const body = new Set(Object.values(this.bones).filter(Boolean));
    const fingers = Object.values(this.fineRig?.fingers ?? {});
    const eyes = new Set((this.fineRig?.eyes ?? []).map(e => e.bone));
    const groupOf = new Map();
    for (const f of fingers) for (const b of f.bones) groupOf.set(b, 'Fingers');
    for (const b of eyes) groupOf.set(b, 'Face');
    if (this.fineRig?.jaw) groupOf.set(this.fineRig.jaw, 'Face');
    for (const [key, group] of this._dotGroups ?? []) {
      const bone = this._extraDots.get(key)?.bone;
      if (bone && !groupOf.has(bone)) groupOf.set(bone, group);
    }
    // Rest frames for bone moves: root-space metres -> the parent's local space.
    this._restBasis = new Map();
    const rootInv = this.root.matrixWorld.clone().invert();
    this.model.traverse(node => {
      if (!node.isBone || !node.parent) return;
      const parentInRoot = rootInv.clone().multiply(node.parent.matrixWorld);
      this._restBasis.set(node, { position: node.position.clone(), toParent: new THREE.Matrix3().setFromMatrix4(parentInRoot).invert() });
    });
    this._ghostBones = [];
    this._minor = new Map(); // 'x:<bone>' -> { bone, rest, frame, group }: Rig view + limits of minor bones
    this.model.traverse(node => {
      if (!node.isBone || body.has(node)) return;
      const children = node.children.filter(c => c.isBone);
      // A last bone gets a stub the way it points (a finger: up to its tip); eyes have their own pointer.
      let tip = null;
      if (!children.length && !eyes.has(node)) {
        const finger = fingers.find(f => f.bones.at(-1) === node);
        tip = finger ? finger.tipLocal.clone() : node.position.clone().multiplyScalar(0.5);
        if (tip.lengthSq() < 1e-10) tip = null;
      }
      const entry = { bone: node, parent: node.parent?.isBone ? node.parent : null, children, tip, rest: node.quaternion.clone(), group: groupOf.get(node) ?? null, key: `x:${node.name}` };
      this._ghostBones.push(entry);
      if (node.name && !this._minor.has(entry.key)) {
        // Its own frame: +Y along the bone (to its first child; a last bone carries on from its parent).
        const along = children.length ? children[0].position.clone() : node.position.clone().applyQuaternion(entry.rest.clone().invert());
        const frame = along.lengthSq() > 1e-12 ? new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), along.normalize()) : new THREE.Quaternion();
        this._minor.set(entry.key, { bone: node, rest: entry.rest, frame, group: entry.group, length: children.length ? children[0].position.length() : node.position.length() * 0.5 });
      }
    });
    // Pointers, as directions in each bone's own frame (the model faces +Z in root space at rest).
    const rootQ = this.root.getWorldQuaternion(new THREE.Quaternion());
    const inBone = (bone, dirRoot) => dirRoot.clone().applyQuaternion(rootQ).applyQuaternion(bone.getWorldQuaternion(new THREE.Quaternion()).invert()).normalize();
    const at = bone => this.root.worldToLocal(bone.getWorldPosition(new THREE.Vector3()));
    const forward = new THREE.Vector3(0, 0, 1);
    const hand = s => {
      const bone = this.bones[`${s}Hand`];
      const palm = this.fineRig?.palms?.[s];
      if (palm) return [`${s}Hand`, bone, palm.forward.clone(), 0.1, palm.normal.clone()];
      return [`${s}Hand`, bone, inBone(bone, at(bone).sub(at(this.bones[`${s}Forearm`]))), 0.1, null];
    };
    this._pointerSpec = [
      ['head', this.bones.head, inBone(this.bones.head, forward), 0.14, null],
      hand('l'), hand('r'),
      ['lFoot', this.bones.lFoot, inBone(this.bones.lFoot, forward), 0.14, null],
      ['rFoot', this.bones.rFoot, inBone(this.bones.rFoot, forward), 0.14, null]
    ];
  }

  _ghostPointers() { return this._pointerSpec ?? []; }

  // ------------------------------------------- bone locations (Rig view) --
  /**
   * Bones moved a few mm (JointLimits.offsetsFor): mm in the character's own axes at rest, turned into
   * the bone's parent space once (so the move rides with the parent as it turns). The hips' position is
   * set every frame by the retarget, so its move is added on top; other bones go back to where the model has them.
   */
  _applyOffsets() {
    const source = WireframeHumanoid.limitSource;
    if (!source || !this._restBasis) return;
    if (this._offsetVersion !== source.version || this._offsetPackage !== this.package) {
      this._offsetVersion = source.version;
      this._offsetPackage = this.package;
      for (const bone of this._offsetBones ?? []) if (bone !== this.bones.hips) bone.position.copy(this._restBasis.get(bone).position);
      const byBone = new Map();
      const entry = bone => {
        if (!byBone.has(bone)) byBone.set(bone, { bone, local: new THREE.Vector3(), axes: null });
        return byBone.get(bone);
      };
      for (const [name, mm] of Object.entries(source.offsetsFor(this.package))) {
        const bone = this.model.getObjectByName(name);
        const basis = bone?.isBone && this._restBasis.get(bone);
        if (!basis) continue;
        entry(bone).local.copy(new THREE.Vector3(...mm).multiplyScalar(0.001).applyMatrix3(basis.toParent));
      }
      // Unlocked moves: one parent-space vector per mm along each of the character's axes.
      this._movable = new Map(); // bone name -> { bone, axes: { x: [min, max] }, unit: { x: Vector3 } }
      for (const [name, axes] of Object.entries(source.movesFor(this.package))) {
        const bone = this.model.getObjectByName(name);
        const basis = bone?.isBone && this._restBasis.get(bone);
        if (!basis || !Object.keys(axes).length) continue;
        const unit = {};
        for (const axis of Object.keys(axes)) unit[axis] = new THREE.Vector3(axis === 'x' ? 0.001 : 0, axis === 'y' ? 0.001 : 0, axis === 'z' ? 0.001 : 0).applyMatrix3(basis.toParent);
        this._movable.set(name, { bone, axes, unit });
        entry(bone).axes = this._movable.get(name);
      }
      this._offsetList = [...byBone.values()];
      this._offsetBones = this._offsetList.map(o => o.bone);
    }
    const moves = this._movable?.size ? this.moveValues() : null;
    const local = new THREE.Vector3();
    for (const { bone, local: offset, axes } of this._offsetList) {
      local.copy(offset);
      const mm = axes && moves[bone.name];
      if (mm) {
        ['x', 'y', 'z'].forEach((axis, i) => {
          const range = axes.axes[axis];
          if (range && mm[i]) local.addScaledVector(axes.unit[axis], THREE.MathUtils.clamp(mm[i], range[0], range[1]));
        });
      }
      if (bone === this.bones.hips) bone.position.add(local);
      else bone.position.copy(this._restBasis.get(bone).position).add(local);
    }
  }

  // ------------------------------------------- animated bone moves (MR) --
  /** Bones unlocked for moving (Rig view): [{ name, bone, axes: { x: [min, max] } }], clothes taken off left out. */
  movableBones() {
    this._applyOffsets();
    return [...(this._movable?.values() ?? [])].filter(m => this.boneShown?.(m.bone) !== false).map(({ bone, axes }) => ({ name: bone.name, bone, axes }));
  }

  /** Bone moves now (mm along the character's axes): the pose's (blended between keyframes), then any set by hand. */
  moveValues() {
    const pose = this.pose ?? {};
    const values = {};
    if (pose.frames?.length) {
      const { a, b, t } = this._frameBlend(pose, this._clock);
      for (const name of new Set([...Object.keys(a.move ?? {}), ...Object.keys(b.move ?? {})])) {
        const va = a.move?.[name] ?? [0, 0, 0], vb = b.move?.[name] ?? [0, 0, 0];
        values[name] = va.map((v, i) => v + (vb[i] - v) * t);
      }
    } else Object.assign(values, pose.move);
    return Object.assign(values, this._heldMove);
  }

  /**
   * A movable bone's line(s) in the world: where it sits with no move (origin) and one world vector per mm
   * for each unlocked axis. Null if it can't move.
   */
  moveFrame(name) {
    const m = this._movable?.get(name);
    if (!m) return null;
    const parent = m.bone.parent;
    parent.updateWorldMatrix(true, false);
    const offset = this._offsetList.find(o => o.bone === m.bone)?.local ?? new THREE.Vector3();
    const base = m.bone === this.bones.hips ? m.bone.position.clone().sub(this._moveLocal(m)) : this._restBasis.get(m.bone).position.clone().add(offset);
    const origin = base.applyMatrix4(parent.matrixWorld);
    const linear = new THREE.Matrix3().setFromMatrix4(parent.matrixWorld);
    const axes = {};
    for (const [axis, range] of Object.entries(m.axes)) axes[axis] = { range, unit: m.unit[axis].clone().applyMatrix3(linear) };
    return { origin, axes };
  }

  _moveLocal(m) {
    const mm = this.moveValues()[m.bone.name];
    const out = new THREE.Vector3();
    if (!mm) return out;
    ['x', 'y', 'z'].forEach((axis, i) => { if (m.axes[axis] && mm[i]) out.addScaledVector(m.unit[axis], THREE.MathUtils.clamp(mm[i], ...m.axes[axis])); });
    return out;
  }

  /** Move a bone by hand to the point nearest worldPoint it can reach (locked axes stay put). Returns mm [x, y, z]. */
  moveBoneTowards(name, worldPoint) {
    const frame = this.moveFrame(name);
    if (!frame) return null;
    const delta = worldPoint.clone().sub(frame.origin);
    const mm = [0, 0, 0];
    // The axes are at right angles in the character's frame, so each is its own projection.
    ['x', 'y', 'z'].forEach((axis, i) => {
      const a = frame.axes[axis];
      if (!a) return;
      const v = delta.dot(a.unit) / Math.max(a.unit.lengthSq(), 1e-12);
      mm[i] = Math.round(THREE.MathUtils.clamp(v, a.range[0], a.range[1]) * 10) / 10;
    });
    if (mm.every(v => v === 0)) delete this._heldMove[name];
    else this._heldMove[name] = mm;
    return mm;
  }

  _captureMove() {
    const values = Object.fromEntries(Object.entries(this.moveValues()).filter(([name, v]) => this._movable?.has(name) && v.some(n => Math.abs(n) >= 0.1)).map(([name, v]) => [name, v.map(n => Math.round(n * 10) / 10)]));
    return Object.keys(values).length ? values : null;
  }

  /** Where a bone sits in the character's own frame (root space, metres). */
  boneRestBasis(bone) { return this._restBasis?.get(bone) ?? null; }

  // --------------------------------------------- minor bones: frame + limits --
  /** A minor bone ('x:<bone>'): { bone, rest, frame, group, length }, or null. */
  minorBone(key) { return this._minor?.get(key) ?? null; }
  get minorBones() { return [...(this._minor?.keys() ?? [])]; }

  /** Its local rotation → { x, z, y } degrees from rest, in its own frame. */
  minorAngles(key, q = this.minorBone(key)?.bone.quaternion) {
    const m = this.minorBone(key);
    if (!m) return { x: 0, z: 0, y: 0 };
    return decompose(this._toMinorFrame(m, q));
  }

  /** { x, z, y } degrees from rest → its local rotation. */
  minorRotation(key, angles) {
    const m = this.minorBone(key);
    const f = compose(angles);
    return m.rest.clone().multiply(m.frame).multiply(f).multiply(m.frame.clone().invert());
  }

  _toMinorFrame(m, q) {
    return m.frame.clone().invert().multiply(m.rest.clone().invert()).multiply(q).multiply(m.frame);
  }

  minorLimits(key) {
    const m = this.minorBone(key);
    return m ? (WireframeHumanoid.limitSource ??= new JointLimits(null)).of(this.package, key, m.group) : null;
  }

  /** A minor bone's local rotation set by a drag, kept inside its limits. */
  _limitMinor(key, q) {
    const m = this.minorBone(key);
    if (!m) return q;
    const limited = this._limit(key, this._toMinorFrame(m, q), this.minorLimits(key));
    return m.rest.clone().multiply(m.frame).multiply(limited).multiply(m.frame.clone().invert());
  }

  /**
   * Fingers, jaw, eyes (posed by curl / spread, hand shapes…) and hair, skirt… (saved turns), inside the
   * limits. The finger / face defaults are guesses in each bone's own frame, so for those only the ranges
   * set for this character (Rig view or manifest) count.
   */
  _limitBones() {
    if (!WireframeHumanoid.limitsOn || !this._minor) return;
    const source = WireframeHumanoid.limitSource ??= new JointLimits(null);
    const fit = (key, limits) => {
      const m = this._minor.get(key);
      const frame = this._toMinorFrame(m, m.bone.quaternion);
      this._clampHard(key, frame, limits);
      m.bone.quaternion.copy(m.rest).multiply(m.frame).multiply(frame).multiply(m.frame.clone().invert());
    };
    if (this._fineLimits?.version !== source.version) {
      const rig = this.fineRig;
      const bones = [...Object.values(rig?.fingers ?? {}).flatMap(f => f.bones), ...(rig?.eyes ?? []).map(e => e.bone), ...(rig?.jaw ? [rig.jaw] : [])];
      const list = [];
      for (const bone of bones) {
        const key = `x:${bone.name}`, m = this._minor.get(key);
        if (m?.bone !== bone) continue;
        const set = AXES.filter(axis => source.isChanged(this.package, key, axis, m.group));
        if (!set.length) continue;
        const limits = this.minorLimits(key);
        list.push([key, Object.fromEntries(AXES.map(axis => [axis, set.includes(axis) ? limits[axis] : [-180, 180]]))]);
      }
      this._fineLimits = { version: source.version, list };
    }
    for (const [key, limits] of this._fineLimits.list) fit(key, limits);
    for (const name of this._extraApplied) {
      const key = `x:${name}`;
      if (this._minor.get(key)?.bone === this._extraBones.get(name)?.bone) fit(key, this.minorLimits(key));
    }
  }

  /** A body joint's rotation read off the model's own bones, in the driver's terms (so the limits apply to it). */
  _shownTurn(joint) {
    const turn = name => {
      const q = this._figureQuaternion(this.bones[name], this.model).multiply(this._restInverse(name));
      return this._calib[name] ? q.multiply(this._calib[name].clone().invert()) : q;
    };
    const parent = turn(JOINT_PARENT[joint]);
    return { parent, local: parent.clone().invert().multiply(turn(joint)) };
  }

  shownAngles(joint) { return decompose(this._shownTurn(joint).local); }

  /** Turn the model's own bone back inside the joint's limits, if it is outside. */
  _limitShown(joint) {
    if (!WireframeHumanoid.limitsOn) return;
    const { parent, local } = this._shownTurn(joint);
    const before = local.clone();
    this._clampHard(joint, local);
    if (before.equals(local)) return;
    const bone = this.bones[joint];
    const want = parent.multiply(local);
    if (this._calib[joint]) want.multiply(this._calib[joint]);
    want.multiply(this._rest[joint]);
    bone.quaternion.copy(this._figureQuaternion(bone.parent, this.model).invert().multiply(want)).normalize();
    bone.updateMatrixWorld(true);
  }

  limitState(end) {
    if (!end?.startsWith?.('x:')) return super.limitState(end);
    return this._limitHits.has(end) ? 'limit' : null;
  }

  _samplePointers() {
    const out = super._samplePointers();
    const rig = this.fineRig;
    if (rig?.eyes.length) {
      const from = rig._eyeCenter(new THREE.Vector3());
      const look = rig.pointWorld('eyes', this.fineValues(), new THREE.Vector3());
      const to = from.clone().lerp(look, 1.6);
      out.push({ key: 'eyes', from: this.root.worldToLocal(from), to: this.root.worldToLocal(to), palm: null });
    }
    return out;
  }

  /** { pos, tips: Map(bone -> root-space point), moved: Set(bone) } for the pose applied now. */
  _sampleBones() {
    const pos = new Map(), tips = new Map(), moved = new Set();
    const at = (bone, local) => this.root.worldToLocal(local ? bone.localToWorld(local.clone()) : bone.getWorldPosition(new THREE.Vector3()));
    for (const b of Object.values(this.bones)) if (b) pos.set(b, at(b));
    for (const g of this._ghostBones) {
      pos.set(g.bone, at(g.bone));
      if (g.tip) tips.set(g.bone, at(g.bone, g.tip));
      if (g.bone.quaternion.angleTo(g.rest) > GHOST_MOVED) moved.add(g.bone);
    }
    return { pos, tips, moved };
  }

  /** The ghost bones to draw for these moved bones: hidden groups and taken-off clothes left out. */
  ghostBoneList(moved) {
    return this._ghostBones.filter(g => moved.has(g.bone) && this.ghostGroupShown(g.group) && (!this._extraDots.has(g.key) || this._dotShown(g.key)));
  }

  /** Keyframe values only (nothing set by hand); mouth morphs and extra-bone bookkeeping put back. */
  sampleJoints(pose) {
    const saved = { fine: this._heldFine, extra: this._heldExtra, move: this._heldMove, applied: new Set(this._extraApplied), trackFine: this._trackFine, trackExtra: this._trackExtra };
    const morphs = (this.fineRig?.mouthMorphs ?? []).map(m => [m, m.mesh.morphTargetInfluences[m.index]]);
    this._heldFine = {};
    this._heldExtra = {};
    this._heldMove = {};
    this._trackFine = {};
    this._trackExtra = {};
    try { return super.sampleJoints(pose); } finally {
      this._heldFine = saved.fine;
      this._heldExtra = saved.extra;
      this._trackFine = saved.trackFine;
      this._trackExtra = saved.trackExtra;
      this._heldMove = saved.move;
      this._extraApplied = saved.applied;
      for (const [m, value] of morphs) m.mesh.morphTargetInfluences[m.index] = value;
    }
  }

  // -------------------------------------------------- extra bones ("All") --
  /**
   * Bones the body and finger rigs don't drive (hair, skirt, tail, ears,
   * accessories, fingers that weren't recognised): in "All" joints mode each
   * gets a dot on its child, and gripping it swings the bone so the child
   * follows the controller. Kept by bone name (pose / layout "extra"), so it
   * only means something on this model.
   */
  _setupExtraBones(pkg) {
    pkg.extraBones ??= findExtraBones(this.model, this.bones, pkg.fine);
    pkg.skippedBones ??= findSkippedBones(this.model, this.bones, pkg.extraBones);
    // 'x:<bone>' -> { bone, point, skipped }: the dot sits at `point` (in the bone's own space:
    // its child for purple dots, halfway along it / just past a tip for pink ones); gripping it swings the bone.
    this._extraDots = new Map();
    this._extraBones = new Map(); // bone name -> { bone, rest }
    const add = (name, point, skipped) => {
      const bone = this.model.getObjectByName(name);
      if (!bone || this._extraDots.has(`x:${name}`)) return;
      this._extraDots.set(`x:${name}`, { bone, point: new THREE.Vector3().fromArray(point), skipped });
      this._extraBones.set(name, { bone, rest: bone.quaternion.clone() });
    };
    for (const { child, parent } of pkg.extraBones) {
      const c = this.model.getObjectByName(child);
      if (c) add(parent, c.position.toArray(), false);
    }
    for (const { bone, point } of pkg.skippedBones) add(bone, point, true);
    this._extraApplied = new Set();
    // Bone groups (Bones tab): dot key -> group label from the bone's name ("Hair", "Face", "Skirt"…).
    const groups = groupBones([...this._extraBones.keys()]);
    this._dotGroups = new Map([...this._extraDots.keys()].map(key => [key, groups.get(key.slice(2))]));
  }

  /** Purple dots: bones nothing else moves (hair, skirt, tail…). Not for clothes taken off. */
  get extraGrabJoints() { return [...this._extraDots].filter(([key, d]) => !d.skipped && this._dotShown(key)).map(([key]) => key); }
  /** Pink dots: every other bone (helpers, finger segments, shoulders…): may do little, or fight the body rig. */
  get skippedGrabJoints() { return [...this._extraDots].filter(([key, d]) => d.skipped && this._dotShown(key)).map(([key]) => key); }

  /**
   * Which visible parts each bone (with the bones below it) moves: { mesh, slot }
   * per skinned mesh, or per material of a many-material mesh (MMD). Lets a
   * purple / pink dot hide when everything it moves is hidden (clothes off,
   * XPS alternate parts).
   */
  _boneParts() {
    if (this._bonePartsMap) return this._bonePartsMap;
    const own = new Map(); // bone -> Set of part keys
    const parts = new Map(); // key -> { mesh, slot }
    this.model.traverse(mesh => {
      if (!mesh.isSkinnedMesh) return;
      const geometry = mesh.geometry, index = geometry.attributes.skinIndex, weight = geometry.attributes.skinWeight;
      if (!index || !weight) return;
      const groups = Array.isArray(mesh.material) && geometry.groups.length ? geometry.groups : [{ start: 0, count: Infinity, materialIndex: undefined }];
      for (const group of groups) {
        const key = `${mesh.uuid}#${group.materialIndex ?? ''}`;
        parts.set(key, { mesh, slot: group.materialIndex });
        const vertices = new Set();
        const end = Math.min(group.start + group.count, geometry.index ? geometry.index.count : index.count);
        for (let i = group.start; i < end; i++) vertices.add(geometry.index ? geometry.index.getX(i) : i);
        for (const v of vertices) for (let k = 0; k < 4; k++) {
          if (weight.getComponent(v, k) <= 0.01) continue;
          const bone = mesh.skeleton.bones[index.getComponent(v, k)];
          if (!bone) continue;
          if (!own.has(bone)) own.set(bone, new Set());
          own.get(bone).add(key);
        }
      }
    });
    const all = new Map();
    const collect = node => {
      const set = new Set(own.get(node) ?? []);
      for (const child of node.children) for (const key of collect(child)) set.add(key);
      all.set(node, set);
      return set;
    };
    collect(this.model);
    this._bonePartsMap = { all, parts };
    return this._bonePartsMap;
  }

  /** A dot is shown unless every part its bone moves is hidden (clothes taken off, hidden alternate parts). */
  _dotShown(key) {
    if (this.hiddenGroups.size && this.hiddenGroups.has(this._dotGroups?.get(key))) return false;
    this._dotShownCache ??= new Map();
    if (this._dotShownCache.has(key)) return this._dotShownCache.get(key);
    const dot = this._extraDots.get(key);
    const shown = dot ? this.boneShown(dot.bone) : true;
    this._dotShownCache.set(key, shown);
    return shown;
  }
  /** False when every part this bone (with the bones below it) moves is hidden: clothes taken off, hidden alternate parts. */
  boneShown(bone) {
    const { all, parts } = this._boneParts();
    // A bone that moves nothing itself (a tip) goes with the nearest bone above it that does.
    let node = bone, keys = all.get(node);
    while (!keys?.size && node.parent && node !== this.model) { node = node.parent; keys = all.get(node); }
    if (!keys?.size) return true;
    return [...keys].some(k => {
      const { mesh, slot } = parts.get(k);
      for (let n = mesh; n && n !== this.root; n = n.parent) if (!n.visible) return false;
      return slot === undefined || mesh.material[slot]?.visible !== false;
    });
  }
  boneGroupOf(key) { return this._dotGroups?.get(key) ?? super.boneGroupOf(key); }

  /** Every dot that a bone group can hide (purple, pink, fingertips, face), not counting clothes taken off. */
  get groupableJoints() {
    const hidden = this.hiddenGroups;
    this.hiddenGroups = new Set(); // count dots in hidden groups too
    try { return [...super.groupableJoints, ...[...this._extraDots.keys()].filter(key => this._dotShown(key))]; }
    finally { this.hiddenGroups = hidden; }
  }

  hasExtraJoint(key) { return this._extraDots.has(key); }
  isSkippedJoint(key) { return !!this._extraDots.get(key)?.skipped; }

  _extraDotWorld(dot, target = new THREE.Vector3()) {
    return dot.bone.localToWorld(target.copy(dot.point));
  }

  grabJointWorld(joint, target = new THREE.Vector3()) {
    const dot = this._extraDots?.get(joint);
    if (dot) return this._extraDotWorld(dot, target);
    return super.grabJointWorld(joint, target);
  }

  /** Every extra / pink dot within maxDistance of point, nearest first. */
  nearbyExtraJoints(point, maxDistance) {
    const out = [];
    const p = new THREE.Vector3();
    for (const [key, dot] of this._extraDots) {
      if (this._drags.has(key) || !this._dotShown(key)) continue;
      const distance = this._extraDotWorld(dot, p).distanceTo(point);
      if (distance <= maxDistance) out.push({ joint: key, distance });
    }
    return out.sort((a, b) => a.distance - b.distance);
  }

  nearestExtraJoint(point, maxDistance) {
    return this.nearbyExtraJoints(point, maxDistance)[0] ?? null;
  }

  /** Extra bone rotations now: the pose's (slerped between keyframes), then any set by hand. */
  extraValues() {
    const pose = this.pose ?? {};
    const values = {};
    if (pose.frames?.length) {
      const { a, b, t } = this._frameBlend(pose, this._clock);
      for (const name of new Set([...Object.keys(a.extra ?? {}), ...Object.keys(b.extra ?? {})])) {
        const rest = this._extraBones.get(name)?.rest;
        if (!rest) continue;
        const qa = a.extra?.[name] ? new THREE.Quaternion().fromArray(a.extra[name]) : rest.clone();
        const qb = b.extra?.[name] ? new THREE.Quaternion().fromArray(b.extra[name]) : rest;
        values[name] = qa.slerp(qb, t).toArray();
      }
    } else Object.assign(values, pose.extra);
    return Object.assign(values, this._heldExtra, this._trackExtra);
  }

  _applyExtra() {
    const values = this.extraValues();
    for (const name of this._extraApplied) {
      if (!values[name]) this._extraBones.get(name)?.bone.quaternion.copy(this._extraBones.get(name).rest);
    }
    this._extraApplied.clear();
    for (const [name, q] of Object.entries(values)) {
      const entry = this._extraBones.get(name);
      if (!entry) continue; // another model's bone
      entry.bone.quaternion.fromArray(q);
      this._extraApplied.add(name);
    }
    this._limitBones();
  }

  /** Swing the bone so its dot heads for the controller. */
  _solveExtra(drag) {
    const dot = this._extraDots.get(drag.end);
    if (drag.raw) dot.bone.quaternion.copy(drag.raw); // aim from where the hand asked, not where the limit held it
    const aimed = this._aimExtra(drag.end, drag.target);
    if (!aimed) return;
    drag.raw = aimed.raw;
    this._heldExtra[dot.bone.name] = aimed.q.toArray().map(v => +v.toFixed(5));
  }

  /** Swing an extra dot's bone so the dot heads for a world point (within its limits); sets it, returns { q, raw } or null. */
  _aimExtra(key, target) {
    const dot = this._extraDots.get(key);
    const bone = dot.bone;
    bone.updateWorldMatrix(true, false);
    const from = bone.getWorldPosition(new THREE.Vector3());
    const now = this._extraDotWorld(dot).sub(from);
    const want = target.clone().sub(from);
    if (now.lengthSq() < 1e-10 || want.lengthSq() < 1e-10) return null;
    const delta = new THREE.Quaternion().setFromUnitVectors(now.normalize(), want.normalize());
    const up = bone.parent.getWorldQuaternion(new THREE.Quaternion());
    const raw = up.clone().invert().multiply(delta).multiply(up).multiply(bone.quaternion).normalize();
    const q = this._limitMinor(key, raw.clone());
    bone.quaternion.copy(q);
    bone.updateMatrixWorld(true);
    return { q, raw };
  }

  canLink(joint) { return super.canLink(joint) || !!this.fineRig?.has(joint) || !!this._extraDots?.has(joint); }
  canAnchor(joint) { return super.canAnchor(joint) || !!this.fineRig?.has(joint) || !!this._extraDots?.has(joint); }

  /** Spots are read off the model, so only once it has been posed this frame (see update). */
  _settlePins() { if (this._modelPosed) super._settlePins(); }

  /**
   * Put the model's hand / foot exactly on a point by a small turn at the
   * elbow / knee and shoulder / hip (the driver got it there up to breathing
   * and proportions). The hand / foot keeps the way it faces. No more than
   * 3 cm: further off it is held back by a limit or out of reach. Never past a joint limit.
   */
  _landLimb(end, point) {
    const { root, mid } = WireframeHumanoid.limb(end);
    const bones = [this.bones[root], this.bones[mid], this.bones[end]];
    const [a, m, e] = bones.map(bone => bone.getWorldPosition(new THREE.Vector3()));
    const off = point.clone().sub(e);
    if (off.length() < 1e-5) return;
    const before = { miss: off.length(), turns: bones.map(bone => bone.quaternion.clone()) };
    const want = e.clone().add(off.clampLength(0, 0.03 * this.scale));
    const faces = bones[2].getWorldQuaternion(new THREE.Quaternion());
    const turn = (bone, q) => {
      const up = bone.parent.getWorldQuaternion(new THREE.Quaternion());
      bone.quaternion.premultiply(up.clone().invert().multiply(q).multiply(up));
      bone.updateMatrixWorld(true);
    };
    const l1 = a.distanceTo(m), l2 = m.distanceTo(e);
    const angle = d => Math.acos(THREE.MathUtils.clamp((l1 * l1 + l2 * l2 - d * d) / (2 * l1 * l2), -1, 1)); // at the elbow
    let now2 = angle(a.distanceTo(e));
    const axis = new THREE.Vector3().crossVectors(a.clone().sub(m), e.clone().sub(m));
    // Nearly straight (or a touch over-straight), which way it bends can't be read off the bones: it is the
    // joint's own hinge, so a limb drawn in always bends the right way, never backwards.
    const hinge = new THREE.Vector3(WireframeHumanoid.limb(end).flex, 0, 0).applyQuaternion(this.joints[mid].getWorldQuaternion(new THREE.Quaternion())).negate();
    if (axis.length() < 0.15 * l1 * l2) {
      if (axis.dot(hinge) < 0) now2 = 2 * Math.PI - now2;
      axis.copy(hinge);
    }
    const open = angle(a.distanceTo(want)) - now2;
    turn(bones[1], new THREE.Quaternion().setFromAxisAngle(axis.normalize(), open));
    const now = bones[2].getWorldPosition(new THREE.Vector3()).sub(a);
    turn(bones[0], new THREE.Quaternion().setFromUnitVectors(now.normalize(), want.sub(a).normalize()));
    this._limitShown(root);
    this._limitShown(mid);
    bones[2].quaternion.copy(bones[2].parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(faces));
    bones[2].updateMatrixWorld(true);
    // A nearly straight limb turns a lot for its last millimetre: stopped at a limit on the way it can end up further off than it was.
    if (bones[2].getWorldPosition(new THREE.Vector3()).distanceTo(point) > before.miss) {
      bones.forEach((bone, i) => bone.quaternion.copy(before.turns[i]));
      bones[0].updateMatrixWorld(true);
    } else this._limitShown(end);
  }

  /**
   * Hands whose fingertips are anchored (the hand itself not): the fingers
   * curl to their spots and the arm brings the hand to where they reach, so
   * the hand can't be pulled off them. Returns [[hand, what is still missing]].
   */
  _pinFingers() {
    const out = [];
    const tips = [...this._pins.keys()].filter(key => this.fineRig?.fingers[key] && this._pinned(key));
    if (!tips.length) return out;
    this._trackFine ??= {};
    for (const hand of ['lHand', 'rHand']) {
      const mine = tips.filter(key => key[0] === hand[0]);
      if (!mine.length) continue;
      if (!this._drags.has(hand) && !this._pinned(hand) && !this.track?.links?.[hand]) this._holdWorld(hand, this._pins.get(mine[0]).quaternion);
      this._bodyMoved();
      const reach = () => {
        this._tipsTo(mine, key => this._pins.get(key).point);
        const miss = new THREE.Vector3();
        for (const key of mine) miss.add(this._pins.get(key).point).sub(this.grabJointWorld(key, new THREE.Vector3()));
        return miss.divideScalar(mine.length);
      };
      let miss = reach();
      if (this._pinned(hand) || this.track?.links?.[hand]) continue; // the wrist has its own spot
      const faces = this._drags.has(hand) ? this._jointWorldQuaternion(hand) : this._pins.get(mine[0]).quaternion;
      for (let i = 0; i < 4 && miss.length() > 0.5e-3 * this.scale; i++) {
        this._limbTo(hand, this._jointWorld(hand, new THREE.Vector3()).add(miss), faces);
        miss = reach();
      }
      out.push([hand, miss]);
    }
    return out;
  }

  _tipsHeld(hand) { return [...this._pins.keys()].some(key => key[0] === hand[0] && !!this.fineRig?.fingers[key] && this._pinned(key)); }
  _tipError(hand) {
    return Math.max(0, ...[...this._pins.keys()].filter(key => key[0] === hand[0] && this.fineRig.fingers[key] && this._pinned(key))
      .map(key => this.grabJointWorld(key, new THREE.Vector3()).distanceTo(this._pins.get(key).point)));
  }

  /** How far anchored fingertips still are from their spots, per hand that is free to follow them. */
  _fingerMiss() {
    const out = [];
    for (const hand of ['lHand', 'rHand']) {
      if (this._limbEnds.has(hand)) continue;
      const tips = [...this._pins.keys()].filter(key => key[0] === hand[0] && this.fineRig?.fingers[key] && this._pinned(key));
      if (!tips.length) continue;
      const miss = new THREE.Vector3();
      for (const key of tips) miss.add(this._pins.get(key).point).sub(this.grabJointWorld(key, new THREE.Vector3()));
      out.push([hand, miss.divideScalar(tips.length)]);
    }
    return out;
  }

  /** Anchored fingertips, eyes, mouth and other bones onto their spots, on the posed model. True if any. */
  _solvePinBones() {
    const links = this.track?.links ?? {};
    const keys = [...this._pins.keys()].filter(key => !GRAB_JOINTS.includes(key) && this._pinned(key) && !links[key]);
    this._bonesTo(keys, key => this._pins.get(key).point);
    return keys.length > 0;
  }

  /**
   * Fingertips, mouth, eyes and other (purple / pink) bones linked to the item
   * track: each follows it like a hand-dragged dot would (bones nearest the
   * body first, so a hair chain aims root to tip). Worked out again every
   * frame into _trackFine / _trackExtra (never kept).
   */
  _solveTrackBones(ghost = false) {
    const links = this.track?.links;
    if (!links || this.hidden) return false;
    const keys = Object.keys(links).filter(key => (this.fineRig?.has(key) || this._extraDots.has(key)) && (ghost || !this._drags.has(key)));
    if (!keys.length) return false;
    const place = this.trackPlace();
    if (!place) return false;
    const world = this._trackWorld(place, new THREE.Matrix4());
    this._bonesTo(keys, key => new THREE.Vector3().fromArray(links[key].p).multiplyScalar(this.scale).applyMatrix4(world));
    return true;
  }

  /** Aim fine / extra dots at world points, into _trackFine / _trackExtra. */
  _bonesTo(keys, target) {
    if (!keys.length) return;
    const depth = key => { let d = 0; for (let n = this._extraDots.get(key)?.bone; n; n = n.parent) d++; return d; };
    const bones = keys.filter(key => this._extraDots.has(key)).sort((a, b) => depth(a) - depth(b));
    this._trackFine ??= {};
    this._trackExtra ??= {};
    for (const key of bones) {
      const aimed = this._aimExtra(key, target(key));
      if (aimed) this._trackExtra[this._extraDots.get(key).bone.name] = aimed.q.toArray();
    }
    const tips = keys.filter(key => this.fineRig?.fingers[key]);
    if (tips.length) this._tipsTo(tips, target);
    const fine = keys.filter(key => this.fineRig?.has(key) && !tips.includes(key));
    if (fine.length) {
      const values = this.fineValues();
      for (const key of fine) {
        const point = this.fineRig.pointWorld(key, values, new THREE.Vector3());
        const value = this.fineRig.solve(key, target(key), this.fineRig.startDrag(key, values, point), values, true);
        if (value) { this._trackFine[key] = value; values[key] = value; }
      }
    }
  }

  /**
   * Curl / spread fingers so their tips land on world points, into _trackFine.
   * The solver takes fingers as straight at rest; what it misses by on the
   * real bones is aimed off, and the nearest try (or leaving it) is kept.
   */
  _tipsTo(keys, target) {
    const values = this.fineValues();
    const p = new THREE.Vector3();
    const tries = keys.map(key => ({ key, want: target(key).clone(), aim: target(key).clone(), best: Infinity, value: null }));
    for (let i = 0; i < 4; i++) {
      this.fineRig.apply(values);
      let done = true;
      for (const tip of tries) {
        const miss = tip.want.clone().sub(this.fineRig.pointWorld(tip.key, values, p));
        if (miss.length() < tip.best) { tip.best = miss.length(); tip.value = values[tip.key] ?? [0, 0]; }
        if (tip.best < 0.0003) { values[tip.key] = tip.value; continue; }
        done = false;
        if (i) tip.aim.add(miss);
        values[tip.key] = this.fineRig.solve(tip.key, tip.aim, null, values, true);
      }
      if (done) break;
    }
    for (const { key, value } of tries) this._trackFine[key] = values[key] = value;
    this.fineRig.apply(values);
  }

  _captureExtra() {
    const values = this.extraValues();
    return Object.keys(values).length ? structuredClone(values) : null;
  }

  // ---------------------------------------------------- breathing, blinks --
  /**
   * Blinks: the model's own eye-close morph (VRM blink expression, VRoid
   * Fcl_EYE_Close, MMD まばたき, ARKit eyeBlink…), found at load. Breathing:
   * the chest bone (just below the neck) swells a little; its children are
   * scaled back so only the chest itself changes size.
   */
  _setupLife(pkg) {
    const meshes = [];
    this.model.traverse(node => { if (node.isMesh) meshes.push(node); });
    this._blinkTargets = (pkg.blinks ?? []).map(b => ({ mesh: meshes[b.mesh], index: b.index, weight: b.weight }))
      .filter(b => b.mesh?.morphTargetInfluences);
    const meshList = meshes;
    const mouth = (pkg.mouth ?? []).map(b => ({ mesh: meshList[b.mesh], index: b.index, weight: b.weight })).filter(b => b.mesh?.morphTargetInfluences);
    this.fineRig = new FineRig(this, pkg.fine, mouth);
    const neck = this.bones.neck;
    this._chest = neck?.parent?.isBone && neck.parent !== this.bones.hips ? neck.parent : this.bones.spine;
  }

  _applyBlink(amount) {
    super._applyBlink(amount);
    for (const { mesh, index, weight } of this._blinkTargets ?? []) mesh.morphTargetInfluences[index] = amount * weight;
  }

  get canBlink() { return !!this._blinkTargets?.length; }

  _breatheChest() {
    const chest = this._chest;
    if (!chest) return;
    const s = 1 + 0.025 * this.breathAmount;
    chest.scale.setScalar(s);
    for (const child of chest.children) if (child.isBone) child.scale.setScalar(1 / s);
  }

  _figureQuaternion(node, space, target = new THREE.Quaternion()) {
    const spaceQ = space.getWorldQuaternion(new THREE.Quaternion()).invert();
    return target.multiplyQuaternions(spaceQ, node.getWorldQuaternion(new THREE.Quaternion()));
  }

  _modelPosition(node, target = new THREE.Vector3()) {
    return this.model.worldToLocal(node.getWorldPosition(target));
  }

  _calibrate() {
    this.model.updateMatrixWorld(true);
    this._rest = {};
    this._calib = {};
    for (const joint of JOINTS) this._rest[joint] = this._figureQuaternion(this.bones[joint], this.model);
    for (const [joint, child] of Object.entries(LIMB_CHILD)) {
      const dir = this._modelPosition(this.bones[child]).sub(this._modelPosition(this.bones[joint])).normalize();
      this._calib[joint] = new THREE.Quaternion().setFromUnitVectors(dir, DOWN);
    }
    for (const [joint, like] of Object.entries(CALIBRATE_LIKE)) this._calib[joint] = this._calib[like];
    this._restHips = this._modelPosition(this.bones.hips);

    // Let seated poses bend the legs using this model's real leg lengths.
    const toDriver = this.model.scale.x / this.scale;
    const length = (a, b) => this._modelPosition(this.bones[a]).distanceTo(this._modelPosition(this.bones[b])) * toDriver;
    this.legs = { thigh: length('lThigh', 'lShin'), shin: length('lShin', 'lFoot') };
    // Head size (bone to top of hair) for sizing head accessories.
    this._headLength = (this.package.nativeHeight - this._modelPosition(this.bones.head).y) * this.model.scale.x;
  }

  _applyOffset(v) {
    super._applyOffset(v);
    this.model?.position.copy(v);
  }

  /** Grab points sit on the model's own bones (not the hidden driver). */
  _jointWorld(name, target = new THREE.Vector3()) {
    return this.bones[name].getWorldPosition(target);
  }

  /** The model's limbs are longer or shorter than the driver's: scale the reach. */
  _driverTarget(end, worldTarget) {
    const chain = { lHand: ['lUpperArm', 'lForearm'], rHand: ['rUpperArm', 'rForearm'], lFoot: ['lThigh', 'lShin'], rFoot: ['rThigh', 'rShin'] }[end];
    const world = (node, v = new THREE.Vector3()) => node.getWorldPosition(v);
    const reach = nodes => world(nodes[0]).distanceTo(world(nodes[1])) + world(nodes[1]).distanceTo(world(nodes[2]));
    const model = [this.bones[chain[0]], this.bones[chain[1]], this.bones[end]];
    const driver = [this.joints[chain[0]], this.joints[chain[1]], this.joints[end]];
    const ratio = reach(driver) / Math.max(reach(model), 1e-4);
    return world(driver[0]).add(worldTarget.clone().sub(world(model[0])).multiplyScalar(ratio));
  }

  _bodyMoved() {
    this._retarget();
    this._applyOffsets();
  }

  _afterSample() {
    this._retarget();
    this.fineRig?.apply(this.fineValues());
    this._applyExtra();
    this._applyOffsets();
  }

  update(delta, viewerPosition) {
    this._modelPosed = false;
    super.update(delta, viewerPosition);
    this._modelPosed = true;
    this._trackFine = {};
    this._trackExtra = {};
    this._retarget();
    this.fineRig?.apply(this.fineValues());
    this._applyExtra();
    this._applyOffsets();
    this._breatheChest();
    // Breathing has moved the shoulders: hands / feet on a spot or on the item go exactly there, then their fingers.
    for (const [end, point] of this._limbEnds) this._landLimb(end, point);
    const linked = this._solveTrackBones();
    if (this._solvePinBones() || linked) {
      this.fineRig?.apply(this.fineValues());
      this._applyExtra();
    }
    for (const [hand, miss] of this._fingerMiss()) this._landLimb(hand, this._jointWorld(hand, new THREE.Vector3()).add(miss));
    this._updateAnchors();
    this._settlePins();
  }

  // ------------------------------------------------------ accessory slots --
  /**
   * Accessories follow the model's visible bones (not the hidden driver).
   * Each slot gets an anchor under the companion root, re-aligned every
   * frame to its bone but oriented like the figure at rest (+Y up, +Z
   * forward) and without the bone's scale, so offsets read the same on
   * every model.
   */
  getSlotAnchor(slot) {
    const joints = { head: 'head', neck: 'neck', back: 'spine', lHand: 'lHand', rHand: 'rHand' };
    const joint = joints[slot];
    if (!joint) return null;
    if (!this._anchors[slot]) {
      const anchor = new THREE.Group();
      anchor.matrixAutoUpdate = false;
      anchor.userData.joint = joint;
      this.root.add(anchor);
      this._anchors[slot] = anchor;
      this._updateAnchors();
    }
    const k = this.height / 1.75;
    const base = {
      head: { center: [0, this._headLength * 0.5, 0], radius: this._headLength * 0.5 },
      neck: { center: [0, 0.04 * k, 0], radius: 0.06 * k },
      back: { center: [0, 0.3 * k, -0.12 * k], radius: 0.16 * k },
      lHand: { center: [0, -0.05 * k, 0], radius: 0.05 * k },
      rHand: { center: [0, -0.05 * k, 0], radius: 0.05 * k }
    }[slot];
    return this._tuneSlot(slot, { parent: this._anchors[slot], center: new THREE.Vector3(...base.center), radius: base.radius });
  }

  /** Items at a body joint ride on an anchor at the model's bone (oriented like the figure, no scale). */
  itemAnchor(joint) {
    if (!this.bones[joint]) return null;
    const key = `item:${joint}`;
    if (!this._anchors[key]) {
      const anchor = new THREE.Group();
      anchor.name = key;
      anchor.matrixAutoUpdate = false;
      anchor.userData.joint = joint;
      this.root.add(anchor);
      this._anchors[key] = anchor;
      this._updateAnchors();
    }
    return this._anchors[key];
  }

  /** The model's other bones (hair, tail, helpers: the purple and pink dots) for items: by name. */
  boneNode(name) { return this._extraBones?.get(name)?.bone ?? null; }
  itemBoneNames() { return [...(this._extraBones?.keys() ?? [])]; }

  _updateAnchors() {
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    for (const anchor of Object.values(this._anchors)) {
      const joint = anchor.userData.joint;
      this._figureQuaternion(this.bones[joint], this.model, q).multiply(this._restInverse(joint));
      this.root.worldToLocal(this.bones[joint].getWorldPosition(p));
      anchor.matrix.compose(p, q, ONE);
      anchor.matrixWorldNeedsUpdate = true;
    }
  }

  _restInverse(joint) {
    this._restInv ??= {};
    return (this._restInv[joint] ??= this._rest[joint].clone().invert());
  }

  // --------------------------------------------------------------- outfit --
  /** Per-companion copy of the outfit material with zone recolouring. */
  _setupOutfit(outfit) {
    this._outfitUniforms = outfit.zones.map(zone => ({
      color: { value: new THREE.Color() }, on: { value: 0 }, ref: { value: zone.refLuminance }
    }));
    const materials = new Map();
    const swap = material => {
      if (!material) return material;
      const name = material.name;
      const zones = outfit.zones.map((zone, i) => i)
        .filter(i => (outfit.zones[i].materials ? materialMatches(outfit.zones[i], name) : name === outfit.material));
      if (!zones.length) return material;
      if (!materials.has(material)) materials.set(material, makeOutfitMaterial(material, outfit, zones, this._outfitUniforms, this.packageId));
      return materials.get(material);
    };
    this.model.traverse(node => {
      if (!node.isMesh || !node.material) return;
      // MMD models keep every material of the model on one mesh, as a list.
      node.material = Array.isArray(node.material) ? node.material.map(swap) : swap(node.material);
    });
    this._outfitMaterials = [...materials.values()];
  }

  _applyOutfitColor(zoneId, color) {
    const index = this.outfitZones.findIndex(zone => zone.id === zoneId);
    const uniforms = this._outfitUniforms?.[index];
    if (!uniforms) return;
    uniforms.on.value = color ? 1 : 0;
    if (color) uniforms.color.value.set(color);
  }

  // -------------------------------------------------------------- clothes --
  get garments() { return this.package.garments ?? []; }

  /** Clothes are found on the template by traversal index; the clone traverses in the same order. */
  _setupGarments(garments) {
    const nodes = [];
    this.model.traverse(node => nodes.push(node));
    this._garmentParts = {};
    this._garmentMaterials = [];
    for (const garment of garments) {
      this._garmentParts[garment.id] = garment.parts.map(({ node, slot }) => {
        const mesh = nodes[node];
        if (slot === null || slot === undefined) return { mesh };
        // One mesh, many materials (MMD): hide that material only, on a copy owned by this companion.
        if (!this._ownsMaterialList?.has(mesh)) {
          mesh.material = mesh.material.slice();
          (this._ownsMaterialList ??= new Set()).add(mesh);
        }
        const material = mesh.material[slot];
        if (!this._outfitMaterials?.includes(material) && !this._garmentMaterials.includes(material)) {
          mesh.material[slot] = material.clone();
          this._garmentMaterials.push(mesh.material[slot]);
        }
        return { mesh, slot };
      });
      this._applyGarment(garment.id, garment.worn);
    }
  }

  _applyGarment(id, worn) {
    this._dotShownCache?.clear(); // dots of bones that only move this garment hide / show with it
    for (const { mesh, slot } of this._garmentParts?.[id] ?? []) {
      if (slot === undefined) mesh.visible = worn;
      else mesh.material[slot].visible = worn;
    }
  }

  _retarget() {
    const pose = this.pose ?? {};
    // Hips height: standing poses keep the model's own hip height; seated and
    // lying poses follow the driver so the hips land on the surface.
    const hips = this.bones.hips;
    const target = this._restHips.clone();
    if (pose.seated || pose.hipsHeight < 0.5) {
      target.y = this._modelPosition(this.joints.hips).y;
    } else if (pose.hipsHeight) {
      target.y *= pose.hipsHeight / 0.95;
    }
    hips.position.copy(hips.parent.worldToLocal(this.model.localToWorld(target)));

    // Turns in the model's own space, multiplied up from the local ones: this runs many times a
    // frame while anchors hold a body being moved, and reading them off world matrices is slow.
    // (A mirrored bone, negative scale, can't be done that way.)
    this._mirrored ??= JOINTS.some(joint => {
      for (let node = this.bones[joint]; node && node !== this.model; node = node.parent) if (Math.min(node.scale.x, node.scale.y, node.scale.z) < 0) return true;
      return false;
    });
    const turnIn = (node, space, out) => {
      if (this._mirrored) return this._figureQuaternion(node, space, out);
      out.identity();
      for (; node && node !== space; node = node.parent) out.premultiply(node.quaternion);
      return out;
    };
    const want = this._wantQ ??= new THREE.Quaternion(), parentQ = this._parentQ ??= new THREE.Quaternion();
    for (const joint of JOINTS) {
      const bone = this.bones[joint];
      turnIn(this.joints[joint], this.figure, want);
      if (this._calib[joint]) want.multiply(this._calib[joint]);
      want.multiply(this._rest[joint]);
      turnIn(bone.parent, this.model, parentQ);
      bone.quaternion.copy(parentQ.invert().multiply(want)).normalize();
    }
  }

  dispose() {
    // Geometry, materials and textures are shared with the cached template;
    // only the per-companion outfit materials belong to this instance.
    this._outfitMaterials?.forEach(material => material.dispose());
    this._garmentMaterials?.forEach(material => material.dispose());
    this.root.remove(this.model);
    super.dispose();
  }
}

const ONE = new THREE.Vector3(1, 1, 1);

/**
 * Models carry no reliable unit: FBX exports are often in centimetres,
 * some in millimetres. Read heights that can't be a person in metres as
 * those units; anything else odd becomes 1.65 m. "appearance.height" in a
 * manifest always wins.
 */
function plausibleHeight(height) {
  if (height >= 0.3 && height <= 3) return height;
  if (height >= 30 && height <= 300) return height / 100;
  if (height >= 300 && height <= 3000) return height / 1000;
  return 1.65;
}
const CHANNELS = { r: 'r', g: 'g', b: 'b', a: 'a' };

/**
 * Outfit zones for models: each zone either has a mask image (painted over
 * the model's texture; one colour channel per zone, so one PNG holds up to
 * three zones) or a "match" colour that selects texels close to it.
 * The average brightness of each zone is measured so the chosen swatch
 * colour lands exactly on the zone's average and its shading is kept.
 */
async function loadOutfit(pkg, model, boneMap) {
  const outfit = { ...pkg.manifest.outfit };
  let base = null;
  if (outfit.zones.some(zone => !zone.materials)) {
    if (!outfit.material || outfit.material === 'auto') outfit.material = guessClothingMaterial(model, boneMap);
    model.traverse(node => { for (const m of materialList(node)) if (!base && m.name === outfit.material) base = m; });
    if (!base) throw new Error(`outfit.material "${outfit.material}" not found in the model`);
    if (!base.map) throw new Error(`outfit material "${outfit.material}" has no texture`);
  }
  const textureLoader = new THREE.TextureLoader();
  const masks = new Map();
  for (const zone of outfit.zones) {
    if (zone.mask && !masks.has(zone.mask)) {
      const texture = await textureLoader.loadAsync(new URL(zone.mask, pkg.folder).href);
      texture.flipY = false; // glTF UV convention
      texture.colorSpace = THREE.NoColorSpace;
      masks.set(zone.mask, texture);
    }
  }
  const basePixels = base ? readPixels(base.map.image, 512) : null;
  const zones = outfit.zones.map(zone => {
    if (zone.materials) return { ...zone, refLuminance: materialLuminance(model, zone) };
    const mask = zone.mask ? readPixels(masks.get(zone.mask).image, 512) : null;
    return { ...zone, refLuminance: zoneLuminance(basePixels, mask, zone) };
  });
  const maskList = [...masks.keys()];
  return { material: outfit.material, zones, masks: maskList.map(key => masks.get(key)), maskIndex: Object.fromEntries(maskList.map((k, i) => [k, i])) };
}

/**
 * Whole-material zones: { "materials": ["Tops", "Onepiece"] } recolours every
 * material whose name contains one of the strings (any case). VRoid exports
 * (.vrm, or .glb converted from one) keep each garment in its own material,
 * named like "N00_002_01_Tops_01_CLOTH", so these need no mask.
 */
const materialList = node => (!node.isMesh || !node.material ? [] : Array.isArray(node.material) ? node.material : [node.material]);
const materialMatches = (zone, name) => zone.materials.some(part => (name ?? '').toLowerCase().includes(part.toLowerCase()));

// English (VRoid), Japanese and Chinese (MMD) garment material names.
const GARMENTS = [
  { id: 'top', label: 'Top', materials: ['tops', 'onepiece', 'one_piece', 'dress', 'shirt', 'jacket', 'coat', 'outer', '服', '上衣', 'シャツ', 'ジャケット'] },
  { id: 'bottom', label: 'Bottom', materials: ['bottoms', 'skirt', 'pants', 'shorts', 'trousers', '裙', 'スカート', 'ズボン', '裤', 'パンツ'] },
  { id: 'shoes', label: 'Legs & shoes', materials: ['shoes', 'boots', 'socks', 'legwear', '靴', '鞋', '袜', '腿', 'ニーソ', 'タイツ', 'ストッキング'] }
];

/** Outfit zones found from garment material names, for models without "outfit" in the manifest. */
function garmentZones(model) {
  const names = new Set();
  model.traverse(node => { for (const material of materialList(node)) if (material.name) names.add(material.name); });
  return GARMENTS.filter(zone => [...names].some(name => materialMatches(zone, name))).map(zone => ({ ...zone }));
}

/**
 * Clothes that can be taken off: separate meshes (or, on one-mesh models such
 * as MMD, separate materials) whose mesh or material name reads as a garment
 * (VRoid "N00_002_01_Tops_01_CLOTH", XPS "Skirt", MMD "スカート"), plus XPS
 * parts the model hides by default (alternates). Same-named parts merge into
 * one item. Clothes painted onto the body texture can't be found this way;
 * those are only recoloured. A manifest "garments" list replaces the search:
 *   [{ "id": "jacket", "label": "Jacket", "meshes": ["Coat"], "materials": ["Coat_mat"], "worn": true }]
 * Returns [{ id, label, worn, parts: [{ node: traversal index, slot? }] }].
 */
export function findGarments(root, manual) {
  const nodes = [];
  root.traverse(node => nodes.push(node));
  const skinned = nodes.some(node => node.isSkinnedMesh); // a model made of rigid pieces has no "props"
  const items = new Map();
  const add = (label, part, worn) => {
    const key = label.toLowerCase();
    if (!items.has(key)) items.set(key, { label, worn, parts: [] });
    const item = items.get(key);
    item.parts.push(part);
    item.worn &&= worn;
  };
  nodes.forEach((node, index) => {
    if (!node.isMesh || !node.material) return;
    const list = Array.isArray(node.material) ? node.material : null;
    if (manual) {
      for (const garment of manual) {
        const label = garment.label ?? garment.id;
        if (garment.meshes?.includes(node.name)) add(label, { node: index }, garment.worn !== false);
        else if (garment.materials) {
          if (list) list.forEach((m, slot) => { if (garment.materials.includes(m.name)) add(label, { node: index, slot }, garment.worn !== false); });
          else if (garment.materials.includes(node.material.name)) add(label, { node: index }, garment.worn !== false);
        }
      }
      return;
    }
    const xps = node.userData.xps;
    // A mesh that isn't skinned but rides on a bone: a prop or accessory fixed to the model (sword, bracelet, buckle).
    const prop = skinned && !node.isSkinnedMesh && hasBoneAbove(node) && !NOT_PROP.test(`${node.name} ${list ? '' : node.material.name ?? ''}`);
    if (list && list.length > 1) {
      list.forEach((m, slot) => { if (isGarmentName(m.name)) add(garmentLabel(m.name), { node: index, slot }, m.visible !== false); });
    } else {
      const material = list ? list[0] : node.material;
      const name = xps?.name ?? node.name;
      if (xps?.hidden || isGarmentName(name)) add(garmentLabel(name), { node: index }, node.visible);
      else if (isGarmentName(material?.name)) add(garmentLabel(material.name), { node: index }, node.visible);
      else if (prop) add(garmentLabel(name || material?.name || 'Prop'), { node: index }, node.visible);
    }
  });
  const used = new Set();
  return [...items.values()].slice(0, MAX_GARMENTS).map(item => {
    let id = item.label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'part';
    while (used.has(id)) id += '+';
    used.add(id);
    return { id, ...item };
  });
}
const MAX_GARMENTS = 24;
// Rigid meshes on a bone that are part of the character, not props.
const NOT_PROP = /eye|iris|pupil|teeth|tooth|tongue|face|head|hair|body|skin|brow|lash|mouth|目|瞳|歯|舌|顔|髪|体/i;
function hasBoneAbove(node) { for (let p = node.parent; p; p = p.parent) if (p.isBone) return true; return false; }

// English words match the start of a word in the name ("Tops", "ShoesL"), so
// "elbow" is not a bow; Japanese / Chinese match anywhere.
const GARMENT_WORDS = ['top', 'bottom', 'onepiece', 'cloth', 'dress', 'shirt', 'blouse', 'jacket', 'coat', 'outer', 'hoodie', 'sweater',
  'vest', 'cardigan', 'uniform', 'suit', 'skirt', 'pants', 'shorts', 'trouser', 'jeans', 'sock', 'stocking', 'tights', 'legwear',
  'shoe', 'boot', 'sandal', 'heel', 'sneaker', 'glove', 'hat', 'cap', 'beret', 'hood', 'ribbon', 'bow', 'belt', 'tie', 'necktie',
  'scarf', 'muffler', 'cape', 'cloak', 'collar', 'sleeve', 'apron', 'armor', 'armour', 'bra', 'pant', 'underwear', 'bikini',
  'swimsuit', 'accessory', 'acce', 'glasses', 'earring', 'necklace', 'bracelet', 'choker', 'garter', 'frill', 'lace', 'kimono'];
const GARMENT_CJK = ['服', '衣', '裙', '裤', '褲', '袜', '襪', '鞋', '靴', '帽', '袖', '襟', '带', '帯', '手袋', '手套', 'リボン', 'スカート',
  'シャツ', 'ジャケット', 'コート', 'パンツ', 'ズボン', 'ニーソ', 'タイツ', 'ストッキング', 'ベルト', 'ネクタイ', 'ブーツ', 'アクセ', 'ドレス', '下着'];

export function isGarmentName(name) {
  if (!name) return false;
  if (GARMENT_CJK.some(word => name.includes(word))) return true;
  const words = name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/);
  return words.some(word => GARMENT_WORDS.some(g => word.startsWith(g)));
}

/** "N00_002_01_Tops_01_CLOTH (Instance)" → "Tops"; "skirt_long.001" → "Skirt long". */
function garmentLabel(name) {
  let label = name.replace(/\s*\(Instance\)/gi, '').replace(/\.\d+$/, '');
  const vroid = label.match(/^N\d+_\d+_\d+_(.+?)_\d+_[A-Z]+/);
  if (vroid) label = vroid[1];
  label = label.replace(/[_\s]+/g, ' ').replace(/\s*\d+$/, '').trim() || name;
  return (label[0].toUpperCase() + label.slice(1)).slice(0, 22);
}

function materialLuminance(model, zone) {
  let material = null;
  model.traverse(node => { for (const m of materialList(node)) if (!material && materialMatches(zone, m.name)) material = m; });
  if (!material) return 0.5;
  const color = material.color ?? new THREE.Color(1, 1, 1); // linear
  const tint = 0.299 * color.r + 0.587 * color.g + 0.114 * color.b;
  if (!material.map?.image) return Math.max(tint, 0.02);
  return Math.max(zoneLuminance(readPixels(material.map.image, 256), null, {}) * tint, 0.02);
}

/**
 * "material": "auto": the textured material whose vertices are mostly moved
 * by body bones (spine, arms, hips, legs) rather than the head, so hair and
 * face materials are skipped.
 */
function guessClothingMaterial(model, boneMap) {
  const jointOf = new Map(Object.entries(boneMap).map(([joint, bone]) => [bone, joint]));
  const body = new Set(['spine', 'lUpperArm', 'lForearm', 'rUpperArm', 'rForearm', 'hips', 'lThigh', 'rThigh', 'lShin', 'rShin', 'lFoot', 'rFoot']);
  const regionOf = bone => { for (let node = bone; node; node = node.parent) if (jointOf.has(node)) return jointOf.get(node); return null; };
  const scores = new Map();
  model.traverse(node => {
    if (!node.isSkinnedMesh || !node.material?.map) return;
    const index = node.geometry.attributes.skinIndex;
    const weight = node.geometry.attributes.skinWeight;
    const regions = node.skeleton.bones.map(regionOf);
    let score = 0;
    for (let v = 0; v < index.count; v++) {
      let best = 0;
      for (let c = 1; c < 4; c++) if (weight.getComponent(v, c) > weight.getComponent(v, best)) best = c;
      if (body.has(regions[index.getComponent(v, best)])) score++;
    }
    scores.set(node.material.name, (scores.get(node.material.name) ?? 0) + score);
  });
  const best = [...scores.entries()].sort((a, b) => b[1] - a[1])[0];
  if (!best) throw new Error('could not find a textured clothing material');
  return best[0];
}

function readPixels(image, size) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, size, size);
  return ctx.getImageData(0, 0, size, size).data;
}

/**
 * glTF "BLEND" materials load with depthWrite off. Character exports
 * (VRoid/VRM conversions, many Sketchfab models) mark skin, clothes, eyes and
 * mouth as BLEND even though they are mostly opaque, so with no depth writes
 * the triangles paint in index order: inner layers and back faces show
 * through as scattered triangles (skin through the skirt, sclera over the
 * iris, inside of the mouth over the lips). Writing depth fixes the layering;
 * a low alpha test keeps fully clear texels (lash and hair edges, empty parts
 * of overlay textures) from hiding what is behind them, while soft edges
 * still blend. Opt out per companion with "depthFix": false in the manifest.
 */
function fixLayeredBlending(model) {
  model.traverse(node => {
    if (!node.isMesh) return;
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
      if (!material?.transparent || material.depthWrite) continue;
      material.depthWrite = true;
      material.alphaTest = Math.max(material.alphaTest, 0.02);
      material.needsUpdate = true;
    }
  });
}

const toLinear = v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

function zoneLuminance(base, mask, zone) {
  const channel = { r: 0, g: 1, b: 2, a: 3 }[zone.channel ?? 'r'];
  const match = zone.match ? new THREE.Color(zone.match) : null; // linear
  const tolerance = zone.tolerance ?? 0.15;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < base.length; i += 4) {
    const r = toLinear(base[i] / 255), g = toLinear(base[i + 1] / 255), b = toLinear(base[i + 2] / 255);
    let weight;
    if (mask) weight = mask[i + channel] / 255;
    else if (match) weight = Math.hypot(r - match.r, g - match.g, b - match.b) < tolerance ? 1 : 0;
    else weight = base[i + 3] / 255; // whole material: every visible texel
    if (weight < 0.5) continue;
    sum += 0.299 * r + 0.587 * g + 0.114 * b;
    count++;
  }
  return count ? Math.max(sum / count, 0.02) : 0.5;
}

/** @param zoneIndices  the outfit zones that apply to this material */
function makeOutfitMaterial(source, outfit, zoneIndices, uniforms, packageId) {
  const material = source.clone();
  material.customProgramCacheKey = () => `outfit:${packageId}:${zoneIndices.join(',')}`;
  material.onBeforeCompile = shader => {
    outfit.masks.forEach((texture, i) => { shader.uniforms[`uOutfitMask${i}`] = { value: texture }; });
    zoneIndices.forEach(i => {
      shader.uniforms[`uZoneColor${i}`] = uniforms[i].color;
      shader.uniforms[`uZoneOn${i}`] = uniforms[i].on;
      shader.uniforms[`uZoneRef${i}`] = uniforms[i].ref;
    });
    const declarations = [
      ...outfit.masks.map((_, i) => `uniform sampler2D uOutfitMask${i};`),
      ...zoneIndices.map(i => `uniform vec3 uZoneColor${i}; uniform float uZoneOn${i}; uniform float uZoneRef${i};`)
    ].join('\n');
    const block = (zone, i) => {
      let weight;
      if (zone.materials) weight = '1.0';
      else if (zone.mask) weight = `texture2D(uOutfitMask${outfit.maskIndex[zone.mask]}, vMapUv).${CHANNELS[zone.channel ?? 'r']}`;
      else {
        const c = new THREE.Color(zone.match ?? '#000000');
        const t = (zone.tolerance ?? 0.15).toFixed(4);
        weight = `(1.0 - smoothstep(${t} * 0.6, ${t}, distance(baseRgb, vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)}))))`;
      }
      return `{ float w = ${weight} * uZoneOn${i};
        vec3 tinted = clamp(uZoneColor${i} * (lum / uZoneRef${i}), 0.0, 1.0);
        diffuseColor.rgb = mix(diffuseColor.rgb, tinted, w); }`;
    };
    // Mask and match zones read the texture; whole-material zones work with or without one.
    const textured = zoneIndices.filter(i => !outfit.zones[i].materials).map(i => block(outfit.zones[i], i)).join('\n');
    const whole = zoneIndices.filter(i => outfit.zones[i].materials).map(i => block(outfit.zones[i], i)).join('\n');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${declarations}`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        {
          vec3 baseRgb = diffuseColor.rgb;
          float lum = dot(baseRgb, vec3(0.299, 0.587, 0.114));
          #ifdef USE_MAP
          ${textured}
          #endif
          ${whole}
        }`);
  };
  return material;
}

const BLINK_BOTH = /^(blink|blink_?both|eyes?_?close[ds]?|fcl_eye_close|まばたき|瞬き|eyeblink|blinkboth|both_?eyes?_?close)$/i;
const BLINK_SIDE = /(blink|eye_?close|fcl_eye_close).*?(_l|_r|left|right)$|^(eyeblink)(left|right)$/i;

/**
 * Eye-close morphs of a model, as { mesh (traversal index among meshes),
 * index (morph target), weight }. VRM files say which ones in their blink
 * expression; otherwise go by morph names, both eyes at once if there is
 * such a morph, else left + right.
 */
async function findBlinks(template, gltf) {
  return findExpression(template, gltf, ['blink', 'blink'], BLINK_BOTH, BLINK_SIDE);
}

/**
 * Morph targets for a facial expression: the VRM expression's binds
 * (presets [VRM 1.0 name, VRM 0.x name]), else morphs whose names match
 * `both` (or, failing that, `sides`, one per eye).
 */
async function findExpression(template, gltf, [preset1, preset0], both, sides) {
  const meshes = [];
  template.traverse(node => { if (node.isMesh) meshes.push(node); });
  const out = [];
  const json = gltf?.parser?.json;
  try {
    const v1 = json?.extensions?.VRMC_vrm?.expressions?.preset?.[preset1]?.morphTargetBinds;
    const v0 = json?.extensions?.VRM?.blendShapeMaster?.blendShapeGroups?.find(g => (g.presetName ?? '').toLowerCase() === preset0)?.binds;
    const binds = v1 ? v1.map(b => ({ nodes: [b.node], index: b.index, weight: b.weight ?? 1 }))
      : v0 ? v0.map(b => ({ nodes: json.nodes.flatMap((n, i) => (n.mesh === b.mesh ? [i] : [])), index: b.index, weight: (b.weight ?? 100) / 100 }))
      : [];
    for (const bind of binds) {
      for (const nodeIndex of bind.nodes) {
        const node = await gltf.parser.getDependency('node', nodeIndex);
        node.traverse(mesh => {
          const i = meshes.indexOf(mesh);
          if (i >= 0 && mesh.morphTargetInfluences?.length > bind.index) out.push({ mesh: i, index: bind.index, weight: bind.weight });
        });
      }
    }
  } catch (error) {
    console.warn(`[companions] VRM ${preset1} expression unreadable`, error);
  }
  if (out.length) return out;
  const found = [], halves = [];
  meshes.forEach((mesh, i) => {
    for (const [name, index] of Object.entries(mesh.morphTargetDictionary ?? {})) {
      const clean = name.replace(/^.*[.|]/, '').trim();
      if (both.test(clean)) found.push({ mesh: i, index, weight: 1 });
      else if (sides?.test(clean)) halves.push({ mesh: i, index, weight: 1 });
    }
  });
  return found.length ? found : halves;
}


/**
 * Bones nothing else drives: not a body or finger / jaw / eye bone, not above
 * one (spine, clavicle, palm…), not below a finger, and moving some skin.
 * Returns [{ child, parent }]: a dot on child swings parent.
 */
export function findExtraBones(model, bones, fine) {
  const driven = new Set(Object.values(bones).filter(Boolean));
  const fineNames = [];
  for (const side of ['l', 'r']) for (const finger of Object.values(fine?.[side] ?? {})) fineNames.push(...finger.segments, finger.tip);
  if (fine?.jaw) fineNames.push(fine.jaw);
  fineNames.push(...(fine?.eyes ?? []));
  for (const name of fineNames.filter(Boolean)) model.getObjectByName(name)?.traverse(node => driven.add(node));
  // Bones that skin something (weight > 0), so swinging them shows.
  const weighted = new Set();
  model.traverse(node => {
    if (!node.isSkinnedMesh) return;
    const index = node.geometry.attributes.skinIndex, weight = node.geometry.attributes.skinWeight;
    if (!index || !weight) return;
    const used = new Set();
    for (let i = 0; i < index.count; i++) for (let k = 0; k < 4; k++) if (weight.getComponent(i, k) > 0.01) used.add(index.getComponent(i, k));
    for (const i of used) if (node.skeleton.bones[i]) weighted.add(node.skeleton.bones[i]);
  });
  const free = new Set(), moves = new Set(), names = new Set(), dupes = new Set();
  const visit = node => {
    let blocked = driven.has(node), skin = weighted.has(node);
    for (const child of node.children) {
      const r = visit(child);
      blocked ||= r.blocked;
      skin ||= r.skin;
    }
    if (node.isBone) {
      if (names.has(node.name)) dupes.add(node.name); else names.add(node.name);
      if (!blocked) free.add(node);
      if (skin) moves.add(node);
    }
    return { blocked, skin };
  };
  visit(model);
  const out = [];
  for (const parent of free) {
    if (!moves.has(parent) || dupes.has(parent.name) || !parent.name) continue;
    for (const child of parent.children) {
      if (!child.isBone || dupes.has(child.name) || !child.name) continue;
      if (child.position.lengthSq() < 1e-12) continue; // no length: nothing to aim
      out.push({ child: child.name, parent: parent.name });
      break; // one dot per bone (its first child)
    }
  }
  return out;
}

/**
 * Pink dots: the bones findExtraBones leaves out (and that aren't the main
 * body bones, which have white dots): spine / shoulder bones between body
 * joints, finger segments, the root, bones that move no skin, tips with no
 * child. Same-named bones are left out (poses keep bones by name).
 * Returns [{ bone, point }], point in the bone's own space.
 */
export function findSkippedBones(model, bones, extra) {
  const body = new Set(Object.values(bones).filter(Boolean));
  const purple = new Set(extra.map(e => e.parent));
  const counts = new Map();
  model.traverse(node => { if (node.isBone) counts.set(node.name, (counts.get(node.name) ?? 0) + 1); });
  const out = [];
  model.traverse(node => {
    if (!node.isBone || !node.name || body.has(node) || purple.has(node.name) || counts.get(node.name) > 1) return;
    const children = node.children.filter(c => c.isBone && c.position.lengthSq() > 1e-12);
    if (children.length) {
      // Halfway along the bone (towards a child that isn't a body joint if it has one), so it doesn't sit on that joint's dot.
      const child = children.find(c => !body.has(c)) ?? children[0];
      out.push({ bone: node.name, point: child.position.clone().multiplyScalar(0.5).toArray() });
    } else {
      // A tip: just past its end, along the way it points.
      const dir = node.position.clone().applyQuaternion(node.quaternion.clone().invert());
      out.push({ bone: node.name, point: dir.lengthSq() > 1e-12 ? dir.multiplyScalar(0.3).toArray() : [0, 0, 0] });
    }
  });
  return out;
}
