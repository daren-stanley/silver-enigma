import * as THREE from 'three';

/**
 * Quest input + placement.
 *
 * Input events follow the same pattern as Slideways Pocket Garage:
 * renderer.xr.getController(index), connected/disconnected, selectstart,
 * selectend and squeezestart. Gamepad polling is an additional fallback for
 * browsers that expose button state but fail to forward select events.
 */
export class PlacementManager {
  constructor(runtime) {
    this.runtime = runtime;
    this.enabled = true;
    this.session = null;
    this.hitTestSource = null;
    this._latestPose = null;
    this._up = new THREE.Vector3(0, 1, 0);
    this._controllerReticles = new Map();
    this._lastInputAt = new WeakMap();

    this.reticle = this._makeReticle(0x36d399, 0.12, 0.15);
    runtime.scene.add(this.reticle);

    runtime.controllers.forEach((controller, index) => {
      controller.userData.inputIndex = index;
      controller.userData.inputSource = null;
      controller.userData.hitTestSource = null;
      controller.userData.latestPose = null;
      controller.userData.triggerWasPressed = false;
      controller.userData.squeezeWasPressed = false;

      const ray = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(0, 0, 0),
          new THREE.Vector3(0, 0, -1)
        ]),
        new THREE.LineBasicMaterial({ color: 0x36d399, transparent: true, opacity: 0.7 })
      );
      ray.scale.z = 3;
      controller.add(ray);

      const reticle = this._makeReticle(0xffc857, 0.09, 0.12);
      runtime.scene.add(reticle);
      this._controllerReticles.set(controller, reticle);

      controller.addEventListener('connected', event => {
        controller.userData.inputSource = event.data;
        this.runtime.reportStatus?.(
          `Controller connected (${event.data?.handedness ?? 'unknown'}). Aim and press the trigger to place.`
        );
        this._requestControllerHitTest(controller);
      });

      controller.addEventListener('disconnected', () => {
        controller.userData.inputSource = null;
        controller.userData.hitTestSource?.cancel?.();
        controller.userData.hitTestSource = null;
        controller.userData.latestPose = null;
        controller.userData.triggerWasPressed = false;
        controller.userData.squeezeWasPressed = false;
        reticle.visible = false;
      });

      // This is the same controller event path used by Pocket Garage.
      controller.addEventListener('selectstart', () => this._select(controller, 'trigger'));
      controller.addEventListener('selectend', () => {});
      controller.addEventListener('squeezestart', () => this._select(controller, 'grip'));
    });
  }

  _makeReticle(color, inner, outer) {
    const mesh = new THREE.Mesh(
      new THREE.RingGeometry(inner, outer, 32),
      new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide })
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.matrixAutoUpdate = false;
    mesh.visible = false;
    return mesh;
  }

  async _requestControllerHitTest(controller) {
    const source = controller.userData.inputSource;
    if (!this.session || !source?.targetRaySpace || !this.session.requestHitTestSource) return;
    try {
      controller.userData.hitTestSource = await this.session.requestHitTestSource({
        space: source.targetRaySpace
      });
    } catch (error) {
      console.warn('Controller hit test unavailable; gaze hit test remains available.', error);
    }
  }

  async start(session) {
    this.session = session;
    this.hitTestSource = null;

    // Keep a direct XRSession listener as a second route for select events.
    session.addEventListener('selectstart', event => {
      const controller = this.runtime.controllers.find(
        item => item.userData.inputSource === event.inputSource
      );
      this._select(controller ?? null, 'XR session trigger');
    });
    session.addEventListener('squeezestart', event => {
      const controller = this.runtime.controllers.find(
        item => item.userData.inputSource === event.inputSource
      );
      this._select(controller ?? null, 'XR session grip');
    });

    if (session.requestReferenceSpace && session.requestHitTestSource) {
      try {
        const viewerSpace = await session.requestReferenceSpace('viewer');
        this.hitTestSource = await session.requestHitTestSource({ space: viewerSpace });
      } catch (error) {
        console.warn('Viewer hit testing unavailable.', error);
      }
    }

    // Controllers can connect before start() is called.
    for (const controller of this.runtime.controllers) {
      if (controller.userData.inputSource && !controller.userData.hitTestSource) {
        this._requestControllerHitTest(controller);
      }
    }
    this.runtime.reportStatus?.('MR active. Aim a controller at a surface and press its trigger.');
  }

  update(frame, companion, mode) {
    if (!frame) {
      this.reticle.visible = false;
      for (const reticle of this._controllerReticles.values()) reticle.visible = false;
      return;
    }

    const referenceSpace = this.runtime.renderer.xr.getReferenceSpace();
    if (this.hitTestSource) {
      const hits = frame.getHitTestResults(this.hitTestSource);
      const pose = hits.length ? hits[0].getPose(referenceSpace) : null;
      this.reticle.visible = !!pose;
      if (pose) {
        this.reticle.matrix.fromArray(pose.transform.matrix);
        if (mode && companion) this._latestPose = pose.transform;
      }
    } else {
      this.reticle.visible = false;
    }

    for (const controller of this.runtime.controllers) {
      const source = controller.userData.inputSource;
      const reticle = this._controllerReticles.get(controller);
      const hitSource = controller.userData.hitTestSource;

      if (hitSource) {
        const hits = frame.getHitTestResults(hitSource);
        const pose = hits.length ? hits[0].getPose(referenceSpace) : null;
        controller.userData.latestPose = pose?.transform ?? null;
        if (reticle) {
          reticle.visible = !!pose;
          if (pose) reticle.matrix.fromArray(pose.transform.matrix);
        }
      } else if (reticle) {
        reticle.visible = false;
      }

      // Fallback for Quest/browser builds that update gamepad state but don't
      // dispatch selectstart to the Three.js controller object.
      const buttons = source?.gamepad?.buttons;
      const triggerPressed = !!buttons?.[0]?.pressed;
      const squeezePressed = !!buttons?.[1]?.pressed;
      if (triggerPressed && !controller.userData.triggerWasPressed) {
        this._select(controller, 'trigger button');
      }
      if (squeezePressed && !controller.userData.squeezeWasPressed) {
        this._select(controller, 'grip button');
      }
      controller.userData.triggerWasPressed = triggerPressed;
      controller.userData.squeezeWasPressed = squeezePressed;
    }
  }

  _select(controller, inputLabel) {
    // The controller event and gamepad polling can report the same physical
    // press. Debounce per controller, but never suppress a genuine first press.
    if (controller) {
      const now = performance.now();
      const last = this._lastInputAt.get(controller) ?? 0;
      if (now - last < 180) return;
      this._lastInputAt.set(controller, now);
    }

    if (!this.enabled) {
      this.runtime.reportStatus?.(`Input received (${inputLabel}); switch placement on to move the companion.`);
      return;
    }

    const transform = controller?.userData.latestPose ?? this._latestPose;
    if (!transform) {
      this.runtime.reportStatus?.(`Input received (${inputLabel}), but no surface hit is available. Aim at the floor/table and try again.`);
      return;
    }

    const matrix = new THREE.Matrix4().fromArray(transform.matrix);
    const position = new THREE.Vector3().setFromMatrixPosition(matrix);
    const rotation = new THREE.Quaternion().setFromRotationMatrix(matrix);
    const surfaceUp = this._up.clone().applyQuaternion(rotation);
    if (Math.abs(surfaceUp.y) < 0.65) {
      this.runtime.reportStatus?.('Input received, but that surface is too vertical. Try the floor, a table or a shelf.');
      return;
    }

    const companion = this.runtime.activeCompanion ?? window.__activeCompanion;
    if (!companion) {
      this.runtime.reportStatus?.('Input received and surface detected, but the companion is not loaded yet.');
      return;
    }

    companion.root.position.copy(position);
    companion.root.position.y += 0.02;
    companion.root.quaternion.setFromAxisAngle(this._up, Math.PI);
    this.runtime.reportStatus?.(`Placed companion using ${inputLabel}.`);
  }
}
