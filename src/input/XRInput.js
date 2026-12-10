import * as THREE from 'three';

// xr-standard gamepad mapping used by Quest Touch controllers.
const BUTTONS = { 0: 'trigger', 1: 'grip', 3: 'stick', 4: 'primary', 5: 'secondary' };
const MIN_SURFACE_UP = 0.65; // cos(~50°): flatter than this counts as a seat/floor/table
const RAY_COLOR = 0x9be7ff;
const RAY_COMPANION_COLOR = 0xffe066;

/**
 * One source of truth for Quest controller and hand input.
 *
 * Why this exists: the previous version listened to three.js controller
 * events, raw XRSession events and gamepad polling at the same time, so one
 * trigger pull could fire up to three times (the session route was not
 * debounced) and grip did the same thing as trigger. Here:
 *  - sources with a gamepad (Touch controllers) are polled once per frame
 *    with edge detection: press and release for every button, plus the
 *    thumbstick axes;
 *  - sources without a gamepad (hand tracking) use select/squeeze events.
 * Each source also gets its own hit-test ray so it can aim at real surfaces,
 * with a floor-plane fallback when hit testing is unavailable.
 */
export class XRInput {
  constructor(runtime) {
    this.runtime = runtime;
    this.session = null;
    this.hands = [];
    this.handlers = { press: [], release: [] };
    this.raycaster = new THREE.Raycaster();
    this.raycastTargets = () => [];
    this.uiPanels = () => []; // CanvasPanels the ray can point at
    this.handGestures = true; // off: tracked hands (no controller) only click menu buttons

    for (let index = 0; index < 2; index++) this.hands.push(this._createHand(index));
  }

  on(type, fn) { this.handlers[type].push(fn); }
  _emit(type, hand, button) { for (const fn of this.handlers[type]) fn(hand, button); }

  _createHand(index) {
    const { renderer, scene } = this.runtime;
    const controller = renderer.xr.getController(index);
    const grip = renderer.xr.getControllerGrip(index);
    scene.add(controller, grip);

    const rayGeometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]);
    const ray = new THREE.Line(rayGeometry, new THREE.LineBasicMaterial({ color: RAY_COLOR, transparent: true, opacity: 0.8 }));
    ray.visible = false;
    controller.add(ray);

    const reticle = new THREE.Mesh(
      new THREE.RingGeometry(0.05, 0.07, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x36d399, side: THREE.DoubleSide, depthTest: false, transparent: true })
    );
    reticle.renderOrder = 10;
    reticle.matrixAutoUpdate = false;
    reticle.visible = false;
    scene.add(reticle);

    const hand = {
      index, controller, grip, ray, reticle,
      source: null,
      handedness: 'none',
      hitTestSource: null,
      pressed: {},
      axes: new THREE.Vector2(),
      origin: new THREE.Vector3(),
      direction: new THREE.Vector3(0, 0, -1),
      surface: null,     // { point, normal, distance, horizontal, fallback }
      ui: null,          // { panel, id, distance } when the ray is on a menu
      companion: null,   // companion under the ray
      companionDistance: Infinity,
      get connected() { return !!this.source; },
      get hasGamepad() { return !!this.source?.gamepad?.buttons?.length; },
      // Quest Browser gives tracked hands a gamepad too (pinch on button 0), so
      // "is it a hand" has to come from the XRHand, not from the gamepad.
      get isHand() { return !!this.source?.hand || !!this.source?.profiles?.some(p => p.includes('hand')); },
      get isController() { return this.hasGamepad && !this.isHand; }
    };

    controller.addEventListener('connected', event => {
      hand.source = event.data;
      hand.handedness = event.data?.handedness ?? 'none';
      hand.pressed = {};
      ray.visible = event.data?.targetRayMode === 'tracked-pointer';
      this._requestHitTest(hand);
    });
    controller.addEventListener('disconnected', () => {
      hand.hitTestSource?.cancel?.();
      Object.assign(hand, { source: null, hitTestSource: null, surface: null, companion: null, handedness: 'none', pressed: {} });
      ray.visible = false;
      reticle.visible = false;
    });
    // Hand tracking: pinch arrives as select, grab as squeeze. Controllers with
    // a gamepad are ignored here because polling already handles them.
    const forward = (type, button) => () => { if (hand.source && !hand.hasGamepad) this._emit(type, hand, button); };
    controller.addEventListener('selectstart', forward('press', 'trigger'));
    controller.addEventListener('selectend', forward('release', 'trigger'));
    controller.addEventListener('squeezestart', forward('press', 'grip'));
    controller.addEventListener('squeezeend', forward('release', 'grip'));
    return hand;
  }

  async _requestHitTest(hand) {
    const source = hand.source;
    if (!this.session?.requestHitTestSource || !source?.targetRaySpace || hand.hitTestSource) return;
    try {
      const hitTestSource = await this.session.requestHitTestSource({ space: source.targetRaySpace });
      if (hand.source === source) hand.hitTestSource = hitTestSource;
      else hitTestSource.cancel();
    } catch (error) {
      console.warn('Hit test unavailable for controller; using floor fallback.', error);
    }
  }

  attachSession(session) {
    this.session = session;
    for (const hand of this.hands) if (hand.source) this._requestHitTest(hand);
  }

  detachSession() {
    this.session = null;
    for (const hand of this.hands) {
      hand.hitTestSource = null;
      hand.reticle.visible = false;
    }
  }

  /** Whether this source may act on companions and surfaces (controllers always; hands when gestures are on). */
  acceptsWorld(hand) { return this.handGestures || !hand.isHand; }

  byHandedness(handedness) { return this.hands.find(hand => hand.source && hand.handedness === handedness); }

  update(frame) {
    const referenceSpace = this.runtime.renderer.xr.getReferenceSpace();
    const targets = this.raycastTargets();
    const panels = this.uiPanels().filter(panel => panel.mesh.visible);
    const hovers = new Map();
    for (const hand of this.hands) {
      if (!hand.source) continue;
      hand.controller.updateMatrixWorld(true);
      hand.origin.setFromMatrixPosition(hand.controller.matrixWorld);
      hand.direction.set(0, 0, -1).transformDirection(hand.controller.matrixWorld);

      this._updateUiHit(hand, panels);
      if (hand.ui) hovers.set(hand.ui.panel, hand.ui.id);
      if (this.acceptsWorld(hand)) {
        this._updateSurface(hand, frame, referenceSpace);
        this._updateCompanionHit(hand, targets);
      } else {
        hand.surface = hand.companion = null;
        hand.companionDistance = Infinity;
      }
      this._updateVisuals(hand);
      this._pollGamepad(hand);
    }
    for (const panel of this.uiPanels()) panel.setHover(hovers.get(panel) ?? null);
  }

  _updateUiHit(hand, panels) {
    hand.ui = null;
    if (!panels.length) return;
    this.raycaster.set(hand.origin, hand.direction);
    // A panel riding on this controller (menu / wrist panel) can't be clicked by its own ray.
    const own = panel => { for (let o = panel.mesh.parent; o; o = o.parent) if (o === hand.grip || o === hand.controller) return true; return false; };
    const hit = this.raycaster.intersectObjects(panels.filter(panel => !own(panel)).map(panel => panel.mesh), false)[0];
    if (!hit) return;
    const panel = hit.object.userData.panel;
    hand.ui = { panel, id: panel.hitTest(hit.uv), distance: hit.distance };
  }

  _updateSurface(hand, frame, referenceSpace) {
    hand.surface = null;
    if (hand.hitTestSource && frame && referenceSpace) {
      const pose = frame.getHitTestResults(hand.hitTestSource)[0]?.getPose(referenceSpace);
      if (pose) {
        const matrix = new THREE.Matrix4().fromArray(pose.transform.matrix);
        const point = new THREE.Vector3().setFromMatrixPosition(matrix);
        const normal = new THREE.Vector3(0, 1, 0).applyQuaternion(new THREE.Quaternion().setFromRotationMatrix(matrix));
        hand.surface = { point, normal, matrix, distance: point.distanceTo(hand.origin), horizontal: normal.y > MIN_SURFACE_UP, fallback: false };
        return;
      }
    }
    // Fallback: the floor of the local-floor reference space (y = 0).
    if (hand.direction.y < -0.05) {
      const t = -hand.origin.y / hand.direction.y;
      if (t > 0 && t < 15) {
        const point = hand.origin.clone().addScaledVector(hand.direction, t);
        const matrix = new THREE.Matrix4().makeTranslation(point.x, point.y, point.z);
        hand.surface = { point, normal: new THREE.Vector3(0, 1, 0), matrix, distance: t, horizontal: true, fallback: true };
      }
    }
  }

  _updateCompanionHit(hand, targets) {
    hand.companion = null;
    hand.companionDistance = Infinity;
    if (!targets.length || hand.ui) return;
    this.raycaster.set(hand.origin, hand.direction);
    const hit = this.raycaster.intersectObjects(targets, false)[0];
    if (hit && (!hand.surface || hit.distance < hand.surface.distance + 0.25)) {
      hand.companion = hit.object.userData.companion;
      hand.companionDistance = hit.distance;
      hand.companionPoint = hit.point;
    }
  }

  _updateVisuals(hand) {
    if (hand.source?.targetRayMode === 'tracked-pointer') hand.ray.visible = !!hand.ui || this.acceptsWorld(hand);
    const length = hand.ui ? hand.ui.distance : hand.companion ? hand.companionDistance : hand.surface?.distance ?? 3;
    hand.ray.scale.z = Math.max(0.05, length);
    hand.ray.material.color.setHex(hand.ui || hand.companion ? RAY_COMPANION_COLOR : RAY_COLOR);
    const showReticle = !!hand.surface && !hand.ui; // the trigger places there, even through a companion
    hand.reticle.visible = showReticle;
    if (showReticle) {
      hand.reticle.matrix.copy(hand.surface.matrix);
      hand.reticle.material.color.setHex(hand.surface.horizontal ? 0x36d399 : 0xf87171);
    }
  }

  _pollGamepad(hand) {
    const gamepad = hand.source.gamepad;
    if (!gamepad?.buttons?.length) { hand.axes.set(0, 0); return; }
    for (const [i, name] of Object.entries(BUTTONS)) {
      // A hand's other buttons are gestures (palm-up menu pinch, swipes), not A/B/X/Y.
      if (hand.isHand && name !== 'trigger') continue;
      const isDown = !!gamepad.buttons[i]?.pressed;
      const wasDown = !!hand.pressed[name];
      hand.pressed[name] = isDown;
      if (isDown && !wasDown) this._emit('press', hand, name);
      else if (!isDown && wasDown) this._emit('release', hand, name);
    }
    const axes = gamepad.axes ?? [];
    // xr-standard puts the thumbstick on axes 2/3; some runtimes use 0/1.
    const x = axes.length >= 4 ? axes[2] : axes[0] ?? 0;
    const y = axes.length >= 4 ? axes[3] : axes[1] ?? 0;
    hand.axes.set(Math.abs(x) > 0.15 ? x : 0, Math.abs(y) > 0.15 ? y : 0);
  }
}
