import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { WireframeHumanoid } from './WireframeHumanoid.js';
import { JOINTS, mapBones } from './boneMap.js';

const loader = new GLTFLoader();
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
  /** Loads the .glb once per package; instances clone it. */
  static async preload(pkg) {
    const { manifest } = pkg;
    if (!manifest.model) throw new Error('manifest has no "model" file');
    const gltf = await loader.loadAsync(new URL(manifest.model, pkg.folder).href);
    const model = gltf.scene;

    const bones = [];
    model.traverse(node => { if (node.isBone) bones.push(node); });
    if (!bones.length) throw new Error(`${manifest.model} has no skeleton (it must be a rigged model)`);
    const { map, missing } = mapBones(bones, manifest.bones);
    if (missing.length) {
      throw new Error(`could not find bones for ${missing.join(', ')}. Add them under "bones" in the manifest. ` +
        `Bones in the model: ${bones.map(b => b.name).join(', ')}`);
    }

    // Template: template → pivot (turn to face +Z, move feet to 0) → model.
    const pivot = new THREE.Group();
    pivot.add(model);
    const template = new THREE.Group();
    template.add(pivot);
    template.updateMatrixWorld(true);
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

    pkg.template = template;
    pkg.boneNames = Object.fromEntries(JOINTS.map(joint => [joint, map[joint].name]));
    pkg.nativeHeight = box.max.y - box.min.y;
    pkg.height = manifest.appearance?.height ?? pkg.nativeHeight;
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
  }

  update(delta, viewerPosition) {
    super.update(delta, viewerPosition);
    this._retarget();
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

    const driverQ = new THREE.Quaternion();
    const parentQ = new THREE.Quaternion();
    const want = new THREE.Quaternion();
    for (const joint of JOINTS) {
      const bone = this.bones[joint];
      this._figureQuaternion(this.joints[joint], this.figure, driverQ);
      want.copy(driverQ);
      if (this._calib[joint]) want.multiply(this._calib[joint]);
      want.multiply(this._rest[joint]);
      this._figureQuaternion(bone.parent, this.model, parentQ);
      bone.quaternion.copy(parentQ.invert().multiply(want));
    }
  }

  dispose() {
    // Geometry, materials and textures are shared with the cached template.
    this.root.remove(this.model);
    super.dispose();
  }
}
