import { createRuntime } from './core/Runtime.js';
import { DesktopPreview } from './core/DesktopPreview.js';
import { CompanionLibrary } from './companions/CompanionLibrary.js';
import { CompanionManager } from './companions/CompanionManager.js';
import { XRInput } from './input/XRInput.js';
import { Interaction } from './interaction/Interaction.js';
import { WristHud } from './ui/WristHud.js';
import { StorageManager } from './persistence/StorageManager.js';
import './style.css';

const $ = selector => document.querySelector(selector);
const ui = {
  status: $('#status'), enter: $('#enter-ar'), companions: $('#companion-list'), poses: $('#pose-list'),
  add: $('#add'), credits: $('#credits'), remove: $('#remove'), swap: $('#swap'), reset: $('#reset')
};

const runtime = createRuntime($('#app'));
const storage = new StorageManager();
// public/ is copied to the site root by Vite, so this works on GitHub Pages too.
const library = new CompanionLibrary(`${import.meta.env.BASE_URL}companions/`);
const companions = new CompanionManager(runtime.scene, library, storage);
const input = new XRInput(runtime);
const hud = new WristHud(runtime, input);

function report(message) {
  ui.status.textContent = message;
  hud.set({ message });
}
const interaction = new Interaction({ runtime, input, companions, library, hud, report });
const preview = new DesktopPreview(runtime, interaction, companions);
// Handy for debugging in the browser console and for automated tests.
window.mrHouse = { runtime, library, companions, input, interaction, preview };

function refreshUi() {
  const selected = companions.selected;
  ui.companions.replaceChildren(...companions.items.map((item, i) => new Option(`${i + 1}. ${item.name}`, i, false, item === selected)));
  ui.poses.replaceChildren(...(selected?.poseOrder ?? []).map(key => new Option(selected.poses[key].label ?? key, key, false, key === selected.poseKey)));
  const credits = selected?.manifest.credits;
  ui.credits.replaceChildren();
  if (credits) {
    const link = Object.assign(document.createElement('a'), { href: credits.source ?? '#', target: '_blank', rel: 'noopener', textContent: `“${credits.title ?? selected.name}”` });
    ui.credits.append('Model: ', link, ` by ${credits.author ?? 'unknown'}${credits.license ? ` · ${credits.license}` : ''}`);
  }
  ui.poses.disabled = ui.remove.disabled = ui.swap.disabled = !selected;
  hud.set({
    title: selected ? selected.name : 'MR House',
    subtitle: selected ? `Pose: ${selected.poseLabel}  ·  ${companions.items.length} in room` : 'No companion selected'
  });
}
companions.onChange(refreshUi);

ui.companions.addEventListener('change', () => companions.select(companions.items[+ui.companions.value]));
ui.poses.addEventListener('change', () => interaction.setPose(ui.poses.value));
ui.add.addEventListener('click', () => interaction.addCompanion());
ui.remove.addEventListener('click', () => interaction.removeCompanion());
ui.swap.addEventListener('click', () => interaction.swapCompanion());
ui.reset.addEventListener('click', () => {
  companions.clear();
  storage.remove('layout');
  spawnDefault();
  report('Room reset.');
});

function spawnDefault() {
  const first = library.packages[0];
  const companion = companions.add(first.id, { position: [0, 0, -1.5] });
  companion.faceTowards(runtime.getViewerPosition());
  companions.changed('add');
}

let sessionStarting = false;
ui.enter.addEventListener('click', async () => {
  if (sessionStarting || runtime.presenting) return;
  sessionStarting = true;
  ui.enter.disabled = true;
  try {
    report('Requesting mixed reality session…');
    await runtime.enterAR();
  } catch (error) {
    console.error(error);
    report(`Could not start mixed reality: ${error?.message ?? error}`);
  } finally {
    sessionStarting = false;
    ui.enter.disabled = runtime.presenting;
  }
});

let placeInFrontOnFirstFrame = false;
runtime.onSessionStart(session => {
  input.attachSession(session);
  preview.setActive(false);
  // The saved layout is relative to where this session's floor origin is;
  // until spatial anchors are added, a fresh room starts with one companion
  // in front of you.
  placeInFrontOnFirstFrame = !companions.items.length;
  report('Mixed reality active. Aim at the floor or sofa and pull the trigger to place your companion.');
});
runtime.onSessionEnd(() => {
  input.detachSession();
  preview.setActive(true);
  ui.enter.disabled = false;
  report('Mixed reality session ended.');
});

runtime.onFrame((delta, frame) => {
  if (runtime.presenting) {
    input.update(frame);
    if (placeInFrontOnFirstFrame && frame) {
      placeInFrontOnFirstFrame = false;
      interaction.addCompanion();
    }
    interaction.update(delta);
  } else {
    preview.update();
  }
  companions.update(delta, runtime.getViewerPosition());
  hud.update(runtime.presenting);
});

(async function start() {
  try {
    await library.load();
    if (!companions.restore(storage.get('layout'))) spawnDefault();
    refreshUi();
    report(navigator.xr
      ? 'Ready. On Quest, press Enter mixed reality. Here you can preview: click the floor or sofa to place.'
      : 'Desktop preview (no WebXR here). Open this page in Meta Quest Browser for mixed reality.');
  } catch (error) {
    console.error(error);
    report(`Could not load companions: ${error.message}`);
  }
})();
