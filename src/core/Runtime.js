import * as THREE from 'three';

/** Renderer, scene, camera, render loop and the immersive-ar session. */
export function createRuntime(container) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.01, 50);
  camera.position.set(0.4, 1.6, 2.2);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.xr.enabled = true;
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  container.appendChild(renderer.domElement);

  // Lights only affect lit materials (accessories); the wireframe and unlit
  // models ignore them.
  scene.add(new THREE.HemisphereLight(0xffffff, 0x556070, 1.8));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(1, 3, 2);
  scene.add(sun);

  const frameCallbacks = [];
  const startCallbacks = [];
  const endCallbacks = [];
  let previous = 0;
  renderer.setAnimationLoop((time, frame) => {
    const delta = previous ? Math.min((time - previous) / 1000, 0.05) : 0;
    previous = time;
    for (const fn of frameCallbacks) fn(delta, frame, time);
    renderer.render(scene, camera);
  });
  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  const viewer = new THREE.Vector3();
  return {
    scene, camera, renderer,
    get presenting() { return renderer.xr.isPresenting; },

    async enterAR() {
      if (!navigator.xr) throw new Error('WebXR is not available. Open this page in Meta Quest Browser.');
      // Proven Quest startup: request straight from the button gesture,
      // require only local-floor, keep everything else optional.
      renderer.xr.setReferenceSpaceType('local-floor');
      const session = await navigator.xr.requestSession('immersive-ar', {
        requiredFeatures: ['local-floor'],
        optionalFeatures: ['hit-test', 'hand-tracking', 'plane-detection', 'mesh-detection']
      });
      session.addEventListener('end', () => endCallbacks.forEach(fn => fn(session)));
      await renderer.xr.setSession(session);
      startCallbacks.forEach(fn => fn(session));
      return session;
    },
    /** Leave mixed reality (back to the 2D page). */
    exitAR() { return renderer.xr.getSession()?.end(); },
    onFrame(fn) { frameCallbacks.push(fn); },
    onSessionStart(fn) { startCallbacks.push(fn); },
    onSessionEnd(fn) { endCallbacks.push(fn); },

    /** Viewer head position in world space (XR camera when presenting). */
    getViewerPosition() {
      const source = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
      return source.getWorldPosition(viewer);
    },
    getViewerForward(target = new THREE.Vector3()) {
      const source = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
      source.getWorldDirection(target);
      target.y = 0;
      return target.lengthSq() > 1e-6 ? target.normalize() : target.set(0, 0, -1);
    }
  };
}
