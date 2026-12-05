import { createRuntime } from './core/Runtime.js';
import { DesktopPreview } from './core/DesktopPreview.js';
import { CompanionLibrary } from './companions/CompanionLibrary.js';
import { CompanionManager } from './companions/CompanionManager.js';
import { XRInput } from './input/XRInput.js';
import { Interaction } from './interaction/Interaction.js';
import { WristHud } from './ui/WristHud.js';
import { FloatingMenu } from './ui/FloatingMenu.js';
import { AccessoryLibrary } from './accessories/AccessoryLibrary.js';
import { StorageManager } from './persistence/StorageManager.js';
import { LocalModelStore } from './persistence/LocalModelStore.js';
import './style.css';

const $ = selector => document.querySelector(selector);
const ui = {
  status: $('#status'), enter: $('#enter-ar'), companions: $('#companion-list'), poses: $('#pose-list'),
  add: $('#add'), credits: $('#credits'), customise: $('#customise'),
  modelFile: $('#model-file'), modelName: $('#model-name'), maskFile: $('#mask-file'), addModel: $('#add-model'), myModels: $('#my-models'), remove: $('#remove'), swap: $('#swap'), reset: $('#reset')
};

const runtime = createRuntime($('#app'));
const storage = new StorageManager();
// public/ is copied to the site root by Vite, so this works on GitHub Pages too.
const library = new CompanionLibrary(`${import.meta.env.BASE_URL}companions/`);
const accessories = new AccessoryLibrary(`${import.meta.env.BASE_URL}accessories/`);
const companions = new CompanionManager(runtime.scene, library, storage, accessories);
const input = new XRInput(runtime);
const hud = new WristHud(runtime, input);

function report(message) {
  ui.status.textContent = message;
  hud.set({ message });
}
const interaction = new Interaction({ runtime, input, companions, library, hud, report });
const menu = new FloatingMenu({ scene: runtime.scene, companions, accessories, actions: interaction });
function openMenu(tab) {
  menu.open(tab, runtime.getViewerPosition().clone(), runtime.getViewerForward());
}
// Wrist main menu buttons open the floating menu on that tab.
hud.onClick = id => { if (id.startsWith('menu:')) openMenu(id.slice(5)); };
input.uiPanels = () => [hud, menu];
const preview = new DesktopPreview(runtime, interaction, companions, () => [menu]);
// Handy for debugging in the browser console and for automated tests.
window.mrHouse = { runtime, library, accessories, companions, input, interaction, preview, hud, menu };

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
ui.customise.addEventListener('click', () => openMenu('accessories'));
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

// ------------------------------------------------------------- My models --
// Rigged .glb / .vrm files added from this device. Kept in IndexedDB, never uploaded.
async function loadLocalModels() {
  if (!LocalModelStore.available) return;
  for (const record of await LocalModelStore.all()) {
    try { await library.addLocal(record); }
    catch (error) { console.warn(`My model "${record.name}" could not be loaded:`, error); }
  }
  renderMyModels();
}

async function renderMyModels() {
  const records = LocalModelStore.available ? await LocalModelStore.all() : [];
  ui.myModels.replaceChildren(...records.map(record => {
    const li = document.createElement('li');
    const loaded = !!library.get(`local-${record.id}`);
    const label = document.createElement('span');
    label.textContent = `${record.name}${record.mask ? ' · outfit mask' : ''}${loaded ? '' : ' (failed to load)'}`;
    const remove = Object.assign(document.createElement('button'), { textContent: 'Remove' });
    remove.addEventListener('click', () => removeMyModel(record));
    li.append(label, remove);
    return li;
  }));
}

async function addMyModel() {
  const file = ui.modelFile.files[0];
  if (!file) return report('Choose a .glb or .vrm model file first.');
  const header = new TextDecoder().decode(await file.slice(0, 4).arrayBuffer());
  if (header !== 'glTF') return report(`"${file.name}" isn't a .glb or .vrm file. Convert it to glTF Binary (.glb) first.`);
  const name = ui.modelName.value.trim() || file.name.replace(/\.(glb|vrm)$/i, '');
  const record = { id: Date.now().toString(36), name, model: file, mask: ui.maskFile.files[0] ?? null, added: new Date().toISOString() };
  ui.addModel.disabled = true;
  report(`Loading "${name}"…`);
  try {
    const pkg = await library.addLocal(record); // check it works before saving
    await LocalModelStore.put(record);
    LocalModelStore.persist();
    const companion = companions.add(pkg.id, { position: [0.6, 0, -1.4] });
    companion.faceTowards(runtime.getViewerPosition());
    companions.changed('add');
    ui.modelFile.value = ui.maskFile.value = ui.modelName.value = '';
    report(`Added "${name}" to your models on this device. In MR, X adds it and Y swaps to it.`);
  } catch (error) {
    console.error(error);
    library.removePackage(`local-${record.id}`);
    report(`Couldn't add "${name}": ${error.message}`);
  } finally {
    ui.addModel.disabled = false;
    renderMyModels();
  }
}

async function removeMyModel(record) {
  const id = `local-${record.id}`;
  for (const companion of companions.items.filter(item => item.packageId === id)) companions.remove(companion);
  library.removePackage(id);
  await LocalModelStore.remove(record.id);
  if (!companions.items.length) spawnDefault();
  report(`Removed "${record.name}" from this device.`);
  renderMyModels();
}
ui.addModel.addEventListener('click', addMyModel);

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
  menu.close();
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
    await Promise.all([library.load(), accessories.load()]);
    await loadLocalModels();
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
