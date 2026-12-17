import * as THREE from 'three';
import { createRuntime } from './core/Runtime.js';
import { DesktopPreview } from './core/DesktopPreview.js';
import { CompanionLibrary } from './companions/CompanionLibrary.js';
import { CompanionManager } from './companions/CompanionManager.js';
import { CustomPoses } from './companions/CustomPoses.js';
import { PoseSounds } from './companions/PoseSounds.js';
import { XRInput } from './input/XRInput.js';
import { Interaction } from './interaction/Interaction.js';
import { WristHud } from './ui/WristHud.js';
import { FloatingMenu } from './ui/FloatingMenu.js';
import { AccessoryLibrary } from './accessories/AccessoryLibrary.js';
import { StorageManager } from './persistence/StorageManager.js';
import { LocalModelStore } from './persistence/LocalModelStore.js';
import { sniffModel, listArchiveModels } from './companions/types/modelFiles.js';
import { BonePicker } from './ui/BonePicker.js';
import { CompanionTags } from './ui/CompanionTags.js';
import { Thumbnails } from './ui/Thumbnails.js';
import { ItemLibrary, GRIPS } from './items/ItemLibrary.js';
import { ItemRig } from './items/ItemRig.js';
import { RoomItems } from './items/RoomItems.js';
import { JointLimits } from './companions/jointLimits.js';
import { WireframeHumanoid } from './companions/types/WireframeHumanoid.js';
import { RigView } from './ui/RigView.js';
import { PartsView } from './ui/PartsView.js';
import { Offline } from './core/Offline.js';
import './style.css';

const $ = selector => document.querySelector(selector);
const ui = {
  status: $('#status'), enter: $('#enter-ar'), poses: $('#pose-list'), panel: $('#panel'),
  credits: $('#credits'), customise: $('#customise'), openRig: $('#open-rig'), editRig: $('#edit-rig'),
  pool: $('#pool'), roomChips: $('#room-chips'), selectedName: $('#selected-name'), showHidden: $('#show-hidden'),
  myModelsSection: $('#my-models-section'), boneStage: $('#bone-stage'),
  edit: $('#edit-dialog'), editTitle: $('#edit-title'), editName: $('#edit-name'), editInfo: $('#edit-info'), editBones: $('#edit-bones'), editParts: $('#edit-parts'),
  editFile: $('#edit-file'), editFileInput: $('#edit-file-input'), editRemove: $('#edit-remove'),
  editAuto: $('#edit-autoload'), editUnload: $('#edit-unload'),
  modelFile: $('#model-file'), modelName: $('#model-name'), maskFile: $('#mask-file'), addModel: $('#add-model'),
  mmdChoose: $('#mmd-choose'), mmdModel: $('#mmd-model'), mmdAdd: $('#mmd-add'), mmdDone: $('#mmd-done'),
  bonePreview: $('#bone-preview'), boneCaption: $('#bone-caption'),
  boneForm: $('#bone-form'), boneTitle: $('#bone-title'), boneRows: $('#bone-rows'), boneApply: $('#bone-apply'), boneCancel: $('#bone-cancel'), remove: $('#remove'), reset: $('#reset'),
  savePose: $('#save-pose'), deletePose: $('#delete-pose'), myPoses: $('#my-poses'), soundFile: $('#sound-file'),
  addSounds: $('#add-sounds'), recordSound: $('#record-sound'), libraryFile: $('#library-file'), soundLibrary: $('#sound-library'),
  itemFile: $('#item-file'), itemName: $('#item-name'), addItem: $('#add-item'), myItems: $('#my-items')
};

// Version + build time: tells a fresh build from a cached one.
$('#version').textContent = `v${__APP_VERSION__} · ${__APP_BUILD__}`;
$('#version').title = `Built ${__APP_BUILD__}`;
console.info(`[mr-house] v${__APP_VERSION__} built ${__APP_BUILD__}`);
// Offline copy + "Update ready" bar (src/core/Offline.js, dist/sw.js).
const OFFLINE_TEXT = { off: '', installing: 'saving for offline…', ready: 'works offline', update: 'works offline' };
const offline = new Offline({
  onState: state => { $('#offline-state').textContent = OFFLINE_TEXT[state] ? ` · ${OFFLINE_TEXT[state]}` : ''; },
  onUpdate: update => {
    $('#update-text').textContent = `Update ready${update.version ? `: v${update.version}` : ''}. It's downloaded; reload to use it (your characters, poses and settings stay).`;
    $('#update-bar').hidden = false;
  }
});
$('#update-apply').addEventListener('click', () => {
  if (runtime.presenting) return; // never swap builds in the middle of MR
  $('#update-apply').disabled = true;
  offline.update?.apply();
});
offline.start();
const runtime = createRuntime($('#app'));
const storage = new StorageManager();
// public/ is copied to the site root by Vite, so this works on GitHub Pages too.
const library = new CompanionLibrary(`${import.meta.env.BASE_URL}companions/`);
const customPoses = new CustomPoses(storage, library); // saved poses, shared by every companion
const items = new ItemLibrary(storage); // things companions hold or wear (storage: picked colours)
ItemRig.library = items;
const accessories = new AccessoryLibrary(`${import.meta.env.BASE_URL}accessories/`);
const companions = new CompanionManager(runtime.scene, library, storage, accessories);
const input = new XRInput(runtime);
const hud = new WristHud(runtime, input);

function report(message) {
  ui.status.textContent = message;
  hud.set({ message });
}
const interaction = new Interaction({ runtime, input, companions, library, hud, report, poses: customPoses });
const menu = new FloatingMenu({ scene: runtime.scene, companions, accessories, actions: interaction, library });
const roomItems = new RoomItems(runtime.scene, items, storage); // items put down in the room
interaction.roomItems = roomItems;
interaction.menu = menu;
const tags = new CompanionTags(runtime.scene, companions);
const sounds = new PoseSounds({ camera: runtime.camera, companions, poses: customPoses });
interaction.sounds = sounds;
const settings = storage.get('settings') ?? {};
interaction.showJoints = settings.joints !== false;
// Joint limits: one store for every character (Rig view edits it), on unless turned off.
const jointLimits = new JointLimits(storage);
WireframeHumanoid.limitSource = jointLimits;
WireframeHumanoid.limitsOn = settings.limits !== false;
interaction.onLimits = on => saveSetting('limits', on);
const rigView = new RigView({
  root: $('#rig-view'), library, limits: jointLimits, report,
  limitsOn: () => WireframeHumanoid.limitsOn,
  setLimitsOn: on => interaction.setLimits(on),
  garmentsOf: id => companions.items.find(c => c.packageId === id)?.style?.garments
});
const partsView = new PartsView({
  root: $('#parts-view'), library, report,
  onBones: id => { const record = records.get(id); if (record) remapMyModel(record); },
  onSave: async (id, parts) => {
    const record = records.get(id);
    if (!record) return;
    if (parts) record.parts = parts; else delete record.parts;
    report(`Saving the parts of "${record.name}"…`);
    if (await reloadMyModel(record)) report(parts ? `Parts of "${record.name}" saved: the Clothes tab in the headset now lists ${parts.groups.length} group${parts.groups.length === 1 ? '' : 's'}.` : `"${record.name}" is back to the parts the import found.`);
  }
});
/** Open the Parts view (what the import made of each mesh) for one of my models. */
function openParts(id) {
  if (!partsView.show(id)) return report('Load that character first (click its card).');
  report(`Parts of ${partsView.name}: tap one to see it; set Body, Hidden or a clothes / prop group, then Save.`);
}
/** Open the Rig view (joint limits) for a character. */
function openRig(id) {
  if (!id) return report('Pick a character first.');
  if (!rigView.show(id)) return report('Load that character first (click its card).');
  report(`Rig view: ${rigView.name}. Pick a joint, then set how far it may turn.`);
}
input.handGestures = settings.hands !== false;
sounds.muted = settings.sound === false;
sounds.active = () => runtime.presenting; // pose sounds only in MR
const saveSetting = (key, value) => storage.set('settings', { ...storage.get('settings'), [key]: value });
function openMenu(tab) {
  menu.open(tab, runtime.getViewerPosition().clone(), runtime.getViewerForward());
}
// Wrist main menu buttons open the full menu on that tab (in the wrist panel's place).
hud.onClick = id => {
  if (id.startsWith('menu:')) return openMenu(id.slice(5));
  if (id.startsWith('pick:')) return interaction.selectStep(+id.slice(5));
  if (id === 'joints') {
    const mode = interaction.cycleJoints(); // on → fine → all → off
    saveSetting('joints', mode !== 'off');
    return;
  }
  if (id === 'hands') {
    const hands = interaction.toggleHandGestures();
    saveSetting('hands', hands);
    return hud.set({ hands });
  }
  if (id === 'sound') {
    sounds.muted = !sounds.muted;
    if (sounds.muted) for (const item of companions.items) sounds.stop(item);
    saveSetting('sound', !sounds.muted);
    report(sounds.muted ? 'Pose sounds off.' : 'Pose sounds on.');
    return hud.set({ sound: !sounds.muted });
  }
  if (id === 'hide') return interaction.toggleHidden();
  if (id === 'showall') return interaction.showAll();
  if (id === 'exit') { menu.close(); return interaction.exit(); }
};
{
  // Left stick click hides the wrist panel, and the menu with it.
  const toggle = hud.toggle.bind(hud);
  hud.toggle = () => { toggle(); if (!hud.enabled) menu.close(); };
}
menu.renameCharacter = (companion, name) => {
  const pkg = library.get(companion.packageId);
  if (pkg) renameCharacter(pkg, name);
};
customPoses.onRemove = key => sounds.detach(key);
customPoses.onChange = () => { refreshUi(); renderSoundLibrary(); if (menu.visible) menu.redraw(); };
input.uiPanels = () => [hud, menu];
const preview = new DesktopPreview(runtime, interaction, companions, () => [menu]);
// Handy for debugging in the browser console and for automated tests.
window.mrHouse = { offline, partsView, openParts: id => openParts(id), get myRecords() { return records; }, jointLimits, get rigView() { return rigView; }, items, sounds, get tags() { return tags; }, get thumbnails() { return thumbnails; }, renderRoster: () => renderRoster(), runtime, library, customPoses, accessories, companions, input, interaction, preview, hud, menu, roomItems, get bonePicker() { return bonePicker; } };

function refreshUi() {
  const selected = companions.selected;
  renderRoster();
  ui.selectedName.textContent = selected ? `${companions.items.indexOf(selected) + 1}. ${selected.name}` : 'Nobody selected';
  ui.poses.replaceChildren(...(selected?.poseOrder ?? []).map(key => new Option(selected.poses[key].label ?? key, key, false, key === selected.poseKey)));
  const credits = selected?.manifest.credits;
  ui.credits.replaceChildren();
  if (credits) {
    const link = Object.assign(document.createElement('a'), { href: credits.source ?? '#', target: '_blank', rel: 'noopener', textContent: `“${credits.title ?? selected.name}”` });
    ui.credits.append('Model: ', link, ` by ${credits.author ?? 'unknown'}${credits.license ? ` · ${credits.license}` : ''}`);
  }
  ui.poses.disabled = ui.remove.disabled = ui.savePose.disabled = ui.customise.disabled = ui.openRig.disabled = !selected;
  ui.deletePose.hidden = !selected?.pose?.custom;
  hud.set({
    title: selected ? selected.name : 'MR House',
    subtitle: selected ? `Pose: ${selected.poseLabel}  ·  ${companions.items.length} in room` : 'No companion selected',
    picker: selected ? `${companions.items.indexOf(selected) + 1}/${companions.items.length}  ${selected.name}` : '',
    count: companions.items.length,
    joints: interaction.jointsMode,
    hands: input.handGestures,
    sound: !sounds.muted,
    hidden: !!selected?.hidden,
    anyHidden: companions.items.some(item => item.hidden)
  });
  renderMyPoses();
}

// ------------------------------------------------- My poses & animations --
// Rename, add a sound to, or delete the poses and animations you saved.
let soundTarget = null;
function renderMyPoses() {
  const rows = customPoses.order.map(key => {
    const pose = customPoses.poses[key];
    const row = Object.assign(document.createElement('div'), { className: 'my-pose' });
    row.dataset.key = key;
    const mark = document.createElement('span');
    mark.textContent = pose.frames ? '▶' : '★';
    const name = Object.assign(document.createElement('input'), { type: 'text', value: pose.label ?? key, maxLength: 40, title: 'Name (Enter to save)' });
    name.className = 'pose-name';
    name.addEventListener('change', () => interaction.renamePose(key, name.value));
    const sound = Object.assign(document.createElement('button'), { className: 'quiet pose-sound', textContent: pose.sound ? '♪ Change…' : '♪ Sound…', title: 'Play a sound file with this pose' });
    sound.addEventListener('click', () => { soundTarget = key; ui.soundFile.value = ''; ui.soundFile.click(); });
    // Who gets it: everyone, or one character (poses moving a model's own hair / skirt bones start that way).
    const owner = Object.assign(document.createElement('select'), { className: 'pose-owner', title: 'Which characters get this pose' });
    const people = [...library.packages.map(pkg => [pkg.id, pkg.manifest.name ?? pkg.id]), ...[...library.pending.values()].map(p => [p.id, p.name])];
    if (pose.only && !people.some(([id]) => id === pose.only)) people.push([pose.only, `${pose.only} (not loaded)`]);
    owner.append(new Option('For everyone', ''), ...people.map(([id, label]) => new Option(`Only ${label}`, id, false, id === pose.only)));
    owner.value = pose.only ?? '';
    owner.addEventListener('change', () => interaction.setPoseOwner(key, owner.value || null));
    // Pick one from the sound library (the button above adds a new file).
    const pick = Object.assign(document.createElement('select'), { className: 'pose-sound-pick', title: 'Pick a sound from the library' });
    pick.append(new Option('♪ From library…', ''), ...sounds.library().map(({ name }) => new Option(name, name)));
    pick.addEventListener('change', async () => {
      if (!pick.value) return;
      await sounds.attachByName(key, pick.value);
      report(`"${pose.label}" will play "${pick.value}".`);
    });
    row.append(mark, name, sound, pick, owner);
    const framed = (pose.frames ?? []).filter(frame => frame.sound).length;
    if (framed) row.append(Object.assign(document.createElement('span'), { className: 'sound-name', textContent: `♪ ${framed} keyframe${framed === 1 ? '' : 's'} with a sound (set in the headset: Animate → ♪ Sound…)` }));
    if (pose.sound) {
      const off = Object.assign(document.createElement('button'), { className: 'quiet pose-sound-off', textContent: '✕♪', title: 'Remove the sound' });
      off.addEventListener('click', async () => { await sounds.detach(key); report(`"${pose.label}" has no sound now.`); });
      row.append(off, Object.assign(document.createElement('span'), { className: 'sound-name', textContent: `♪ ${pose.sound}${sounds.has(key) ? '' : ' (file missing: add it again)'}` }));
    }
    const del = Object.assign(document.createElement('button'), { className: 'danger pose-delete', textContent: 'Delete' });
    del.addEventListener('click', () => { if (confirm(`Delete "${pose.label}"?`)) interaction.deletePose(key); });
    row.append(del);
    return row;
  });
  ui.myPoses.replaceChildren(...(rows.length ? rows : [Object.assign(document.createElement('p'), { className: 'hint', textContent: 'None yet. Sounds go on poses you save: in the headset, move joints with grip, then Poses → Save pose (or make an animation in Animate). It shows up here with a ♪ Sound… button.' })]));
  // Open the section once there is something in it, so ♪ Sound… is easy to find.
  const section = document.querySelector('#my-poses-section');
  if (rows.length && !section.dataset.seen) { section.open = true; section.dataset.seen = '1'; }
}
ui.soundFile.addEventListener('change', async () => {
  const file = ui.soundFile.files[0];
  const key = soundTarget;
  if (!file || !customPoses.has(key)) return;
  if (file.size > 20 * 1048576) return report('That sound file is over 20 MB: use a shorter clip.');
  try {
    await sounds.attach(key, file);
    report(`"${customPoses.poses[key].label}" will play "${file.name}".`);
  } catch (error) {
    if (error.message.startsWith('"')) console.warn(error.message); else console.error(error); // a refused file isn't a bug
    report(error.message.startsWith('"') ? error.message : `Couldn't keep that sound: ${error.message}`);
  }
});
// ------------------------------------------------------------ Sound library --
// Add, record, test (▶), rename and delete the sounds poses, animations and keyframes can use.
function renderSoundLibrary() {
  const list = sounds.library();
  const rows = list.map(({ name, file }) => {
    const row = Object.assign(document.createElement('div'), { className: 'sound-row' });
    row.dataset.name = name;
    const test = Object.assign(document.createElement('button'), { className: `quiet sound-test${sounds.testing === name ? ' on' : ''}`, textContent: sounds.testing === name ? '■' : '▶', title: 'Play it (again to stop)' });
    test.addEventListener('click', () => sounds.test(name));
    const input = Object.assign(document.createElement('input'), { type: 'text', value: name, maxLength: 60, title: 'Name (Enter to save)' });
    input.className = 'sound-name-input';
    input.addEventListener('change', async () => {
      const to = await sounds.rename(name, input.value);
      if (to !== name) report(`Renamed to "${to}".`);
      else input.value = name;
    });
    const del = Object.assign(document.createElement('button'), { className: 'danger sound-delete', textContent: 'Delete' });
    del.addEventListener('click', async () => {
      const uses = sounds.uses(name);
      const using = uses.poses + uses.keyframes;
      if (confirm(using ? `Delete "${name}"? ${uses.poses} pose${uses.poses === 1 ? '' : 's'} / animation${uses.poses === 1 ? '' : 's'} and ${uses.keyframes} keyframe${uses.keyframes === 1 ? '' : 's'} use it and will have no sound.` : `Delete "${name}"?`)) {
        await sounds.remove(name);
        report(`Deleted "${name}".`);
      }
    });
    const info = Object.assign(document.createElement('span'), { className: 'sound-info' });
    const uses = sounds.uses(name);
    const used = uses.poses || uses.keyframes ? ` · used by ${uses.poses} pose${uses.poses === 1 ? '' : 's'}, ${uses.keyframes} keyframe${uses.keyframes === 1 ? '' : 's'}` : ' · not used yet';
    info.textContent = `${Math.max(1, Math.round(file.size / 1024))} kB${used}`;
    sounds.duration(name).then(seconds => { if (seconds) info.textContent = `${seconds.toFixed(1)} s · ${info.textContent}`; });
    row.append(test, input, del, info);
    return row;
  });
  ui.soundLibrary.replaceChildren(...(rows.length ? rows : [Object.assign(document.createElement('p'), { className: 'hint', textContent: 'No sounds yet. Add files, or record one.' })]));
}
sounds.onChange = () => { renderSoundLibrary(); renderMyPoses(); };
sounds.onTestEnd = () => interaction._redrawMenu();
ui.addSounds.addEventListener('click', () => { ui.libraryFile.value = ''; ui.libraryFile.click(); });
ui.libraryFile.addEventListener('change', async () => {
  const added = [];
  for (const file of ui.libraryFile.files) {
    if (file.size > 20 * 1048576) { report(`"${file.name}" is over 20 MB: use a shorter clip.`); continue; }
    try {
      added.push(await sounds.add(file));
    } catch (error) {
      if (error.message.startsWith('"')) console.warn(error.message); else console.error(error); // a refused file isn't a bug
      report(error.message.startsWith('"') ? error.message : `Couldn't keep that sound: ${error.message}`);
    }
  }
  if (added.length) report(added.length === 1 ? `"${added[0]}" is in the sound library.` : `${added.length} sounds are in the library.`);
});
ui.recordSound.addEventListener('click', async () => {
  if (sounds.recording) { ui.recordSound.textContent = 'Saving…'; return sounds.stopRecording(); }
  if (!sounds.canRecord) return report('This browser can\'t record sound.');
  sounds.onRecordingDone = file => {
    ui.recordSound.textContent = '● Record';
    report(file ? `Recorded "${file.name}": it is in the library.` : 'Nothing was recorded.');
  };
  try {
    const done = sounds.startRecording(null);
    ui.recordSound.textContent = '■ Stop';
    report('Recording… speak now (up to 15 s). ■ Stop when done.');
    await done;
  } catch (error) {
    ui.recordSound.textContent = '● Record';
    report(`Couldn't record: ${error.message}. Allow the microphone for this site in the browser settings.`);
  }
});
document.addEventListener('pointerdown', () => sounds.resume(), { once: true });

// ------------------------------------------------------------- My items --
// Your own item files (built-in items aren't listed): rename, pick how a hand grips it, delete.
function renderMyItems() {
  const rows = items.uploads.map(item => {
    const row = Object.assign(document.createElement('div'), { className: 'my-item' });
    row.dataset.id = item.id;
    const name = Object.assign(document.createElement('input'), { type: 'text', value: item.name, maxLength: 40, title: 'Name (Enter to save)', className: 'item-name' });
    name.addEventListener('change', async () => {
      if (!name.value.trim()) return (name.value = item.name);
      await items.update(item.id, { name: name.value.trim() });
      if (menu.visible) menu.redraw();
    });
    const grip = Object.assign(document.createElement('select'), { className: 'item-grip', title: 'How a hand holds it' });
    grip.append(...Object.entries(GRIPS).map(([id, g]) => new Option(`Hand: ${g.label}`, id, false, id === item.grip)));
    grip.addEventListener('change', () => items.update(item.id, { grip: grip.value }));
    const del = Object.assign(document.createElement('button'), { className: 'danger item-delete', textContent: 'Delete' });
    del.addEventListener('click', async () => {
      if (!confirm(`Delete "${item.name}"?`)) return;
      for (const companion of companions.items) {
        for (const [spot, entry] of Object.entries(companion.currentItems())) if (entry.id === item.id) companion.setItem(spot, null);
      }
      await items.remove(item.id);
      companions.changed('pose');
      renderMyItems();
      report(`"${item.name}" deleted.`);
    });
    row.append(name, grip, del);
    return row;
  });
  ui.myItems.replaceChildren(...rows);
}
ui.addItem.addEventListener('click', async () => {
  const file = ui.itemFile.files[0];
  if (!file) return report('Pick an item file first.');
  ui.addItem.disabled = true;
  report(`Reading ${file.name}…`);
  try {
    const item = await items.add(file, ui.itemName.value);
    LocalModelStore.persist();
    ui.itemFile.value = '';
    ui.itemName.value = '';
    renderMyItems();
    if (menu.visible) menu.redraw();
    report(`Added "${item.name}" to your items. In the headset: Items tab.`);
  } catch (error) {
    console.error(error);
    report(`Couldn't add that item: ${error.message}`);
  } finally {
    ui.addItem.disabled = false;
  }
});
companions.onChange(refreshUi);

ui.poses.addEventListener('change', () => interaction.setPose(ui.poses.value));
ui.savePose.addEventListener('click', () => interaction.savePose());
ui.deletePose.addEventListener('click', () => interaction.deletePose());
ui.remove.addEventListener('click', () => interaction.removeCompanion());
ui.customise.addEventListener('click', () => openMenu('accessories'));
ui.openRig.addEventListener('click', () => openRig(companions.selected?.packageId));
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

// ------------------------------------------------------- character bar --
// The pool of characters along the top (lit = in the room), the companions
// in the room under it, and an edit dialog per character (rename, bones,
// replace file, remove from the pool).
const thumbnails = new Thumbnails(library);
const records = new Map(); // package id -> My models record
const loadTimes = storage.get('loadTimes') ?? {}; // package id -> ms the last load took
library.onLoadTime = (id, ms) => { loadTimes[id] = ms; storage.set('loadTimes', loadTimes); };
library.onLoaded = () => { refreshUi(); if (menu.visible) menu.redraw(); };
interaction.loadCharacter = loadCharacter;
menu.loadNote = id => loadTimeNote(id); // Room tab / addCompanion on a model that isn't loaded yet
let hiddenPackages = [];   // built-in characters removed from the pool (restorable)

function applyPoolSettings() {
  const names = storage.get('names') ?? {};
  for (const pkg of library.packages) {
    pkg.originalName ??= pkg.manifest.name; // a blank rename goes back to this
    if (names[pkg.id] && !pkg.manifest.local) pkg.manifest.name = names[pkg.id];
  }
  const hidden = new Set(storage.get('hidden') ?? []);
  hiddenPackages = library.packages.filter(pkg => hidden.has(pkg.id));
  if (hiddenPackages.length >= library.packages.length) hiddenPackages = []; // never hide everyone
  library.packages = library.packages.filter(pkg => !hiddenPackages.includes(pkg));
}

function renderRoster() {
  const selected = companions.selected;
  const cards = library.packages.map(pkg => {
    const placed = companions.items.filter(item => item.packageId === pkg.id);
    const card = document.createElement('div');
    card.className = `card${placed.length ? ' in-room' : ''}${selected?.packageId === pkg.id ? ' selected' : ''}`;
    card.dataset.id = pkg.id;
    card.title = placed.length ? `${pkg.manifest.name ?? pkg.id}: in the room. Click to select${placed.length > 1 ? ' (again: the next one)' : ''}.` : `${pkg.manifest.name ?? pkg.id}: click to add to the room.`;
    const img = Object.assign(document.createElement('img'), { alt: '' });
    const thumb = thumbnails.get(pkg.id);
    if (thumb) img.src = thumb;
    const name = Object.assign(document.createElement('span'), { className: 'name', textContent: pkg.manifest.name ?? pkg.id });
    const toggle = Object.assign(document.createElement('button'), { className: 'toggle', textContent: '●', title: placed.length ? 'Take out of the room' : 'Put in the room' });
    const more = Object.assign(document.createElement('button'), { className: 'more', textContent: '⋯', title: 'Rename, bones, remove' });
    card.append(img, name, toggle, more);
    const took = pkg.manifest.local && loadTimeNote(pkg.id);
    if (took) card.append(Object.assign(document.createElement('span'), { className: 'load-time', textContent: took, title: `Took ${took} to load` }));
    if (placed.length > 1) card.append(Object.assign(document.createElement('span'), { className: 'count', textContent: `×${placed.length}` }));
    card.addEventListener('click', event => {
      if (event.target === more) return openEditDialog(pkg.id);
      if (event.target === toggle) {
        if (placed.length) {
          for (const item of placed) companions.remove(item);
          return report(`${pkg.manifest.name} left the room.`);
        }
        return interaction.addCompanion(pkg.id);
      }
      if (!placed.length) return interaction.addCompanion(pkg.id);
      const next = placed[(placed.indexOf(selected) + 1) % placed.length];
      companions.select(next);
      report(`Selected ${companions.items.indexOf(next) + 1}. ${next.name}.`);
    });
    return card;
  });
  // My models not loaded this session: name only, click to load (and add to the room).
  const waiting = [...library.pending.values()].map(entry => {
    const card = document.createElement('div');
    const busy = !!entry.loading;
    card.className = `card unloaded${busy ? ' loading' : ''}`;
    card.dataset.id = entry.id;
    const took = loadTimeNote(entry.id);
    card.title = `${entry.name}: not loaded. Click to load it${took ? ` (took ${took} last time)` : ''} and add it to the room.`;
    const name = Object.assign(document.createElement('span'), { className: 'name', textContent: entry.name });
    const note = Object.assign(document.createElement('span'), { className: 'load-note', textContent: busy ? 'loading…' : `load${took ? ` · ${took}` : ''}` });
    const more = Object.assign(document.createElement('button'), { className: 'more', textContent: '⋯', title: 'Load at start, delete' });
    card.append(note, name, more);
    card.addEventListener('click', event => {
      if (event.target === more) return openEditDialog(entry.id);
      if (!busy) loadCharacter(entry.id, { add: true });
    });
    return card;
  });
  const add = Object.assign(document.createElement('div'), { className: 'card add', textContent: '+', title: 'Add a new character (side panel)' });
  add.addEventListener('click', () => { ui.myModelsSection.open = true; ui.modelFile.focus(); ui.modelFile.scrollIntoView({ block: 'nearest' }); });
  ui.pool.replaceChildren(...cards, ...waiting, add);

  ui.roomChips.replaceChildren(...(companions.items.length ? companions.items.map((item, i) => {
    const chip = Object.assign(document.createElement('span'), { className: `chip${item === selected ? ' selected' : ''}`, textContent: `${i + 1}. ${item.name}` });
    chip.title = 'Select';
    if (item.hidden) chip.classList.add('hidden-companion');
    const eye = Object.assign(document.createElement('button'), { className: 'eye', textContent: item.hidden ? 'show' : 'hide', title: item.hidden ? 'Show again' : 'Hide (stays in the room)' });
    const x = Object.assign(document.createElement('button'), { className: 'x', textContent: '✕', title: 'Remove from the room' });
    chip.append(eye, x);
    chip.addEventListener('click', event => {
      if (event.target === x) { companions.remove(item); return report(`Removed ${item.name} from the room.`); }
      if (event.target === eye) return interaction.toggleHidden(item);
      companions.select(item);
    });
    return chip;
  }) : [Object.assign(document.createElement('span'), { className: 'hint', textContent: 'Nobody yet: click a character above.' })]));

  ui.showHidden.hidden = !hiddenPackages.length;
  ui.showHidden.textContent = `Show removed characters (${hiddenPackages.length})`;
}

ui.showHidden.addEventListener('click', () => {
  library.packages.push(...hiddenPackages);
  hiddenPackages = [];
  storage.remove('hidden');
  refreshUi();
});

const fileBase = name => (name ?? '').replace(/\.(glb|vrm|fbx|zip|7z|rar|pmx|pmd|xps)$/i, '');

/** The name a character gets when its Name is left blank: the one in the model file, else the file name. */
function defaultName(pkg) {
  const record = records.get(pkg.id);
  if (record) return pkg.modelName || fileBase(record.model?.name) || 'My model';
  return pkg.originalName ?? pkg.id;
}

function openEditDialog(id) {
  const pending = library.pending.get(id);
  if (pending) return openPendingDialog(pending);
  const pkg = library.get(id);
  if (!pkg) return;
  const record = records.get(id);
  ui.editName.disabled = false;
  ui.editAuto.parentElement.hidden = ui.editUnload.hidden = !record;
  ui.editAuto.checked = autoloadIds().has(id);
  ui.editAuto.onchange = () => setAutoload(id, ui.editAuto.checked);
  ui.editUnload.onclick = () => {
    ui.edit.close();
    for (const item of companions.items.filter(c => c.packageId === id)) companions.remove(item);
    library.unload(id, record);
    if (!companions.items.length) spawnDefault();
    report(`Unloaded "${record.name}": it's still in your characters (greyed); click it to load it again.`);
    refreshUi();
  };
  ui.editTitle.textContent = `Edit "${pkg.manifest.name ?? id}"`;
  ui.editName.value = pkg.manifest.name ?? id;
  ui.editName.placeholder = `${defaultName(pkg)} (leave blank for the model's own name)`;
  ui.editInfo.textContent = record
    ? `Your model (${pkg.format ?? 'model'}), on this device only.${record.bones ? ' Bones mapped by hand.' : ''}`
    : `Built-in character. Removing only hides it; "Show removed characters" brings it back.`;
  ui.editBones.hidden = ui.editFile.hidden = !record;
  ui.editRemove.textContent = record ? 'Delete from this device' : 'Remove from pool';
  ui.editBones.onclick = () => { ui.edit.close(); remapMyModel(record); };
  ui.editRig.onclick = () => { ui.edit.close(); openRig(id); };
  ui.editParts.hidden = !record;
  ui.editParts.onclick = () => { ui.edit.close(); openParts(id); };
  ui.editFile.onclick = () => ui.editFileInput.click();
  ui.editFileInput.value = '';
  ui.editFileInput.onchange = async () => {
    const file = ui.editFileInput.files[0];
    if (!file) return;
    ui.edit.close();
    await replaceMyModelFile(record, file);
  };
  ui.editRemove.onclick = async () => {
    if (record) {
      if (!confirm(`Delete "${record.name}" from this device? Saved poses stay.`)) return;
      ui.edit.close();
      return removeMyModel(record);
    }
    if (library.packages.length < 2) return report('Keep at least one character in the pool.');
    ui.edit.close();
    for (const item of companions.items.filter(c => c.packageId === id)) companions.remove(item);
    library.packages = library.packages.filter(p => p !== pkg);
    hiddenPackages.push(pkg);
    storage.set('hidden', hiddenPackages.map(p => p.id));
    if (!companions.items.length) spawnDefault();
    report(`Removed "${pkg.manifest.name}" from the pool.`);
    refreshUi();
  };
  ui.edit.onclose = async () => {
    if (ui.edit.returnValue !== 'save') return;
    const name = ui.editName.value.trim() || defaultName(pkg);
    if (name === pkg.manifest.name) return;
    await renameCharacter(pkg, name, { reset: name === defaultName(pkg) });
  };
  ui.edit.returnValue = '';
  ui.edit.showModal();
}

const autoloadIds = () => new Set(storage.get('autoload') ?? []);
function setAutoload(id, on) {
  const ids = autoloadIds();
  if (on) ids.add(id); else ids.delete(id);
  storage.set('autoload', [...ids]);
}

/** ⋯ on a character that isn't loaded: load at start, load now, delete. */
function openPendingDialog(entry) {
  const { id, record } = entry;
  const took = loadTimeNote(id);
  ui.editTitle.textContent = `"${entry.name}" (not loaded)`;
  ui.editName.value = entry.name;
  ui.editName.disabled = true;
  ui.editInfo.textContent = `Your model, on this device only. Not loaded this session${took ? `; it took ${took} to load last time` : ''}. Click its card to load it, or tick the box to load it every time the app opens.`;
  ui.editBones.hidden = ui.editFile.hidden = true;
  ui.editAuto.parentElement.hidden = false;
  ui.editUnload.hidden = true;
  ui.editAuto.checked = autoloadIds().has(id);
  ui.editAuto.onchange = () => setAutoload(id, ui.editAuto.checked);
  ui.editRemove.textContent = 'Delete from this device';
  ui.editRemove.onclick = async () => {
    if (!confirm(`Delete "${entry.name}" from this device? Saved poses stay.`)) return;
    ui.edit.close();
    library.pending.delete(id);
    await LocalModelStore.remove(record.id);
    report(`Removed "${entry.name}" from this device.`);
    renderMyModels();
  };
  ui.edit.onclose = null;
  ui.edit.returnValue = '';
  ui.edit.showModal();
}

async function renameCharacter(pkg, name, { reset = false } = {}) {
  pkg.manifest.name = name;
  for (const item of companions.items) if (item.packageId === pkg.id) item.name = name;
  const record = records.get(pkg.id);
  if (record) {
    record.name = name;
    await LocalModelStore.put(record);
  } else {
    const names = { ...storage.get('names'), [pkg.id]: name };
    if (reset) delete names[pkg.id];
    storage.set('names', names);
  }
  thumbnails.forget(pkg.id);
  companions.changed('rename');
  report(`Renamed to "${name}".`);
}

/** Rebuild a saved model's package from its record (saved first) and put its companions back as they were. */
async function reloadMyModel(record) {
  const id = `local-${record.id}`;
  const placed = companions.items.filter(item => item.packageId === id).map(item => item.serialize());
  const selected = companions.selected?.packageId === id;
  for (const item of companions.items.filter(item => item.packageId === id)) companions.remove(item);
  library.removePackage(id);
  thumbnails.forget(id);
  const ok = await installMyModel(record, { replacing: true, place: !placed.length, quiet: true });
  if (ok && placed.length) {
    for (const { packageId, ...state } of placed) companions.add(id, state);
    if (selected) companions.select(companions.items.find(item => item.packageId === id));
    companions.changed('add');
  }
  if (!companions.items.length) spawnDefault();
  return ok;
}

/** Swap a saved model's file (a fixed export, another outfit) and keep its name and place in the room. */
async function replaceMyModelFile(record, file) {
  const kind = sniffModel(new Uint8Array(await file.slice(0, 32).arrayBuffer()));
  if (!kind) return report(`"${file.name}" isn't a model file the app can read.`);
  const id = `local-${record.id}`;
  const placed = companions.items.filter(item => item.packageId === id).map(item => item.serialize());
  for (const item of companions.items.filter(item => item.packageId === id)) companions.remove(item);
  library.removePackage(id);
  thumbnails.forget(id);
  const { bones, entry, parts, ...rest } = record; // a new file: bones and part tags are found again
  const ok = await installMyModel({ ...rest, model: file }, { replacing: true, place: !placed.length });
  if (ok && placed.length) {
    for (const { position, yaw, pose, style, hidden, held, offset, fine, anchors, extra, move } of placed) companions.add(id, { position, yaw, pose, style, hidden, held, offset, fine, anchors, extra, move });
    companions.changed('add');
  }
  if (!companions.items.length) spawnDefault();
}

// ------------------------------------------------------------- My models --
// Rigged .glb / .vrm / .fbx / MMD (.pmx) files, or zips of them, added from this device. Kept in IndexedDB, never uploaded.
// Only the ones in the saved room, or set to "Load when the app opens", load at start;
// the rest are listed by name (greyed cards) and load when picked.
async function loadLocalModels() {
  if (!LocalModelStore.available) return;
  const inRoom = new Set((storage.get('layout')?.companions ?? []).map(entry => entry.packageId));
  const auto = new Set(storage.get('autoload') ?? []);
  for (const record of await LocalModelStore.all()) {
    const id = `local-${record.id}`;
    if (!inRoom.has(id) && !auto.has(id)) { library.addPending(record); continue; }
    report(`Loading "${record.name}"…${loadTimeNote(id, ' (last time ', ')')}`);
    try { await library.addLocal(record); }
    catch (error) { console.warn(`My model "${record.name}" could not be loaded:`, error); }
  }
  renderMyModels();
}

/** How long a My model took to load last time, e.g. "4.2 s" (empty if never loaded). */
function loadTimeNote(id, before = '', after = '') {
  const ms = library.get(id)?.loadMs ?? loadTimes[id];
  return ms ? `${before}${ms < 1000 ? '<1' : (ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s${after}` : '';
}

/** Load a listed-but-not-loaded My model (and optionally put it in the room). */
async function loadCharacter(id, { add = false } = {}) {
  const entry = library.pending.get(id);
  if (!entry) return library.get(id);
  report(`Loading "${entry.name}"…${loadTimeNote(id, ' Took ', ' last time.')}`);
  renderRoster();
  try {
    const pkg = await library.loadPending(id);
    report(`Loaded "${pkg.manifest.name}" in ${loadTimeNote(id)}.`);
    if (add) interaction.addCompanion(id);
    return pkg;
  } catch (error) {
    console.error(error);
    report(error.code === 'bones'
      ? `"${entry.name}" needs its bones picking: ⋯ on its card → Bones…`
      : `Couldn't load "${entry.name}": ${error.message}`);
    renderRoster();
    return null;
  }
}

/** Refresh the saved-model records (for the edit dialog) and the character bar. */
async function renderMyModels() {
  records.clear();
  const all = LocalModelStore.available ? await LocalModelStore.all() : [];
  for (const record of all) records.set(`local-${record.id}`, record);
  const failed = all.filter(record => !library.get(`local-${record.id}`) && !library.pending.has(`local-${record.id}`));
  if (failed.length) report(`Couldn't load ${failed.map(r => `"${r.name}"`).join(', ')}. Add the file again, or open the browser console for details.`);
  refreshUi();
}

async function addMyModel() {
  const file = ui.modelFile.files[0];
  if (!file) return report('Choose a model file first (.glb, .vrm, .fbx, .pmx, .xps, or a .zip / .7z / .rar with one).');
  if (!sniffModel(new Uint8Array(await file.slice(0, 32).arrayBuffer()))) {
    return report(`"${file.name}" isn't a model file the app can read: use .glb, .vrm, .fbx (7.x), MMD .pmx or XNALara .xps, ideally as the .zip / .7z / .rar it came in so its textures come too.`);
  }
  // Name left blank: the name inside the model file once it has loaded (VRM / MMD), else the file name.
  const typed = ui.modelName.value.trim();
  const record = { id: Date.now().toString(36), name: typed || fileBase(file.name), model: file, mask: ui.maskFile.files[0] ?? null, added: new Date().toISOString() };
  if (!typed) record.autoName = true;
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
async function installMyModel(record, { replacing = false, place = true, quiet = false } = {}) {
  const id = `local-${record.id}`;
  report(`Loading "${record.name}"…`);
  try {
    const pkg = await library.addLocal(record);
    if (record.autoName) {
      delete record.autoName;
      if (pkg.modelName) record.name = pkg.manifest.name = pkg.modelName;
    }
    await LocalModelStore.put(record);
    LocalModelStore.persist();
    if (place && !companions.items.some(item => item.packageId === id)) {
      const companion = companions.add(pkg.id, { position: [0.6, 0, -1.4] });
      companion.faceTowards(runtime.getViewerPosition());
      companions.changed('add');
    }
    if (!quiet) report(replacing ? `Updated the bones of "${record.name}".`
      : `Added "${record.name}" to your characters (top bar). ⋯ on its card renames it or remaps its bones.`);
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
  ui.boneStage.hidden = true;
  ui.panel.classList.remove('wide');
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
  ui.myModelsSection.open = true;
  ui.panel.classList.add('wide');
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
  ui.boneStage.hidden = !model;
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
        for (const { position, yaw, pose, style, held, offset, hidden, fine, anchors, extra, move } of placed) companions.add(id, { position, yaw, pose, style, held, offset, hidden, fine, anchors, extra, move });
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
    sounds.resume();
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
  for (const item of companions.items) sounds.stop(item);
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
  sounds.update();
  menu.update(runtime.presenting, input);
  hud.covered = menu.visible && menu.onWrist;
  hud.update(runtime.presenting);
  tags.update(delta);
});

(async function start() {
  try {
    await Promise.all([library.load(), accessories.load(), sounds.load(), items.load()]);
    renderMyItems();
    applyPoolSettings();
    await loadLocalModels();
    if (!companions.restore(storage.get('layout'))) spawnDefault();
    roomItems.restore(storage.get('roomItems'));
    refreshUi();
    report(navigator.xr
      ? 'Ready. On Quest, press Enter mixed reality. Here you can preview: click the floor or sofa to place.'
      : 'Desktop preview (no WebXR here). Open this page in Meta Quest Browser for mixed reality.');
  } catch (error) {
    console.error(error);
    report(`Could not load companions: ${error.message}`);
  }
})();
