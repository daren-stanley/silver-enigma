import * as THREE from 'three';

/**
 * Keyframe ghosts (Animate tab): faint stick figures of the keyframe before
 * (pink) and after (green) the one being posed, so you can see how far each
 * joint travels. Built from body grab points (sampleJoints, root space).
 */
const BONES = [
  ['hips', 'chest'], ['chest', 'head'],
  ['chest', 'lForearm'], ['lForearm', 'lHand'], ['chest', 'rForearm'], ['rForearm', 'rHand'],
  ['hips', 'lShin'], ['lShin', 'lFoot'], ['hips', 'rShin'], ['rShin', 'rFoot']
];
export const GHOST_COLORS = { prev: '#e879f9', next: '#4ade80' };
const DOT = 0.014;
const LIMB = 0.005; // radius of the sticks (m): WebGL lines are 1 px on Quest, too faint over passthrough
const UP = new THREE.Vector3(0, 1, 0);

export class GhostSkeletons {
  constructor(parent) {
    this.group = new THREE.Group();
    this.group.renderOrder = 998;
    parent.add(this.group);
    this._figures = {};
    this._dotGeometry = new THREE.SphereGeometry(DOT, 8, 6);
    this._limbGeometry = new THREE.CylinderGeometry(LIMB, LIMB, 1, 6, 1, true);
    for (const kind in GHOST_COLORS) this._figures[kind] = this._figure(GHOST_COLORS[kind]);
  }

  _figure(color) {
    const dotMaterial = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8, depthTest: false, depthWrite: false });
    const limbMaterial = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.6, depthTest: false, depthWrite: false });
    const group = new THREE.Group();
    group.visible = false;
    const dots = {};
    for (const joint of new Set(BONES.flat())) {
      const dot = new THREE.Mesh(this._dotGeometry, dotMaterial);
      dot.renderOrder = 998;
      group.add(dot);
      dots[joint] = dot;
    }
    const limbs = BONES.map(() => {
      const limb = new THREE.Mesh(this._limbGeometry, limbMaterial);
      limb.renderOrder = 998;
      group.add(limb);
      return limb;
    });
    this.group.add(group);
    return { group, dots, limbs };
  }

  /** ghosts: [{ kind: 'prev' | 'next', points: {joint: Vector3 (root space)} }], root: companion root. */
  show(ghosts, root) {
    for (const kind in this._figures) this._figures[kind].group.visible = false;
    if (!root) return;
    root.updateWorldMatrix(true, false);
    const p = new THREE.Vector3();
    for (const { kind, points } of ghosts) {
      const figure = this._figures[kind];
      figure.group.visible = true;
      for (const joint in figure.dots) figure.dots[joint].position.copy(p.copy(points[joint]).applyMatrix4(root.matrixWorld));
      const dir = new THREE.Vector3();
      BONES.forEach(([a, b], i) => {
        const limb = figure.limbs[i], from = figure.dots[a].position, to = figure.dots[b].position;
        dir.subVectors(to, from);
        limb.position.copy(from).addScaledVector(dir, 0.5);
        limb.scale.set(1, Math.max(dir.length(), 1e-4), 1);
        limb.quaternion.setFromUnitVectors(UP, dir.normalize());
      });
    }
  }

  /** What is shown (tests). */
  get shown() { return Object.keys(this._figures).filter(kind => this._figures[kind].group.visible); }
}
