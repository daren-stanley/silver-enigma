import * as THREE from 'three';

export class PlacementManager {
  constructor(runtime) {
    this.runtime = runtime;
    this.enabled = true;
    this.session = null;
    this.hitTestSource = null;
    this._latestPose = null;
    this.reticle = new THREE.Mesh(
      new THREE.RingGeometry(0.12, 0.15, 32),
      new THREE.MeshBasicMaterial({ color: 0x36d399, side: THREE.DoubleSide })
    );
    this.reticle.rotation.x = -Math.PI / 2;
    this.reticle.matrixAutoUpdate = false;
    this.reticle.visible = false;
    runtime.scene.add(this.reticle);

    this.controllerReticles = new Map();
    this._up = new THREE.Vector3(0, 1, 0);
    this._forward = new THREE.Vector3(0, 0, -1);

    // Use the same controller select-start pattern as Slideways Pocket Garage.
    runtime.controllers.forEach(controller => {
      const ray = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(0, 0, 0),
          new THREE.Vector3(0, 0, -1)
        ]),
        new THREE.LineBasicMaterial({ color: 0x36d399, transparent: true, opacity: 0.65 })
      );
      ray.scale.z = 3;
      controller.add(ray);

      const controllerReticle = new THREE.Mesh(
        new THREE.RingGeometry(0.09, 0.12, 32),
        new THREE.MeshBasicMaterial({ color: 0xffc857, side: THREE.DoubleSide })
      );
      controllerReticle.rotation.x = -Math.PI / 2;
      controllerReticle.matrixAutoUpdate = false;
      controllerReticle.visible = false;
      runtime.scene.add(controllerReticle);
      this.controllerReticles.set(controller, controllerReticle);

      controller.addEventListener('connected', event => {
        controller.userData.inputSource = event.data;
        this._requestControllerHitTest(controller);
      });
      controller.addEventListener('disconnected', () => {
        controller.userData.inputSource = null;
        controller.userData.hitTestSource?.cancel?.();
        controller.userData.hitTestSource = null;
        controller.userData.latestPose = null;
        controllerReticle.visible = false;
      });
      controller.addEventListener('selectstart', () => this._select(controller, 'controller selectstart'));
      controller.addEventListener('squeezestart', () => this._select(controller, 'controller squeeze'));
    });
  }

  async _requestControllerHitTest(controller) {
    const inputSource = controller.userData.inputSource;
    if (!this.session || !inputSource?.targetRaySpace || !this.session.requestHitTestSource) return;
    try {
      controller.userData.hitTestSource = await this.session.requestHitTestSource({
        space: inputSource.targetRaySpace
      });
    } catch (error) {
      console.warn('Controller hit testing unavailable; using the gaze hit as a placement fallback.', error);
    }
  }

  async start(session) {
    this.session = session;
    this.hitTestSource = null;
    // Listen at the XRSession level as well as on Three.js controller groups.
    // This provides a fallback if the browser dispatches input events to the
    // session but Three.js does not forward them to the controller object.
    session.addEventListener('selectstart', event => {
      const controller = this.runtime.controllers.find(item => item.userData.inputSource === event.inputSource);
      this._select(controller ?? null, 'XRSession selectstart');
    });
    session.addEventListener('squeezestart', event => {
      const controller = this.runtime.controllers.find(item => item.userData.inputSource === event.inputSource);
      this._select(controller ?? null, 'XRSession squeeze');
    });
    if (session.requestReferenceSpace && session.requestHitTestSource) {
      try {
        const viewerSpace = await session.requestReferenceSpace('viewer');
        this.hitTestSource = await session.requestHitTestSource({ space: viewerSpace });
      } catch (error) {
        console.warn('Viewer hit testing unavailable.', error);
      }
    }
    // A controller may have connected before start() received the session.
    for (const controller of this.runtime.controllers) {
      if (controller.userData.inputSource && !controller.userData.hitTestSource) {
        this._requestControllerHitTest(controller);
      }
    }
  }

  update(frame, companion, mode) {
    if (!frame) {
      this.reticle.visible = false;
      for (const reticle of this.controllerReticles.values()) reticle.visible = false;
      return;
    }

    const referenceSpace = this.runtime.renderer.xr.getReferenceSpace();

    // Keep the existing gaze reticle as a fallback and accessibility aid.
    if (this.hitTestSource) {
      const results = frame.getHitTestResults(this.hitTestSource);
      const pose = results.length ? results[0].getPose(referenceSpace) : null;
      this.reticle.visible = !!pose;
      if (pose) {
        this.reticle.matrix.fromArray(pose.transform.matrix);
        if (mode && companion) this._latestPose = pose.transform;
      }
    } else {
      this.reticle.visible = false;
    }

    // Prefer controller-targeted hit tests when placing with a controller.
    for (const controller of this.runtime.controllers) {
      const source = controller.userData.hitTestSource;
      const reticle = this.controllerReticles.get(controller);
      if (!source) {
        if (reticle) reticle.visible = false;
        continue;
      }
      const hits = frame.getHitTestResults(source);
      const pose = hits.length ? hits[0].getPose(referenceSpace) : null;
      controller.userData.latestPose = pose?.transform ?? null;
      if (reticle) {
        reticle.visible = !!pose;
        if (pose) reticle.matrix.fromArray(pose.transform.matrix);
      }
    }
  }

  _select(controller, inputLabel = 'controller input') {
    const now = performance.now();
    if (controller && now - (controller.userData.lastPlacementInputAt ?? 0) < 180) return;
    if (controller) controller.userData.lastPlacementInputAt = now;
    if (!this.enabled) {
      this.runtime.reportStatus?.(`Input detected (${inputLabel}), but placement mode is off.`);
      return;
    }
    // Controller hit testing is preferred. If unavailable, fall back to the
    // working gaze hit-test so a trigger press still performs a useful action.
    const transform = controller?.userData.latestPose ?? this._latestPose;
    if (!transform) {
      this.runtime.reportStatus?.(`Input detected (${inputLabel}), but no surface hit is available yet. Aim at a surface and try again.`);
      return;
    }

    const matrix = new THREE.Matrix4().fromArray(transform.matrix);
    const position = new THREE.Vector3().setFromMatrixPosition(matrix);
    const rotation = new THREE.Quaternion().setFromRotationMatrix(matrix);
    const surfaceUp = this._up.clone().applyQuaternion(rotation);
    if (Math.abs(surfaceUp.y) < 0.65) {
      this.runtime.reportStatus?.('Input detected, but this surface is too vertical. Try the floor, a table or a shelf.');
      return; // Horizontal surfaces only for this milestone.
    }

    const companion = this._getCompanion();
    if (!companion) {
      this.runtime.reportStatus?.('Input detected and a surface found, but no companion is loaded.');
      return;
    }
    companion.root.position.copy(position);
    companion.root.position.y += 0.02;
    companion.root.quaternion.setFromAxisAngle(this._up, Math.PI);
    this.runtime.reportStatus?.(`Companion placed using ${inputLabel}.`);
  }

  _getCompanion() {
    return this.runtime.activeCompanion ?? window.__activeCompanion;
  }
}
