import * as THREE from 'three';
import { createRuntime } from './runtime/Runtime.js';
import { CompanionManager } from './companions/CompanionManager.js';
import { loadCompanion } from './companions/CompanionLoader.js';
import { PlacementManager } from './spatial/PlacementManager.js';
import { StorageManager } from './persistence/StorageManager.js';
import './style.css';

const status = document.querySelector('#status');
const enterButton = document.querySelector('#enter-ar');
const placeButton = document.querySelector('#place-mode');
const saveButton = document.querySelector('#save-place');
const resetButton = document.querySelector('#reset-place');

const storage = new StorageManager();
const runtime = createRuntime(document.body);
const companions = new CompanionManager(runtime.scene);
const placement = new PlacementManager(runtime);\nruntime.reportStatus = message => { status.textContent = message; };

let activeCompanion;
let placementMode = false;
let sessionStarting = false;

// Do not wait for isSessionSupported() here. On some Quest Browser versions
// that query can stall; requestSession must be attempted directly from the
// user's button gesture, as in the working Slideways Pocket Garage app.
function initialise() {
  status.textContent = navigator.xr
    ? 'Ready. Select Enter mixed reality on your Quest.'
    : 'WebXR is not exposed in this browser. Open this site in Meta Quest Browser.';
  enterButton.disabled = false;
}
enterButton.addEventListener('click', async () => {
  if (sessionStarting) return;
  sessionStarting = true;
  enterButton.disabled = true;
  try {
    status.textContent = 'Requesting mixed reality session…';
    const session = await runtime.enterAR();
    await placement.start(session);
    activeCompanion = await loadCompanion(`${import.meta.env.BASE_URL}companions/starter-human/manifest.json`, runtime);
    companions.add(activeCompanion);
    runtime.activeCompanion = activeCompanion;
    const saved = await storage.get('starter-human-placement');
    if (saved?.position) {
      activeCompanion.root.position.fromArray(saved.position);
      activeCompanion.root.quaternion.fromArray(saved.quaternion);
      status.textContent = 'Restored saved local placement. Persistent anchor restoration will be added in the next milestone.';
    } else {
      status.textContent = 'Point at a surface and select to place your companion.';
      placementMode = true;
      placement.enabled = true;
    }
    placeButton.disabled = false;
    saveButton.disabled = false;
    resetButton.disabled = false;
    placeButton.textContent = placementMode ? 'Placement active' : 'Move companion';
  } catch (error) {
    console.error(error);
    status.textContent = `Could not start MR: ${error?.message || error}`;
  } finally {
    sessionStarting = false;
    enterButton.disabled = !!runtime.renderer.xr.isPresenting;
  }
});

placeButton.addEventListener('click', () => {
  placementMode = !placementMode;
  placement.enabled = placementMode;
  placeButton.textContent = placementMode ? 'Placement active' : 'Move companion';
  status.textContent = placementMode ? 'Point at a surface and select to move the companion.' : 'Companion placement locked.';
});
saveButton.addEventListener('click', async () => {
  if (!activeCompanion) return;
  await storage.set('starter-human-placement', {
    position: activeCompanion.root.position.toArray(),
    quaternion: activeCompanion.root.quaternion.toArray()
  });
  status.textContent = 'Saved a session-local placement snapshot. Spatial-anchor persistence is a follow-up task.';
});
resetButton.addEventListener('click', () => {
  if (!activeCompanion) return;
  activeCompanion.root.position.set(0, 0, -1.5);
  activeCompanion.root.rotation.set(0, Math.PI, 0);
  placement.enabled = true;
  placementMode = true;
  placeButton.textContent = 'Placement active';
});
runtime.onFrame((frame, time, delta) => {
  if (activeCompanion) activeCompanion.update(delta, runtime.getViewerPosition());
  placement.update(frame, activeCompanion, placementMode);
});
runtime.onSessionEnd(() => {
  status.textContent = 'Mixed reality session ended. Re-enter to continue.';
  enterButton.disabled = false;
  placeButton.disabled = saveButton.disabled = resetButton.disabled = true;
});
initialise();
