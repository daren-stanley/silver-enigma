/**
 * Builds a small rigged, VRoid-style .glb in memory for tests: one skinned
 * body plus separate clothing meshes named the way VRoid names materials
 * ("N00_002_01_Tops_01_CLOTH"), so clothes detection can be checked without
 * a real (licensed) character. Returns a Uint8Array.
 *
 *   node tests/fixtures/clothed-model.mjs out.glb   writes it to a file
 */
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// GLTFExporter reads blobs with FileReader, which Node lacks.
globalThis.FileReader ??= class {
  readAsArrayBuffer(blob) { blob.arrayBuffer().then(b => { this.result = b; this.onloadend?.(); }); }
  readAsDataURL(blob) {
    blob.arrayBuffer().then(b => { this.result = `data:${blob.type || 'application/octet-stream'};base64,${Buffer.from(b).toString('base64')}`; this.onloadend?.(); });
  }
};

const BONES = [ // name, parent, position (relative to parent); fingers and eyes are added below
  ['Hips', null, [0, 0.95, 0]], ['Spine', 'Hips', [0, 0.15, 0]], ['Chest', 'Spine', [0, 0.2, 0]],
  ['Neck', 'Chest', [0, 0.2, 0]], ['Head', 'Neck', [0, 0.1, 0]],
  ['LeftUpperArm', 'Chest', [0.18, 0.15, 0]], ['LeftLowerArm', 'LeftUpperArm', [0.28, 0, 0]], ['LeftHand', 'LeftLowerArm', [0.25, 0, 0]],
  ['RightUpperArm', 'Chest', [-0.18, 0.15, 0]], ['RightLowerArm', 'RightUpperArm', [-0.28, 0, 0]], ['RightHand', 'RightLowerArm', [-0.25, 0, 0]],
  ['LeftUpperLeg', 'Hips', [0.1, -0.05, 0]], ['LeftLowerLeg', 'LeftUpperLeg', [0, -0.42, 0]], ['LeftFoot', 'LeftLowerLeg', [0, -0.42, 0]],
  ['RightUpperLeg', 'Hips', [-0.1, -0.05, 0]], ['RightLowerLeg', 'RightUpperLeg', [0, -0.42, 0]], ['RightFoot', 'RightLowerLeg', [0, -0.42, 0]]
];
// VRoid-style fingers: three segments each, palm down (T-pose), thumb to the front (+Z).
for (const [side, x] of [['L', 1], ['R', -1]]) {
  const hand = side === 'L' ? 'LeftHand' : 'RightHand';
  for (const [finger, z, thumb] of [['Thumb', 0.035, true], ['Index', 0.02], ['Middle', 0], ['Ring', -0.02], ['Little', -0.038]]) {
    const first = thumb ? [0.02 * x, -0.01, z] : [0.08 * x, 0, z];
    const step = thumb ? [0.022 * x, 0, 0.012] : [0.03 * x, 0, 0];
    BONES.push([`J_Bip_${side}_${finger}1`, hand, first], [`J_Bip_${side}_${finger}2`, `J_Bip_${side}_${finger}1`, step], [`J_Bip_${side}_${finger}3`, `J_Bip_${side}_${finger}2`, step]);
  }
  BONES.push([`J_Adj_${side}_FaceEye`, 'Head', [0.032 * x, 0.07, 0.075]]);
}
// A ponytail: three bones behind the head that nothing else drives ("All" joints mode).
BONES.push(['J_Sec_Hair1_01', 'Head', [0, 0.12, -0.1]], ['J_Sec_Hair2_01', 'J_Sec_Hair1_01', [0, -0.1, -0.03]],
  ['J_Sec_Hair3_01', 'J_Sec_Hair2_01', [0, -0.1, 0]]);
// A skirt flap on its own bones, moving only the Bottoms (its dots hide when the bottoms are off).
BONES.push(['J_Sec_Skirt1_01', 'Hips', [0, -0.05, 0.14]], ['J_Sec_Skirt2_01', 'J_Sec_Skirt1_01', [0, -0.15, 0.02]]);

function box(w, h, d, y, color, name, boneIndex) {
  const geometry = new THREE.BoxGeometry(w, h, d).translate(0, y, 0);
  const count = geometry.attributes.position.count;
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(count * 4).fill(0).map((_, i) => (i % 4 ? 0 : boneIndex)), 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Array(count * 4).fill(0).map((_, i) => (i % 4 ? 0 : 1)), 4));
  const material = new THREE.MeshStandardMaterial({ color, name });
  return Object.assign(new THREE.SkinnedMesh(geometry, material), { name });
}

export async function clothedModel({ props = false } = {}) {
  const scene = new THREE.Scene();
  const bones = new Map();
  for (const [name, parent, p] of BONES) {
    const bone = Object.assign(new THREE.Bone(), { name });
    bone.position.set(...p);
    (parent ? bones.get(parent) : scene).add(bone);
    bones.set(name, bone);
  }
  scene.updateMatrixWorld(true);
  const list = [...bones.values()];
  const skeleton = new THREE.Skeleton(list);
  const at = name => list.indexOf(bones.get(name));
  const meshes = [
    box(0.3, 1.6, 0.2, 0.8, 0xf2c9a8, 'N00_000_00_Body_00_SKIN', at('Hips')),
    box(0.36, 0.45, 0.26, 1.3, 0x2244aa, 'N00_002_01_Tops_01_CLOTH', at('Chest')),
    box(0.38, 0.3, 0.28, 0.85, 0x111111, 'N00_003_01_Bottoms_01_CLOTH', at('Hips')),
    box(0.34, 0.1, 0.3, 0.05, 0x553322, 'N00_007_03_Shoes_01_CLOTH', at('Hips')),
    box(0.2, 0.15, 0.03, 0.8, 0x111111, 'N00_003_01_Bottoms_02_CLOTH', at('J_Sec_Skirt1_01'))
  ];
  meshes.at(-1).geometry.translate(0, 0, 0.15);
  // A face with a VRoid-style blink morph (eye-close shape: the box squashes).
  const face = box(0.18, 0.22, 0.2, 1.62, 0xf2c9a8, 'N00_000_00_Face_00_SKIN', at('Head'));
  const closed = face.geometry.attributes.position.clone();
  for (let i = 0; i < closed.count; i++) closed.setY(i, 0); // morph = offsets
  closed.name = 'Fcl_EYE_Close';
  const open = face.geometry.attributes.position.clone();
  for (let i = 0; i < open.count; i++) open.setXYZ(i, 0, open.getY(i) < 1.6 ? -0.02 : 0, 0); // jaw drops
  open.name = 'Fcl_MTH_A';
  face.geometry.morphAttributes.position = [closed, open];
  face.geometry.morphTargetsRelative = true;
  face.updateMorphTargets();
  meshes.push(face);
  // Ponytail mesh, one block per hair bone, so swinging them shows.
  for (const [i, name] of ['J_Sec_Hair1_01', 'J_Sec_Hair2_01'].entries()) {
    const bone = bones.get(name);
    const y = bone.getWorldPosition(new THREE.Vector3()).y - 0.05;
    const hair = box(0.05, 0.1, 0.05, y, 0x3b2a1a, `N00_000_Hair_00_HAIR_${i}`, at(name));
    hair.geometry.translate(0, 0, -0.12 - i * 0.03);
    meshes.push(hair);
  }
  if (props) {
    // A sword fixed to the right hand bone (not skinned) and a belt buckle skinned to the hips (named nothing like clothes).
    const sword = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.6, 0.03).translate(0, -0.25, 0), new THREE.MeshStandardMaterial({ color: 0xcccccc, name: 'Blade' }));
    sword.name = 'Sword';
    bones.get('RightHand').add(sword);
    meshes.push(box(0.08, 0.06, 0.03, 0.9, 0xd4af37, 'Buckle', at('Hips')));
    meshes.at(-1).geometry.translate(0, 0, 0.13);
  }
  const holder = Object.assign(new THREE.Group(), { name: 'Body' });
  for (const mesh of meshes) { holder.add(mesh); mesh.bind(skeleton); }
  scene.add(holder);
  const result = await new GLTFExporter().parseAsync(scene, { binary: true });
  return new Uint8Array(result);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeFileSync(process.argv[2] ?? 'clothed.glb', await clothedModel());
}
