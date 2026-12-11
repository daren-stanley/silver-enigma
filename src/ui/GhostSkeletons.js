import * as THREE from 'three';

/**
 * Keyframe ghosts (Animate tab): faint stick figures of the keyframe before
 * (pink) and after (green) the one being posed, so you can see how far each
 * joint travels. Built from body grab points (sampleJoints, root space), plus
 * every other bone a keyframe moved (thin sticks: fingers, eyes, hair…) and
 * pointers for which way the head, hands (fingers + a palm stub), feet and eyes face.
 */
const BONES = [
  ['hips', 'chest'], ['chest', 'head'],
  ['chest', 'lForearm'], ['lForearm', 'lHand'], ['chest', 'rForearm'], ['rForearm', 'rHand'],
  ['hips', 'lShin'], ['lShin', 'lFoot'], ['hips', 'rShin'], ['rShin', 'rFoot']
];
export const GHOST_COLORS = { prev: '#e879f9', next: '#4ade80' };
const DOT = 0.014;
const LIMB = 0.005; // radius of the sticks (m): WebGL lines are 1 px on Quest, too faint over passthrough
const SMALL_DOT = 0.006;  // other bones (fingers, hair…)
const SMALL_LIMB = 0.0025;
const ARROW = 0.0035;     // pointer shaft radius; the head is a cone
const CONE = [0.011, 0.028]; // radius, length
const UP = new THREE.Vector3(0, 1, 0);

export class GhostSkeletons {
  constructor(parent) {
    this.group = new THREE.Group();
    this.group.renderOrder = 998;
    parent.add(this.group);
    this._figures = {};
    this._dotGeometry = new THREE.SphereGeometry(DOT, 8, 6);
    this._limbGeometry = new THREE.CylinderGeometry(LIMB, LIMB, 1, 6, 1, true);
    this._smallDotGeometry = new THREE.SphereGeometry(SMALL_DOT, 6, 4);
    this._smallLimbGeometry = new THREE.CylinderGeometry(SMALL_LIMB, SMALL_LIMB, 1, 5, 1, true);
    this._shaftGeometry = new THREE.CylinderGeometry(ARROW, ARROW, 1, 6, 1, true);
    this._coneGeometry = new THREE.ConeGeometry(CONE[0], CONE[1], 8);
    this._coneGeometry.translate(0, -CONE[1] / 2, 0); // tip at the origin, pointing +Y
    this._dir = new THREE.Vector3();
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
    const pool = (geometry, material) => ({ geometry, material, meshes: [], used: 0 });
    return {
      group, dots, limbs,
      pools: {
        smallDots: pool(this._smallDotGeometry, dotMaterial),
        smallLimbs: pool(this._smallLimbGeometry, limbMaterial),
        shafts: pool(this._shaftGeometry, dotMaterial),
        cones: pool(this._coneGeometry, dotMaterial)
      }
    };
  }

  _take(figure, name) {
    const pool = figure.pools[name];
    let mesh = pool.meshes[pool.used];
    if (!mesh) {
      mesh = new THREE.Mesh(pool.geometry, pool.material);
      mesh.renderOrder = 998;
      figure.group.add(mesh);
      pool.meshes.push(mesh);
    }
    pool.used++;
    mesh.visible = true;
    return mesh;
  }

  /** A cylinder mesh (unit height, along Y) from a to b (world). */
  _stick(mesh, a, b) {
    const dir = this._dir.subVectors(b, a);
    mesh.position.copy(a).addScaledVector(dir, 0.5);
    mesh.scale.set(1, Math.max(dir.length(), 1e-4), 1);
    mesh.quaternion.setFromUnitVectors(UP, dir.normalize());
  }

  _extras(figure, ghost, matrix) {
    for (const name in figure.pools) figure.pools[name].used = 0;
    const w = v => v.clone().applyMatrix4(matrix);
    for (const [a, b] of ghost.extra?.segments ?? []) this._stick(this._take(figure, 'smallLimbs'), w(a), w(b));
    for (const p of ghost.extra?.dots ?? []) this._take(figure, 'smallDots').position.copy(w(p));
    for (const { from, to, palm } of ghost.pointers ?? []) {
      const a = w(from), b = w(to);
      this._stick(this._take(figure, 'shafts'), a, b);
      const cone = this._take(figure, 'cones');
      cone.position.copy(b);
      cone.quaternion.setFromUnitVectors(UP, this._dir.subVectors(b, a).normalize());
      if (palm) this._stick(this._take(figure, 'smallLimbs'), a, w(palm));
    }
    for (const name in figure.pools) {
      const pool = figure.pools[name];
      for (let i = pool.used; i < pool.meshes.length; i++) pool.meshes[i].visible = false;
    }
  }

  /**
   * ghosts: [{ kind: 'prev' | 'next', points: {joint: Vector3 (root space)},
   * extra: { segments: [[a, b]], dots: [p] }, pointers: [{ from, to, palm }] }], root: companion root.
   */
  show(ghosts, root) {
    for (const kind in this._figures) this._figures[kind].group.visible = false;
    if (!root) return;
    root.updateWorldMatrix(true, false);
    const p = new THREE.Vector3();
    for (const { kind, points, extra, pointers } of ghosts) {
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
      this._extras(figure, { extra, pointers }, root.matrixWorld);
    }
  }

  /** Counts of what each shown figure draws (tests). */
  get counts() {
    const out = {};
    for (const kind of this.shown) {
      const pools = this._figures[kind].pools;
      out[kind] = { sticks: pools.smallLimbs.used, dots: pools.smallDots.used, pointers: pools.cones.used };
    }
    return out;
  }

  /** What is shown (tests). */
  get shown() { return Object.keys(this._figures).filter(kind => this._figures[kind].group.visible); }
}
