import * as THREE from 'three';

export function createRuntime(container) {
  const scene = new THREE.Scene();
  scene.background = null;
  const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.01, 30);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.xr.enabled = true;
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  container.appendChild(renderer.domElement);

  scene.add(new THREE.HemisphereLight(0xffffff, 0x777788, 2));
  const key = new THREE.DirectionalLight(0xffffff, 2);
  key.position.set(2, 4, 2);
  scene.add(key);

  const controllers = [renderer.xr.getController(0), renderer.xr.getController(1)];
  controllers.forEach((controller, index) => {
    controller.userData.inputIndex = index;
    scene.add(controller);
  });
  const hands = [renderer.xr.getHand(0), renderer.xr.getHand(1)];
  hands.forEach(hand => scene.add(hand));

  const frameCallbacks = [];
  const endCallbacks = [];
  let previous = 0;
  renderer.setAnimationLoop((time, frame) => {
    const delta = previous ? Math.min((time - previous) / 1000, 0.05) : 0;
    previous = time;
    frameCallbacks.forEach(fn => fn(frame, time, delta));
    renderer.render(scene, camera);
  });
  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  return {
    scene, camera, renderer, controllers, hands,
    async enterAR() {
      if (!navigator.xr) {
        throw new Error('WebXR is not available. Open this page in Meta Quest Browser.');
      }

      // Match the proven startup sequence in Slideways Pocket Garage:
      // request immersive-ar directly from the button gesture, require the
      // floor reference space, and keep additional capabilities optional.
      renderer.xr.setReferenceSpaceType('local-floor');
      const session = await navigator.xr.requestSession('immersive-ar', {
        requiredFeatures: ['local-floor'],
        optionalFeatures: ['hand-tracking', 'hit-test', 'plane-detection', 'mesh-detection']
      });
      await renderer.xr.setSession(session);
      session.addEventListener('end', () => endCallbacks.forEach(fn => fn()));
      return session;
    },
    onFrame(fn) { frameCallbacks.push(fn); },
    onSessionEnd(fn) { endCallbacks.push(fn); },
    getViewerPosition() {
      const p = new THREE.Vector3();
      renderer.xr.getCamera().getWorldPosition(p);
      return p;
    }
  };
}
