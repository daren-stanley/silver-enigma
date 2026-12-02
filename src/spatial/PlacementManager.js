import * as THREE from 'three';

export class PlacementManager {
  constructor(runtime) {
    this.runtime = runtime;
    this.enabled = true;
    this.hitTestSource = null;
    this.reticle = new THREE.Mesh(
      new THREE.RingGeometry(0.12, 0.15, 32),
      new THREE.MeshBasicMaterial({ color: 0x36d399, side: THREE.DoubleSide })
    );
    this.reticle.rotation.x = -Math.PI / 2;
    this.reticle.matrixAutoUpdate = false;
    this.reticle.visible = false;
    runtime.scene.add(this.reticle);
    this._tempMatrix = new THREE.Matrix4();
    runtime.controllers.forEach(controller => controller.addEventListener('select', () => this._select()));
    // Hand input sources expose target-ray/select events through the same XR input model.
  }
  async start(session) {
    this.hitTestSource = null;
    if (session.requestReferenceSpace && session.requestHitTestSource) {
      try {
        const viewerSpace = await session.requestReferenceSpace('viewer');
        this.hitTestSource = await session.requestHitTestSource({ space: viewerSpace });
      } catch (e) { console.warn('Hit testing unavailable; controller placement fallback required.', e); }
    }
  }
  update(frame, companion, mode) {
    if (!frame || !this.hitTestSource) { this.reticle.visible = false; return; }
    const referenceSpace = this.runtime.renderer.xr.getReferenceSpace();
    const results = frame.getHitTestResults(this.hitTestSource);
    if (!results.length) { this.reticle.visible = false; return; }
    const pose = results[0].getPose(referenceSpace);
    if (!pose) return;
    this.reticle.visible = true;
    this.reticle.matrix.fromArray(pose.transform.matrix);
    if (mode && companion) this._latestPose = pose.transform;
  }
  _select() {
    if (!this.enabled || !this._latestPose) return;
    // Place upright at the hit point; surface-specific orientation refinement follows.
    const m = new THREE.Matrix4().fromArray(this._latestPose.matrix);
    const p = new THREE.Vector3().setFromMatrixPosition(m);
    const q = new THREE.Quaternion().setFromRotationMatrix(m);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    if (Math.abs(up.y) < 0.65) return; // First milestone: horizontal surfaces only.
    const companion = this._getCompanion();
    if (!companion) return;
    companion.root.position.copy(p);
    companion.root.position.y += 0.02;
    companion.root.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
  }
  _getCompanion() { return this.runtime.activeCompanion ?? window.__activeCompanion; }
}