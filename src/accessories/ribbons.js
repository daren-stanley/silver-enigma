import * as THREE from 'three';

/**
 * Procedural ribbons, built in "head units": the origin is the centre of
 * the head, 1 unit = head radius, +Y up, +Z the way the face points.
 * The slot system scales and positions them on each companion.
 */

function bowLoop(material) {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.bezierCurveTo(0.3, 0.42, 0.88, 0.5, 0.95, 0.08);
  shape.bezierCurveTo(1.0, -0.32, 0.42, -0.3, 0, 0);
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: 0.1, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 2, curveSegments: 14 });
  geometry.translate(0, 0, -0.05);
  return new THREE.Mesh(geometry, material);
}

function tail(material) {
  const shape = new THREE.Shape();
  shape.moveTo(-0.07, 0);
  shape.lineTo(0.07, 0);
  shape.lineTo(0.2, -0.78);
  shape.lineTo(0.1, -0.7);
  shape.lineTo(0.02, -0.84);
  shape.closePath();
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: 0.03, bevelEnabled: false });
  geometry.translate(0, 0, -0.015);
  return new THREE.Mesh(geometry, material);
}

/** A bow facing +Z: two loops, a knot and two tails. */
export function makeBow(material) {
  const bow = new THREE.Group();
  const right = bowLoop(material);
  const left = bowLoop(material);
  left.scale.x = -1;
  const knot = new THREE.Mesh(new THREE.SphereGeometry(0.15, 16, 12), material);
  knot.scale.set(1, 1.15, 0.75);
  const tails = [tail(material), tail(material)];
  tails[0].rotation.z = 0.28;
  tails[1].rotation.z = -0.28;
  tails[1].scale.x = -1;
  tails.forEach(t => { t.position.y = -0.05; });
  bow.add(right, left, knot, ...tails);
  bow.userData.tails = tails;
  return bow;
}

const STYLES = {
  'back-bow'(material) {
    const group = new THREE.Group();
    const bow = makeBow(material);
    bow.scale.setScalar(0.6);
    bow.position.set(0, 0.3, -0.98);
    bow.rotation.y = Math.PI;
    group.add(bow);
    return group;
  },
  'twin-bows'(material) {
    const group = new THREE.Group();
    for (const side of [-1, 1]) {
      const bow = makeBow(material);
      bow.scale.setScalar(0.4);
      bow.position.set(side * 0.86, 0.42, -0.28);
      bow.rotation.y = side * (Math.PI / 2 + 0.35);
      group.add(bow);
    }
    return group;
  },
  headband(material) {
    const group = new THREE.Group();
    const band = new THREE.Mesh(new THREE.TorusGeometry(1.04, 0.075, 10, 56, Math.PI * 1.04), material);
    band.rotation.z = -Math.PI * 0.02;
    group.add(band);
    const bow = makeBow(material);
    const angle = THREE.MathUtils.degToRad(52);
    bow.position.set(Math.cos(angle) * 1.08, Math.sin(angle) * 1.08, 0.1);
    bow.rotation.z = angle - Math.PI / 2;
    bow.scale.setScalar(0.34);
    group.add(bow);
    group.rotation.x = -0.38; // lean back over the crown
    return group;
  }
};

export const RIBBON_STYLES = Object.keys(STYLES);

export function buildRibbon(def, color) {
  const build = STYLES[def.style];
  if (!build) throw new Error(`unknown ribbon style "${def.style}" (use ${RIBBON_STYLES.join(', ')})`);
  const material = new THREE.MeshStandardMaterial({ color, roughness: 0.42, metalness: 0.05, side: THREE.DoubleSide });
  const object = build(material);
  object.userData.material = material;
  const tails = [];
  object.traverse(node => { if (node.userData.tails) tails.push(...node.userData.tails); });
  // Gentle sway so ribbons feel like fabric.
  object.userData.update = time => {
    tails.forEach((t, i) => { t.rotation.x = Math.sin(time * 1.6 + i) * 0.12; });
  };
  return object;
}
