import * as THREE from 'three';

// Temporary procedural stand-in. Replace this package's model.glb with a rigged
// realistic human GLB and map its head bone in the manifest.
export class StarterHuman {
  constructor(manifest) {
    this.id = manifest.id;
    this.manifest = manifest;
    this.root = new THREE.Group();
    this.head = new THREE.Group();
    this.clock = 0;
    this._buildPlaceholder();
  }
  async initialise() { return this; }
  _buildPlaceholder() {
    const skin = new THREE.MeshStandardMaterial({ color: 0xc99478, roughness: 0.82 });
    const clothing = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.9 });
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.55, 5, 10), clothing);
    torso.position.y = 1.05;
    this.root.add(torso);
    const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.16, 20, 16), skin);
    headMesh.position.y = 0.18;
    this.head.add(headMesh);
    this.head.position.set(0, 1.52, 0);
    this.root.add(this.head);
    const hair = new THREE.Mesh(new THREE.SphereGeometry(0.165, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55),
      new THREE.MeshStandardMaterial({ color: 0x30251f, roughness: 1 }));
    hair.position.y = 0.205;
    this.head.add(hair);
    const legs = new THREE.Mesh(new THREE.CapsuleGeometry(0.105, 0.65, 4, 8), clothing);
    legs.position.set(0, 0.34, 0);
    this.root.add(legs);
    this.root.position.set(0, 0, -1.5);
    this.root.rotation.y = Math.PI;
  }
  update(delta, viewerPosition) {
    this.clock += delta;
    // Smooth local head yaw towards the viewer. Clamp for believable neck movement.
    const localViewer = this.root.worldToLocal(viewerPosition.clone());
    const targetYaw = THREE.MathUtils.clamp(Math.atan2(localViewer.x, localViewer.z), -0.9, 0.9);
    const targetPitch = THREE.MathUtils.clamp(
      -Math.atan2(localViewer.y - 1.52, Math.max(0.1, Math.hypot(localViewer.x, localViewer.z))),
      -0.35, 0.35
    );
    this.head.rotation.y = THREE.MathUtils.damp(this.head.rotation.y, targetYaw, 4, delta);
    this.head.rotation.x = THREE.MathUtils.damp(this.head.rotation.x, targetPitch, 4, delta);
    this.root.position.y = Math.sin(this.clock * 1.3) * 0.008;
  }
  dispose() { this.root.traverse(obj => { obj.geometry?.dispose(); if (obj.material) (Array.isArray(obj.material) ? obj.material : [obj.material]).forEach(m => m.dispose()); }); }
}