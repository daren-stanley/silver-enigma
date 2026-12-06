import * as THREE from 'three';
import { createRuntime } from './core/Runtime.js';
import { DesktopPreview } from './core/DesktopPreview.js';
import { CompanionLibrary } from './companions/CompanionLibrary.js';
import { CompanionManager } from './companions/CompanionManager.js';
import { CustomPoses } from './companions/CustomPoses.js';
import { XRInput } from './input/XRInput.js';
import { Interaction } from './interaction/Interaction.js';
import { WristHud } from './ui/WristHud.js';
import { FloatingMenu } from './ui/FloatingMenu.js';
import { AccessoryLibrary } from './accessories/AccessoryLibrary.js';
import { StorageManager } from './persistence/StorageManager.js';
import { LocalModelStore } from './persistence/LocalModelStore.js';
import { sniffModel, listArchiveModels } from './companions/types/modelFiles.js';
import { BonePicker } from './ui/BonePicker.js';
import './style.css';

const $ = selector => document.querySelector(selector);
const ui = {
  status: $('#status'), enter: $('#enter-ar'), companions: $('#companion-list'), poses: $('#pose-list'),
  add: $('#add'), credits: $('#credits'), customise: $('#customise'),
  modelFile: $('#model-file'), modelName: $('#model-name'), maskFile: $('#mask-file'), addModel: $('#add-model'), myModels: $('#my-models'),
  mmdChoose: $('#mmd-choose'), mmdModel: $('#mmd-model'), mmdAdd: $('#mmd-add'), mmdDone: $('#mmd-done'),
  bonePreview: $('#bone-preview'), boneCaption: $('#bone-caption'),
  boneForm: $('#bone-form'), boneTitle: $('#bone-title'), boneRows: $('#bone-rows'), boneApply: $('#bone-apply'), boneCancel: $('#bone-cancel'), remove: $('#remove'), swap: $('#swap'), reset: $('#reset'),
  savePose: $('#save-pose'), deletePose: $('#delete-pose')
};

const runtime = createRuntime($('#app'));
const storage = new StorageManager();
// public/ is copied to the site root by Vite, so this works on GitHub Pages too.
const library = new CompanionLibrary(`${import.meta.env.BASE_URL}companions/`);
const customPoses = new CustomPoses(storage, library); // saved poses, shared by every companion
const accessories = new AccessoryLibrary(`${import.meta.env.BASE_URL}accessories/`);
const companions = new CompanionManager(runtime.scene, library, storage, accessories);
const input = new XRInput(runtime);
const hud = new WristHud(runtime, input);

function report(message) {
  ui.status.textContent = message;
  hud.set({ message });
}
const interaction = new Interaction({ runtime, input, companions, library, hud, report, poses: customPoses });
const menu = new FloatingMenu({ scene: runtime.scene, companions, accessories, actions: interaction });
function openMenu(tab) {
  menu.open(tab, runtime.getViewerPosition().clone(), runtime.getViewerForward());
}
// Wrist main menu buttons open the floating menu on that tab.
hud.onClick = id => { if (id.startsWith('menu:')) openMenu(id.slice(5)); };
input.uiPanels = () => [hud, menu];
const preview = new DesktopPreview(runtime, interaction, companions, () => [menu]);
// Handy for debugging in the browser console and for automated tests.
window.mrHouse = { runtime, library, customPoses, accessories, companions, input, interaction, preview, hud, menu, get bonePicker() { return bonePicker; } };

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
  ui.poses.disabled = ui.remove.disabled = ui.swap.disabled = ui.savePose.disabled = !selected;
  ui.deletePose.hidden = !selected?.pose?.custom;
  hud.set({
    title: selected ? selected.name : 'MR House',
    subtitle: selected ? `Pose: ${selected.poseLabel}  ·  ${companions.items.length} in room` : 'No companion selected'
  });
}
companions.onChange(refreshUi);

ui.companions.addEventListener('change', () => companions.select(companions.items[+ui.companions.value]));
ui.poses.addEventListener('change', () => interaction.setPose(ui.poses.value));
ui.add.addEventListener('click', () => interaction.addCompanion());
ui.savePose.addEventListener('click', () => interaction.savePose());
ui.deletePose.addEventListener('click', () => interaction.deletePose());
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
// Rigged .glb / .vrm / .fbx / MMD (.pmx) files, or zips of them, added from this device. Kept in IndexedDB, never uploaded.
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
    label.textContent = `${record.name}${record.mask ? ' · outfit mask' : ''}${record.bones ? ' · bones mapped' : ''}${loaded ? '' : ' (failed to load)'}`;
    const bones = Object.assign(document.createElement('button'), { textContent: 'Bones…', className: 'bones' });
    bones.addEventListener('click', () => remapMyModel(record));
    const remove = Object.assign(document.createElement('button'), { textContent: 'Remove' });
    remove.addEventListener('click', () => removeMyModel(record));
    li.append(label, bones, remove);
    return li;
  }));
}

async function addMyModel() {
  const file = ui.modelFile.files[0];
  if (!file) return report('Choose a model file first (.glb, .vrm, .fbx, .pmx, .xps, or a .zip / .7z / .rar with one).');
  if (!sniffModel(new Uint8Array(await file.slice(0, 32).arrayBuffer()))) {
    return report(`"${file.name}" isn't a model file the app can read: use .glb, .vrm, .fbx (7.x), MMD .pmx or XNALara .xps, ideally as the .zip / .7z / .rar it came in so its textures come too.`);
  }
  const name = ui.modelName.value.trim() || file.name.replace(/\.(glb|vrm|fbx|zip|7z|rar|pmx|pmd|xps)$/i, '');
  const record = { id: Date.now().toString(36), name, model: file, mask: ui.maskFile.files[0] ?? null, added: new Date().toISOString() };
  // An archive can hold several characters or outfits: let the user pick.
  let models = [];
  if (/^(zip|7z|rar)$/.test(sniffModel(new Uint8Array(await file.slice(0, 32).arrayBuffer())))) {
    report(`Opening "${file.name}"…`);
    ui.addModel.disabled = true;
    try { models = await listArchiveModels(new Uint8Array(await file.arrayBuffer())); } catch (error) { console.warn(error); } finally { ui.addModel.disabled = false; }
  }
  if (models.length > 1) return chooseZipModel(file, models);
  ui.addModel.disabled = true;
  try {
    if (await installMyModel(record)) ui.modelFile.value = ui.maskFile.value = ui.modelName.value = '';
  } finally {
    ui.addModel.disabled = false;
  }
}

function chooseZipModel(file, models) {
  ui.mmdChoose.hidden = false;
  const mb = size => `${(size / 1048576).toFixed(1)} MB`;
  ui.mmdModel.replaceChildren(...models.map((model, i) => new Option(`${model.name} (${model.path}, ${mb(model.size)})`, i)));
  report(`"${file.name}" holds ${models.length} models. Pick one and press Add this model.`);
  ui.mmdAdd.onclick = async () => {
    const model = models[ui.mmdModel.value];
    // Same model name twice (outfit variants): add the folder to tell them apart.
    const folder = model.path.split('/').slice(-2, -1)[0];
    const twin = models.filter(m => m.name === model.name).length > 1 && folder;
    const name = ui.modelName.value.trim() || (twin ? `${model.name} (${folder})` : model.name);
    const record = { id: Date.now().toString(36), name, model: file, entry: model.entry, mask: null, added: new Date().toISOString() };
    ui.mmdAdd.disabled = true;
    try { await installMyModel(record); } finally { ui.mmdAdd.disabled = false; }
    ui.modelName.value = '';
  };
  ui.mmdDone.onclick = () => {
    ui.mmdChoose.hidden = true;
    ui.modelFile.value = ui.maskFile.value = ui.modelName.value = '';
  };
  ui.mmdChoose.scrollIntoView({ block: 'nearest' });
}

/**
 * Load a model record, and only if it works save it and put it in the room.
 * If its skeleton isn't recognised, open the bone form instead.
 */
async function installMyModel(record, { replacing = false, place = true } = {}) {
  const id = `local-${record.id}`;
  report(`Loading "${record.name}"…`);
  try {
    const pkg = await library.addLocal(record);
    await LocalModelStore.put(record);
    LocalModelStore.persist();
    if (place && !companions.items.some(item => item.packageId === id)) {
      const companion = companions.add(pkg.id, { position: [0.6, 0, -1.4] });
      companion.faceTowards(runtime.getViewerPosition());
      companions.changed('add');
    }
    report(replacing ? `Updated the bones of "${record.name}".`
      : `Added "${record.name}" to your models on this device. In MR, X adds it and Y swaps to it.`);
    return true;
  } catch (error) {
    if (error.code === 'bones') console.info(`[my models] ${error.message}`); // expected: the form handles it
    else console.error(error);
    library.removePackage(id);
    if (error.code === 'bones') {
      report(`"${record.name}": some bones weren't recognised. Pick them below, then press Use these bones.`);
      showBoneForm(record, error.boneNames, { ...error.guess, ...record.bones }, error.missing, { model: error.model });
    } else report(`Couldn't add "${record.name}": ${error.message}`);
    return false;
  } finally {
    renderMyModels();
  }
}

// Joint labels for the bone form; "left" is the character's own left.
const JOINT_LABELS = {
  hips: 'Hips (pelvis, root of legs and spine)', spine: 'Spine (first bone above the hips)', neck: 'Neck', head: 'Head',
  lUpperArm: 'Left upper arm (shoulder joint)', lForearm: 'Left forearm (elbow)', lHand: 'Left hand (wrist)',
  rUpperArm: 'Right upper arm (shoulder joint)', rForearm: 'Right forearm (elbow)', rHand: 'Right hand (wrist)',
  lThigh: 'Left thigh (hip joint)', lShin: 'Left shin (knee)', lFoot: 'Left foot (ankle)',
  rThigh: 'Right thigh (hip joint)', rShin: 'Right shin (knee)', rFoot: 'Right foot (ankle)'
};

let bonePicker = null;

function closeBoneForm() {
  ui.boneForm.hidden = true;
  bonePicker?.dispose();
  bonePicker = null;
}

/**
 * A dropdown per joint listing the model's bones, pre-filled with the guesses,
 * next to a 3D view of the skeleton: pick a joint, then click its bone.
 * model: the loaded model to preview (the package template for a saved model).
 */
function showBoneForm(record, boneNames, chosen, missing = [], { model = null } = {}) {
  ui.boneForm.hidden = false;
  ui.boneTitle.textContent = `Bones for "${record.name}"`;
  const rows = {};
  ui.boneRows.replaceChildren(...Object.entries(JOINT_LABELS).map(([joint, text]) => {
    const label = document.createElement('label');
    label.textContent = text;
    if (missing.includes(joint)) label.classList.add('missing');
    const select = document.createElement('select');
    select.dataset.joint = joint;
    select.append(new Option('— choose a bone —', ''), ...boneNames.map(name => new Option(name, name, false, chosen[joint] === name)));
    label.append(select);
    rows[joint] = { label, select };
    return label;
  }));
  const current = () => Object.fromEntries(Object.entries(rows).map(([joint, row]) => [joint, row.select.value]));
  const setActive = joint => {
    for (const [name, row] of Object.entries(rows)) row.label.classList.toggle('active', name === joint);
    bonePicker?.setActive(joint, JOINT_LABELS[joint].split(' (')[0]);
  };
  const nextUnset = after => {
    const order = Object.keys(JOINT_LABELS);
    const start = order.indexOf(after) + 1;
    return [...order.slice(start), ...order.slice(0, start)].find(joint => !rows[joint].select.value);
  };

  bonePicker?.dispose();
  bonePicker = null;
  ui.bonePreview.hidden = ui.boneCaption.hidden = !model;
  if (model) {
    bonePicker = new BonePicker(ui.bonePreview, ui.boneCaption);
    bonePicker.labels = Object.fromEntries(Object.entries(JOINT_LABELS).map(([joint, text]) => [joint, text.split(' (')[0]]));
    // Look at the character's front: its left hand is on the viewer's right.
    model.updateMatrixWorld(true);
    const find = name => { let found = null; model.traverse(n => { if (!found && n.isBone && n.name === name) found = n; }); return found; };
    const lHand = chosen.lHand && find(chosen.lHand), rHand = chosen.rHand && find(chosen.rHand);
    const faceZ = lHand && rHand && lHand.getWorldPosition(new THREE.Vector3()).x < rHand.getWorldPosition(new THREE.Vector3()).x ? -1 : 1;
    bonePicker.show(model, { faceZ });
    bonePicker.setAssignments(current());
    bonePicker.onPick = (joint, bone) => {
      rows[joint].select.value = bone;
      rows[joint].label.classList.remove('missing');
      bonePicker.setAssignments(current());
      setActive(nextUnset(joint) ?? joint);
    };
  }
  for (const [joint, row] of Object.entries(rows)) {
    row.select.addEventListener('focus', () => setActive(joint));
    row.label.addEventListener('click', () => setActive(joint));
    row.select.addEventListener('change', () => { bonePicker?.setAssignments(current()); row.label.classList.toggle('missing', !row.select.value); });
  }
  setActive(missing.find(joint => !rows[joint].select.value) ?? nextUnset('rFoot') ?? 'hips');

  ui.boneApply.onclick = async () => {
    const bones = {};
    for (const select of ui.boneRows.querySelectorAll('select')) if (select.value) bones[select.dataset.joint] = select.value;
    const unset = Object.keys(JOINT_LABELS).filter(joint => !bones[joint]);
    if (unset.length) return report(`Still to pick: ${unset.map(joint => JOINT_LABELS[joint].split(' (')[0]).join(', ')}.`);
    closeBoneForm();
    const replacing = !!library.get(`local-${record.id}`);
    if (replacing) {
      // Rebuild the package; companions using it are re-added afterwards.
      const id = `local-${record.id}`;
      const placed = companions.items.filter(item => item.packageId === id).map(item => item.serialize());
      placed.forEach(() => companions.remove(companions.items.find(item => item.packageId === id)));
      library.removePackage(id);
      const ok = await installMyModel({ ...record, bones }, { replacing: true, place: !placed.length });
      if (ok && placed.length) {
        for (const { position, yaw, pose, style, held } of placed) companions.add(id, { position, yaw, pose, style, held });
        companions.changed('add');
      }
      if (!companions.items.length) spawnDefault();
    } else {
      await installMyModel({ ...record, bones });
    }
  };
  ui.boneCancel.onclick = () => { closeBoneForm(); report('Bone mapping cancelled.'); };
  ui.boneForm.scrollIntoView({ block: 'nearest' });
}

/** "Bones…" on a saved model: re-open the form with its current mapping. */
function remapMyModel(record) {
  const pkg = library.get(`local-${record.id}`);
  if (!pkg) return installMyModel(record); // failed to load: shows the form with guesses
  showBoneForm(record, pkg.allBoneNames, { ...pkg.boneNames, ...record.bones }, [], { model: pkg.template });
  report(`Check each joint for "${record.name}", then press Use these bones.`);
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
