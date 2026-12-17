import * as THREE from 'three';
import { CanvasPanel } from './CanvasPanel.js';
import { HAND_SHAPES } from '../companions/types/fineBones.js';
import { ItemRig, MENU_SPOTS, SPOTS, spotLabel } from '../items/ItemRig.js';
import { ITEM_SWATCHES } from '../items/ItemLibrary.js';

const TABS = [['room', 'Room'], ['poses', 'Poses'], ['animate', 'Animate'], ['hands', 'Hands'], ['bones', 'Bones'], ['items', 'Items'], ['accessories', 'Extras'], ['outfit', 'Outfit'], ['clothes', 'Clothes']];
const POSES_PER_PAGE = 16;
const ITEMS_PER_PAGE = 14; // plus "Empty"
const WRIST_SCALE = 0.6; // on the wrist: about 34 cm wide
const KEY_ROWS = ['1234567890', 'QWERTYUIOP', 'ASDFGHJKL\'', 'ZXCVBNM-.!'];
const W = 1024;
const H = 768;
const BONE_GROUPS_SHOWN = 20; // Bones tab: 4 columns × 5 rows
const BONES_REFRESH = 0.3;    // seconds between re-sorts of the Bones tab
const TAB_W = (W - 80) / TABS.length;

/**
 * The full menu for the selected companion: room, poses, animations,
 * accessories, outfit colours, clothes. Opened from the wrist menu, it takes
 * that panel's place above the left controller (✕ goes back). With hand
 * tracking, and in the desktop preview, it floats where it opened instead.
 * Names are typed on its own keyboard (no system keyboard in MR).
 *
 * Everything listed comes from data: poses from the pose library, items from
 * public/accessories, zones and swatches from the companion's manifest.
 */
export class FloatingMenu extends CanvasPanel {
  constructor({ scene, companions, accessories, actions, library }) {
    super({ width: W, height: H, worldWidth: 0.56 });
    this.companions = companions;
    this.accessories = accessories;
    this.actions = actions;
    this.library = library;
    this.tab = 'poses';
    this.animBones = false; // Animate tab showing the Bones filter
    this.animItems = false; // Animate tab showing the items (for the whole animation)
    this.animTrack = false; // Animate tab showing the item track (an item keyframed on its own)
    this.zone = null;
    this.posePage = 0;
    this.soundPage = 0;
    this.frameSound = false; // Animate tab: picking the sound of the picked keyframe
    this.keyboard = null; // { title, text, shift, done(text) } while typing a name
    this.handSide = 'both'; // Hands tab: which hand the shapes go on
    this.itemSpot = 'rHand'; // Items tab: where the next item goes
    this.itemPage = 0;
    this.onWrist = false;
    this.scene = scene;
    this.mesh.visible = false;
    scene.add(this.mesh);
    this.onClick = id => this._handle(id);
    companions.onChange(() => { if (this.visible) this.redraw(); });
  }

  open(tab, viewer, forward) {
    this.tab = tab ?? this.tab;
    this.keyboard = null;
    if (this.onWrist) { this.mesh.visible = true; return this.redraw(); }
    const right = new THREE.Vector3(-forward.z, 0, forward.x);
    this.mesh.position.copy(viewer).addScaledVector(forward, 0.7).addScaledVector(right, 0.12);
    this.mesh.position.y -= 0.12;
    this.mesh.lookAt(viewer);
    this.mesh.visible = true;
    this.redraw();
  }

  close() { this.mesh.visible = false; this.keyboard = null; }

  /**
   * Per frame: ride on the left controller when there is one (in MR), else
   * float where it was opened.
   */
  update(active, input) {
    this._refreshBones();
    const left = active ? input.byHandedness('left') : null;
    const host = left?.isController ? left.grip : this.scene;
    if (this.mesh.parent === host) return;
    host.add(this.mesh);
    this.onWrist = host !== this.scene;
    if (this.onWrist) {
      // Above the controller, a little towards the middle, tilted towards the eyes.
      this.mesh.position.set(0.04, 0.17, 0.02);
      this.mesh.rotation.set(-0.7, 0, 0);
      this.mesh.scale.setScalar(WRIST_SCALE);
    } else {
      this.mesh.scale.setScalar(1);
      this.mesh.visible = false; // controller put down: reopen from the floating wrist panel
    }
  }

  /**
   * Bones tab: redraw when the groups near the controllers change. The order
   * stays put while a ray is on the menu, so buttons don't move under it.
   */
  _refreshBones() {
    if (!this.mesh.visible || !(this.tab === 'bones' || (this.tab === 'animate' && this.animBones)) || this.keyboard) return;
    const now = performance.now() / 1000;
    if (now - (this._bonesAt ?? 0) < BONES_REFRESH) return;
    this._bonesAt = now;
    const sign = this._boneGroups().map(g => `${g.name}:${g.near}:${g.total}:${g.hidden}`).join('|');
    if (sign !== this._bonesSign) { this._bonesSign = sign; this.redraw(); }
  }

  /** The groups to list: most-near first; while the menu is pointed at, in the order last shown. */
  _boneGroups() {
    const list = this.actions.boneGroupList?.() ?? [];
    if (this.hover !== null && this._boneOrder) {
      const at = name => { const i = this._boneOrder.indexOf(name); return i < 0 ? Infinity : i; };
      list.sort((a, b) => at(a.name) - at(b.name));
    } else this._boneOrder = list.map(g => g.name);
    // Hidden groups always stay on the list so they can be shown again.
    if (list.length > BONE_GROUPS_SHOWN) {
      const hidden = list.filter(g => g.hidden);
      const room = Math.max(0, BONE_GROUPS_SHOWN - hidden.length);
      const keep = new Set([...hidden, ...list.filter(g => !g.hidden).slice(0, room)]);
      return list.filter(g => keep.has(g));
    }
    return list;
  }

  /** Type a name on the menu's keyboard; done(text) gets it on OK. */
  type(title, text, done) {
    this.keyboard = { title, text: text ?? '', shift: true, done };
    this.redraw();
  }

  _key(id) {
    const kb = this.keyboard;
    if (id === 'cancel') this.keyboard = null;
    else if (id === 'ok') { this.keyboard = null; if (kb.text.trim()) kb.done(kb.text.trim()); }
    else if (id === 'back') kb.text = kb.text.slice(0, -1);
    else if (id === 'clear') kb.text = '';
    else if (id === 'shift') kb.shift = !kb.shift;
    else if (id === 'space') kb.text += ' ';
    else if (kb.text.length < 32) {
      kb.text += kb.shift ? id : id.toLowerCase();
      if (kb.shift && /[A-Z]/.test(id)) kb.shift = false; // capital first, then lower case
    }
    this.redraw();
  }

  _keyboard() {
    const { ctx } = this;
    const kb = this.keyboard;
    ctx.fillStyle = '#38e8ff';
    ctx.font = '700 40px system-ui, sans-serif';
    ctx.fillText(kb.title, 40, 70, W - 80);
    ctx.fillStyle = '#0b1020';
    ctx.fillRect(40, 100, W - 80, 84);
    ctx.fillStyle = '#f8fafc';
    ctx.font = '600 40px system-ui, sans-serif';
    ctx.fillText(`${kb.text}▏`, 60, 156, W - 120);
    const size = 84, gap = 8;
    KEY_ROWS.forEach((row, r) => {
      const x0 = 40 + (r % 2) * 14;
      [...row].forEach((ch, i) => {
        const label = kb.shift ? ch : ch.toLowerCase();
        this.button(`key:${ch}`, label, x0 + i * (size + gap), 206 + r * (size + gap), size, size);
      });
    });
    const y = 206 + 4 * (size + gap) + 6;
    this.button('key:shift', kb.shift ? 'ABC' : 'abc', 40, y, 150, 80, { small: true, selected: kb.shift });
    this.button('key:space', 'Space', 202, y, 300, 80, { small: true });
    this.button('key:back', '⌫', 514, y, 120, 80);
    this.button('key:clear', 'Clear', 646, y, 140, 80, { small: true });
    this.button('key:cancel', 'Cancel', 40, H - 96, 240, 74, { small: true });
    this.button('key:ok', 'OK', W - 280, H - 96, 240, 74, { selected: true });
  }

  _handle(id) {
    const [kind, a, b] = id.split(':');
    const companion = this.companions.selected;
    if (kind === 'close') return this.close();
    if (kind === 'key') return this.keyboard && this._key(a);
    if (kind === 'tab') {
      this.tab = a; this.animBones = this.animItems = this.animTrack = this.frameSound = false;
      if (a !== 'animate' && this.actions.moveBones) this.actions.setMoveBones(false); // Move bones belongs to the Animate tab
      if (a !== 'animate' && this.actions.trackLinking) this.actions.setTrackLinking(false);
      return this.redraw();
    }
    if (kind === 'soundtest') { this.actions.testSound(decodeURIComponent(a)); return; }
    if (kind === 'soundpage') { this.soundPage += +a; return this.redraw(); }
    if (kind === 'framesound') { this.frameSound = a === 'open'; this.soundPage = 0; return this.redraw(); }
    if (kind === 'movebones') { this.actions.setMoveBones(!this.actions.moveBones); return this.redraw(); }
    if (kind === 'animbones') { this.animBones = a === 'open'; this.animItems = this.animTrack = false; this._bonesAt = 0; return this.redraw(); }
    if (kind === 'animtrack') { this.animTrack = a === 'open'; this.animItems = this.animBones = false; return this.redraw(); }
    if (kind === 'trackitem') { this.actions.setTrackItem(a === 'none' ? null : a); return this.redraw(); }
    if (kind === 'tracklink') { this.actions.setTrackLinking(!this.actions.trackLinking); return this.redraw(); }
    if (kind === 'trackunlink') { this.actions.clearTrackLinks(); return this.redraw(); }
    if (kind === 'trackpage') { this.itemPage += +a; return this.redraw(); }
    if (kind === 'animitems') {
      this.animItems = a === 'open'; this.animBones = this.animTrack = false;
      if (this.animItems && this.itemSpot === 'room') this.itemSpot = 'rHand';
      return this.redraw();
    }
    if (kind === 'select') { this.companions.select(this.companions.items[+a]); return this.redraw(); }
    if (kind === 'addpkg') { this.actions.addCompanion(a); return this.redraw(); }
    if (kind === 'anim') { this.actions.animation(a, b); return this.redraw(); }
    if (kind === 'removecompanion') { this.actions.removeCompanion(); return this.redraw(); }
    if (kind === 'hide') { this.actions.toggleHidden(); return this.redraw(); }
    if (kind === 'showall') { this.actions.showAll(); return this.redraw(); }
    if (!companion) return;
    if (kind === 'renamechar') return this.type(`Name for ${companion.name}`, companion.name, name => this.renameCharacter?.(companion, name));
    if (kind === 'renamepose') {
      const key = companion.poseKey;
      return this.type(`Name for "${companion.poseLabel}"`, companion.poseLabel, name => this.actions.renamePose(key, name));
    }
    if (kind === 'updatepose') this.actions.updatePose();
    if (kind === 'poseowner') this.actions.togglePoseOwner(companion.poseKey);
    if (kind === 'handside') this.handSide = a;
    if (kind === 'spot') this.itemSpot = a;
    if (kind === 'item' && this.itemSpot === 'room') { if (a === 'none') this.actions.clearRoomItems(); else this.actions.addRoomItem(a); }
    else if (kind === 'item') this.actions.setItem(this.itemSpot, a === 'none' ? null : a);
    if (kind === 'itempage') this.itemPage += +a;
    if (kind === 'itemscale') this.actions.stepItemScale(a, b === 'own' ? 0 : +b);
    if (kind === 'itemcolor') this.actions.setItemColor(a, b === 'own' ? null : ITEM_SWATCHES[+b]);
    if (kind === 'itemsclear') this.actions.clearItems();
    if (kind === 'shape') this.actions.handShape(this.handSide, a);
    if (kind === 'mouth') this.actions.setFine('mouth', [+a], +a ? `mouth ${+a < 1 ? 'a little ' : ''}open` : 'mouth closed');
    if (kind === 'eyesahead') this.actions.setFine('eyes', [0, 0], 'eyes ahead');
    if (kind === 'finemode') this.actions.setFineMode(!this.actions.fine);
    if (kind === 'editanim') { this.actions.animation('edit', companion.poseKey); this.tab = 'animate'; }
    if (kind === 'pose') { this.actions.setPose(a); this.soundPick = false; }
    if (kind === 'soundpick') { this.soundPick = a === 'open'; this.soundPage = 0; }
    if (kind === 'sound' && this.frameSound) { this.actions.animation('sound', a === '-' ? null : decodeURIComponent(a)); this.frameSound = false; }
    else if (kind === 'sound') { this.actions.setPoseSound(a === '-' ? null : decodeURIComponent(a)); this.soundPick = false; }
    if (kind === 'record') this.actions.recordPoseSound(this.frameSound ? 'frame' : 'pose');
    if (kind === 'posepage') this.posePage += +a;
    if (kind === 'savepose') {
      this.actions.savePose();
      this.posePage = Math.floor((companion.poseOrder.length - 1) / POSES_PER_PAGE); // show the new one
    }
    if (kind === 'deletepose') this.actions.deletePose(companion.poseKey);
    if (kind === 'acc') this.actions.setAccessory(a, b === 'none' ? null : b);
    if (kind === 'acccolor') {
      const item = this.accessories.get(companion.style.accessories[a]?.id);
      if (item) this.actions.setAccessoryColor(a, item.colors[+b]);
    }
    if (kind === 'zone') { this.zone = a; this.redraw(); }
    if (kind === 'garment') this.actions.toggleGarment(a);
    if (kind === 'bonegroup') this.actions.toggleBoneGroup(decodeURIComponent(a));
    if (kind === 'bonesall') this.actions.setAllMode(true);
    if (kind === 'freeanchors') this.actions.freeAnchors();
    if (kind === 'limits') this.actions.setLimits(!this.actions.limits);
    if (kind === 'outfit') this.actions.setOutfitColor(a, b === 'original' ? null : companion.outfitSwatches[+b]);
    this.redraw();
  }

  draw(ctx) {
    this.background(40);
    if (this.keyboard) return this._keyboard();
    const companion = this.companions.selected;
    ctx.fillStyle = '#38e8ff';
    ctx.font = '700 46px system-ui, sans-serif';
    ctx.fillText(companion ? companion.name : 'No companion selected', 40, 74, this.actions.editing ? 520 : 560);
    if (this.actions.editing) {
      // Edit mode: the left controller's buttons change (X undo, Y joint dots, trigger anchor).
      ctx.fillStyle = '#fbbf24';
      ctx.font = '600 22px system-ui, sans-serif';
      const undo = this.actions.undoStack?.length ?? 0;
      ctx.fillText(`X: undo${undo ? ` (${undo})` : ''} · Y: joints ${this.actions.jointsMode}`, 572, 52, W - 116 - 584);
      ctx.fillText(this.actions.trackLinking ? 'Trigger: link / unlink joint' : 'L-trigger: anchor joint', 572, 84, W - 116 - 584);
    }
    this.button('close', '✕', W - 116, 26, 80, 70);
    TABS.forEach(([key, label], i) => this.button(`tab:${key}`, label, 40 + i * TAB_W, 110, TAB_W - 8, 72, { selected: this.tab === key, small: true }));
    if (this.tab === 'room') return this._room(companion);
    if (!companion) return this._note('Select a companion first: X / Y, or ◀ ▶ on the wrist panel.');
    if (this.tab === 'animate') this._animate(companion);
    if (this.tab === 'poses') this._poses(companion);
    if (this.tab === 'accessories') this._accessories(companion);
    if (this.tab === 'outfit') this._outfit(companion);
    if (this.tab === 'clothes') this._clothes(companion);
    if (this.tab === 'hands') this._hands(companion);
    if (this.tab === 'bones') this._bones(companion);
    if (this.tab === 'items') this._items(companion);
  }

  _note(text, y = 250) {
    this.ctx.fillStyle = '#cbd5e1';
    this.ctx.font = '30px system-ui, sans-serif';
    this.ctx.fillText(text, 40, y, W - 80);
  }

  _label(text, y, width = W - 80) {
    this.ctx.fillStyle = '#94a3b8';
    this.ctx.font = '600 28px system-ui, sans-serif';
    this.ctx.fillText(text, 40, y, width);
  }

  /** Pose buttons (saved poses last, marked ★), then Save pose / Delete. */
  _poses(companion) {
    if (this.soundPick && companion.pose?.custom) return this._soundPicker(companion);
    this.soundPick = false;
    const cols = 4;
    const w = (W - 80 - 12 * (cols - 1)) / cols;
    const h = 72;
    const order = companion.poseOrder;
    const pages = Math.max(1, Math.ceil(order.length / POSES_PER_PAGE));
    this.posePage = Math.min(Math.max(this.posePage, 0), pages - 1);
    const first = this.posePage * POSES_PER_PAGE;
    order.slice(first, first + POSES_PER_PAGE).forEach((key, i) => {
      const x = 40 + (i % cols) * (w + 12);
      const y = 204 + Math.floor(i / cols) * (h + 10);
      const pose = companion.poses[key];
      const label = `${pose.frames ? '▶ ' : pose.custom ? '★ ' : ''}${pose.label ?? key}${pose.sound ? ' ♪' : ''}${pose.only ? ' ●' : ''}`;
      this.button(`pose:${key}`, label, x, y, w, h, { selected: key === companion.poseKey, small: true });
    });
    const py = 204 + 4 * (h + 10) + 8;
    if (pages > 1) {
      this.button('posepage:-1', '◀', W - 300, py, 90, 64, { small: true });
      this.ctx.fillStyle = '#cbd5e1';
      this.ctx.font = '28px system-ui, sans-serif';
      this.ctx.fillText(`${this.posePage + 1}/${pages}`, W - 196, py + 42);
      this.button('posepage:1', '▶', W - 130, py, 90, 64, { small: true });
    }
    this.ctx.fillStyle = '#94a3b8';
    this.ctx.font = '22px system-ui, sans-serif';
    const pose = companion.pose;
    if (pose?.custom) this.button('soundpick:open', `♪ ${pose.sound ?? 'Sound…'}`, 40, py, pages > 1 ? W - 360 : W - 80, 64, { small: true });
    this.ctx.fillStyle = '#94a3b8';
    this.ctx.font = '22px system-ui, sans-serif';
    this.ctx.fillText('Grip a joint to move it, then Save pose. "For" picks who gets a ★/▶ pose: everyone or just this character.', 40, H - 120, W - 80);
    const y = H - 104;
    this.button('savepose', 'Save pose', 40, y, 180, 72, { small: true });
    if (pose?.custom) {
      if (pose.frames) this.button('editanim', 'Edit ▶', 232, y, 160, 72, { small: true });
      else this.button('updatepose', 'Update ★', 232, y, 160, 72, { small: true });
      this.button('renamepose', 'Rename', 404, y, 160, 72, { small: true });
      this.button('deletepose', 'Delete', 576, y, 140, 72, { small: true });
      // Everyone, or only this character (poses that move its own hair / skirt bones start that way).
      this.button('poseowner', pose.only ? `For: ${companion.name} only` : 'For: everyone', 728, y, W - 768, 72, { small: true, selected: !!pose.only });
    }
  }

  /**
   * The sound library in the headset: record from the microphone, ▶ test any sound, pick one, or none.
   * For a ★ pose / ▶ animation (target 'pose') or for the picked keyframe of the animation being made ('frame').
   */
  _soundPicker(companion, target = 'pose') {
    const sounds = this.actions.sounds;
    const anim = this.actions.anim;
    const frame = target === 'frame' ? anim.frames[anim.index] : null;
    const current = frame ? frame.sound : companion.pose.sound;
    this._label(frame ? `♪ Sound for keyframe ${anim.index + 1}: plays when it is reached (now: ${current ?? 'none'})` : `♪ Sound for "${companion.poseLabel}" (now: ${current ?? 'none'})`, 224);
    const recording = sounds?.recording;
    if (sounds?.canRecord) this.button('record', recording ? `■ Stop (${sounds.recordedFor.toFixed(0)} s)` : '● Record (mic, up to 15 s)', 40, 250, 440, 72, { small: true, selected: recording });
    this.button('sound:-', 'No sound', 492, 250, 220, 72, { small: true, selected: !current });
    this.button(frame ? 'framesound:close' : 'soundpick:close', 'Back', W - 220, 250, 180, 72, { small: true });
    const list = sounds?.library() ?? [];
    const per = 12;
    const pages = Math.max(1, Math.ceil(list.length / per));
    this.soundPage = Math.min(Math.max(this.soundPage, 0), pages - 1);
    this._label(list.length ? 'Sound library (▶ plays it, the name picks it):' : 'The library is empty: record one, or add files on the 2D page (Sound library).', 360);
    if (pages > 1) {
      this.button('soundpage:-1', '◀', W - 300, 332, 90, 44, { small: true });
      this.ctx.fillStyle = '#cbd5e1';
      this.ctx.font = '26px system-ui, sans-serif';
      this.ctx.fillText(`${this.soundPage + 1}/${pages}`, W - 196, 364);
      this.button('soundpage:1', '▶', W - 130, 332, 90, 44, { small: true });
    }
    list.slice(this.soundPage * per, (this.soundPage + 1) * per).forEach(({ name }, i) => {
      const x = 40 + (i % 3) * 316, y = 392 + Math.floor(i / 3) * 80;
      const id = encodeURIComponent(name);
      this.button(`sound:${id}`, name, x, y, 238, 70, { small: true, selected: current === name });
      this.button(`soundtest:${id}`, sounds.testing === name ? '■' : '▶', x + 244, y, 60, 70, { small: true, selected: sounds.testing === name });
    });
  }

  /** Keyframes of the animation being made, their times, play / save. */
  _animate(companion) {
    // The Bones filter, without leaving the animation (Bones filter / ◀ Keyframes, top right).
    if (this.animBones) return this._bones(companion, true);
    if (this.animItems) return this._items(companion, true);
    if (this.animTrack) return this._track(companion);
    if (this.frameSound) return this._soundPicker(companion, 'frame');
    const anim = this.actions.anim;
    const { ctx } = this;
    // Top right, four across: Item track…, Move bones, Items…, Bones filter.
    const bw = 124, bx = i => W - 40 - bw - i * (bw + 8);
    this.button('animbones:open', 'Bones filter', bx(0), 188, bw, 50, { small: true });
    const held = Object.keys(companion.currentItems()).length;
    this.button('animitems:open', `Items${held ? ` (${held})` : ''}…`, bx(1), 188, bw, 50, { small: true });
    const movable = companion.movableBones?.().length ?? 0;
    this.button('movebones', this.actions.moveBones ? 'Moving bones' : `Move bones${movable ? ` (${movable})` : ''}`, bx(2), 188, bw, 50, { small: true, selected: this.actions.moveBones });
    this.button('animtrack:open', anim.track ? 'Item track ●' : 'Item track…', bx(3), 188, bw, 50, { small: true, selected: !!anim.track });
    if (!anim.frames.length) {
      // Saved animations to change.
      const mine = companion.poseOrder.filter(key => companion.poses[key].custom && companion.poses[key].frames);
      if (mine.length) {
        this._label('Or change a saved one:', 440);
        mine.slice(0, 8).forEach((key, i) => this.button(`anim:edit:${key}`, `▶ ${companion.poses[key].label}`, 40 + (i % 4) * 240, 458 + Math.floor(i / 4) * 80, 228, 70, { small: true }));
      }
    }
    const editing = anim.editing && this.library?.extraPoses?.poses[anim.editing];
    const moving = this.actions.moveBones ? (movable ? 'Move bones: grip an orange dot, slide it along its line. ' : 'Move bones: none unlocked (2D page → Rig… → Location). ') : '';
    const tied = anim.track ? [] : this.actions.anchorNames?.() ?? [];
    const anchored = tied.length ? `Anchored: ${tied.join(', ')}. ` : '';
    this._label(anchored + moving + (editing ? `Editing "${editing.label}": keyframe ${anim.index + 1} picked. Move joints, Update, Save changes.` : anim.frames.length ? `Keyframe ${anim.index + 1} picked: pick one to retime / pose from it` : 'Pose the companion with grip, then "Add keyframe". Repeat, then Play.'), 224, bx(3) - 52);
    const perRow = anim.frames.length > 16 ? 12 : 8, step = 928 / perRow;
    anim.frames.forEach((frame, i) => {
      const x = 40 + (i % perRow) * step, y = 242 + Math.floor(i / perRow) * 80;
      this.button(`anim:sel:${i}`, `${i + 1}`, x, y, step - 12, 70, { selected: i === anim.index });
    });
    const rows = Math.max(1, Math.ceil(anim.frames.length / perRow));
    let y = 242 + rows * 80 + 10;
    const frame = anim.frames[anim.index];
    if (frame) {
      const tight = rows > 1; // more keyframes than fit in a row: both times side by side
      const row = (label, key, value, hint) => {
        if (tight) {
          const x = key === 'hold' ? 532 : 40;
          ctx.fillStyle = '#94a3b8';
          ctx.font = '26px system-ui, sans-serif';
          ctx.fillText(label, x, y + 43);
          this.button(`anim:${key}:-1`, '−', x + 110, y, 90, 66);
          ctx.fillStyle = '#f8fafc';
          ctx.font = '700 32px system-ui, sans-serif';
          ctx.fillText(`${value.toFixed(1)} s`, x + 218, y + 45);
          this.button(`anim:${key}:1`, '+', x + 322, y, 90, 66);
          if (key === 'hold') y += 78;
          return;
        }
        this._label(label, y + 46);
        this.button(`anim:${key}:-1`, '−', 300, y, 90, 66);
        ctx.fillStyle = '#f8fafc';
        ctx.font = '700 32px system-ui, sans-serif';
        ctx.fillText(`${value.toFixed(1)} s`, 410, y + 45);
        this.button(`anim:${key}:1`, '+', 540, y, 90, 66);
        ctx.fillStyle = '#64748b';
        ctx.font = '22px system-ui, sans-serif';
        ctx.fillText(hint, 650, y + 42, W - 690);
        y += 78;
      };
      row('Move in', 'blend', frame.blend ?? 0.8, anim.index === 0 ? 'from the last one (loop)' : 'from the one before');
      row('Hold', 'hold', frame.hold ?? 0.4, 'stays still this long');
      this.button('anim:update', 'Update from pose', 40, y, 224, 62, { small: true });
      this.button('anim:del', 'Delete keyframe', 272, y, 224, 62, { small: true });
      const ghosts = { both: 'Ghosts: before + after', prev: 'Ghosts: before only', off: 'Ghosts: off' }[this.actions.ghosts] ?? 'Ghosts';
      this.button('anim:ghosts', ghosts, 504, y, 240, 62, { small: true, selected: this.actions.ghosts !== 'off' });
      this.button('framesound:open', frame.sound ? `♪ ${frame.sound}` : '♪ Sound…', 752, y, W - 792, 62, { small: true, selected: !!frame.sound });
      // Copy the picked keyframe / change its place in the order.
      y += 70;
      const last = anim.frames.length - 1;
      this.button('anim:copy:next', 'Copy → next', 40, y, 224, 62, { small: true });
      this.button('anim:copy:end', 'Copy → end', 272, y, 224, 62, { small: true });
      this.button('anim:move:-1', '◀ Move earlier', 504, y, 240, 62, { small: true, disabled: anim.index <= 0 });
      this.button('anim:move:1', 'Move later ▶', 752, y, W - 792, 62, { small: true, disabled: anim.index >= last });
    }
    const by = H - 104;
    const few = anim.frames.length < 2;
    const note = this.actions.animLimitNote?.();
    if (note) {
      ctx.fillStyle = '#fbbf24';
      ctx.font = '22px system-ui, sans-serif';
      ctx.fillText(note, 40, by - 14, W - 80);
    }
    if (editing) {
      this.button('anim:add', 'Add keyframe', 40, by, 200, 72, { small: true });
      this.button(anim.playing ? 'anim:stop' : 'anim:play', anim.playing ? '■ Stop' : '▶ Play', 252, by, 150, 72, { small: true, disabled: few, selected: anim.playing });
      this.button('anim:save', 'Save changes', 414, by, 230, 72, { small: true, disabled: few });
      this.button('anim:saveas', 'Save as new', 656, by, 180, 72, { small: true, disabled: few });
      this.button('anim:clear', 'Cancel', 848, by, 136, 72, { small: true });
      return;
    }
    this.button('anim:add', 'Add keyframe', 40, by, 250, 72, { small: true });
    this.button(anim.playing ? 'anim:stop' : 'anim:play', anim.playing ? '■ Stop' : '▶ Play', 302, by, 200, 72, { small: true, disabled: few, selected: anim.playing });
    this.button('anim:save', 'Save animation', 514, by, 270, 72, { small: true, disabled: few });
    this.button('anim:clear', 'Clear', 796, by, 188, 72, { small: true, disabled: !anim.frames.length });
  }

  /**
   * Item track: pick the item that moves on its own (one already held comes
   * off the hand, which stays linked), link / unlink joints, remove it.
   */
  _track(companion) {
    const anim = this.actions.anim;
    const library = ItemRig.library;
    const track = anim.track;
    this.button('animtrack:close', '◀ Keyframes', W - 236, 188, 196, 50, { small: true, selected: true });
    this._label(track ? `Item track: ${library?.name(track.id) ?? track.id}. Grip its orange dot to move it, then Add keyframe / Update.` : 'Item track: an item you keyframe on its own; linked joints follow it. Pick the item:', 224, W - 300);
    const gap = 10;
    if (track) {
      const links = this.actions.trackLinkNames();
      this.button('tracklink', this.actions.trackLinking ? 'Linking: trigger on a dot' : 'Link joints', 40, 250, 380, 66, { small: true, selected: this.actions.trackLinking });
      this.button('trackunlink', 'Unlink all', 432, 250, 200, 66, { small: true, disabled: !links.length });
      this.button('trackitem:none', 'Remove track', 644, 250, W - 684, 66, { small: true });
      this.ctx.fillStyle = links.length ? '#fb923c' : '#94a3b8';
      this.ctx.font = '26px system-ui, sans-serif';
      this.ctx.fillText(links.length ? `Linked: ${links.join(', ')}` : 'Nothing linked yet: Link joints, then the trigger on a joint dot.', 40, 352, W - 80);
      const anchors = this.actions.trackAnchorNames?.() ?? [];
      this.ctx.fillStyle = '#60a5fa';
      this.ctx.font = '24px system-ui, sans-serif';
      this.ctx.fillText(anchors.length ? `Anchored (saved with it): ${anchors.join(', ')}` : 'Nothing anchored: the whole body follows a linked hand / foot.', 40, 386, W - 80);
      this.ctx.fillStyle = '#64748b';
      this.ctx.font = '22px system-ui, sans-serif';
      [
        'Linked joints keep their place next to the item. One that can\'t reach bends the spine,',
        'then pulls the body, up to anchors (Link off, L-trigger on a dot). Linked hips: body rides it.',
        'Fine / All joints: link fingertips, mouth, eyes, hair and other bones too.'
      ].forEach((line, i) => this.ctx.fillText(line, 40, 422 + i * 30, W - 80));
      this._label('Change to another item (same path and links):', 538);
    }
    const items = library?.items ?? [];
    const per = track ? 5 : ITEMS_PER_PAGE;
    const pages = Math.max(1, Math.ceil(items.length / per));
    this.itemPage = Math.min(Math.max(this.itemPage, 0), pages - 1);
    const icols = 5;
    const iw = (W - 80 - gap * (icols - 1)) / icols;
    const y0 = track ? 556 : 250;
    items.slice(this.itemPage * per, (this.itemPage + 1) * per).forEach((item, i) => {
      this.button(`trackitem:${item.id}`, item.name, 40 + (i % icols) * (iw + gap), y0 + Math.floor(i / icols) * 70, iw, 60, { small: true, selected: track?.id === item.id });
    });
    if (pages > 1) {
      this.button('trackpage:-1', '◀', W - 300, H - 84, 90, 56, { small: true });
      this.ctx.fillStyle = '#cbd5e1';
      this.ctx.font = '28px system-ui, sans-serif';
      this.ctx.fillText(`${this.itemPage + 1}/${pages}`, W - 196, H - 46);
      this.button('trackpage:1', '▶', W - 130, H - 84, 90, 56, { small: true });
    }
    if (!track) {
      this.ctx.fillStyle = '#64748b';
      this.ctx.font = '22px system-ui, sans-serif';
      this.ctx.fillText('One the companion is holding comes off the hand where it is, and that hand stays linked to it.', 40, H - 120, W - 80);
    }
  }

  /** Hand shapes, mouth, eyes, and the fine-joints switch (fingertips, chin, eyes by grip). */
  _hands(companion) {
    const fingers = companion.hasFingers;
    const points = companion.fineGrabJoints;
    this._label(fingers ? 'Hand shape for' : 'No finger bones in this model: hand shapes need a rigged model with fingers.', 224);
    [['l', 'Left'], ['r', 'Right'], ['both', 'Both']].forEach(([id, label], i) => this.button(`handside:${id}`, label, 40 + i * 192, 242, 180, 66, { small: true, selected: this.handSide === id, disabled: !fingers }));
    Object.entries(HAND_SHAPES).forEach(([id, shape], i) => {
      this.button(`shape:${id}`, shape.label, 40 + (i % 4) * 237, 324 + Math.floor(i / 4) * 80, 225, 70, { small: true, disabled: !fingers });
    });
    this._label('Mouth and eyes', 518);
    const mouth = points.includes('mouth');
    [['0', 'Closed'], ['0.4', 'A little'], ['1', 'Open']].forEach(([v, label], i) => this.button(`mouth:${v}`, label, 40 + i * 192, 536, 180, 66, { small: true, disabled: !mouth }));
    this.button('eyesahead', 'Eyes ahead', 616, 536, 368, 66, { small: true, disabled: !points.includes('eyes') });
    const y = H - 104;
    this.button('finemode', this.actions.fine ? 'Fine joints: on' : 'Fine joints: off', 40, y, 330, 72, { small: true, selected: this.actions.fine, disabled: !points.length && !this.actions.fine });
    this.ctx.fillStyle = '#94a3b8';
    this.ctx.font = '22px system-ui, sans-serif';
    this.ctx.fillText('Fine joints: grip a fingertip to curl / spread it,', 390, y + 30, W - 430);
    this.ctx.fillText('the chin to open the mouth, the eye dot to aim the eyes.', 390, y + 60, W - 430);
  }

  /** Where items go (hands, head, hip… ; any other bone by letting go of an item next to it) and the shelf of items. */
  _items(companion, inAnimate = false) {
    const held = companion.currentItems();
    const library = ItemRig.library;
    if (inAnimate) this.button('animitems:close', '◀ Keyframes', W - 236, 188, 196, 50, { small: true, selected: true });
    this._label(inAnimate ? 'Items for the whole animation: each follows its bone through every keyframe' : 'Put on', 224, inAnimate ? W - 300 : undefined);
    const cols = 6, gap = 10;
    const w = (W - 80 - gap * (cols - 1)) / cols;
    [...MENU_SPOTS, ...(inAnimate ? [] : ['room'])].forEach((spot, i) => {
      const def = SPOTS[spot];
      const room = this.actions.roomItems?.length ?? 0;
      const label = spot === 'room' ? `Room${room ? ` (${room})` : ''}` : `${def.short ?? def.label}${held[spot] ? ' •' : ''}`;
      this.button(`spot:${spot}`, label, 40 + (i % cols) * (w + gap), 238 + Math.floor(i / cols) * 70, w, 60, { small: true, selected: this.itemSpot === spot });
    });
    const inRoom = this.itemSpot === 'room';
    const now = inRoom ? null : held[this.itemSpot];
    this._label(inRoom ? 'Room: pick an item to put it down in front of you (Empty clears the room)' : `${spotLabel(this.itemSpot)}: ${now ? library?.name(now.id) ?? now.id : 'empty'}`, 400, now?.id ? W - 520 : undefined);
    // Size of the item at this spot (every copy of it): − ×n + and ×1.
    if (now?.id) {
      const size = library?.scale(now.id) ?? 1;
      this.button(`itemscale:${now.id}:-1`, '−', W - 470, 372, 64, 38, { small: true, disabled: size <= 0.1 });
      this.ctx.fillStyle = '#e2e8f0';
      this.ctx.font = '26px system-ui, sans-serif';
      this.ctx.textAlign = 'center';
      this.ctx.fillText(`Size ×${size}`, W - 330, 400);
      this.ctx.textAlign = 'left';
      this.button(`itemscale:${now.id}:1`, '+', W - 254, 372, 64, 38, { small: true, disabled: size >= 2 });
      this.button(`itemscale:${now.id}:own`, '×1', W - 180, 372, 140, 38, { small: true, selected: size === 1 });
    }
    const items = library?.items ?? [];
    const pages = Math.max(1, Math.ceil(items.length / ITEMS_PER_PAGE));
    this.itemPage = Math.min(Math.max(this.itemPage, 0), pages - 1);
    const shown = [{ id: 'none', name: 'Empty' }, ...items.slice(this.itemPage * ITEMS_PER_PAGE, (this.itemPage + 1) * ITEMS_PER_PAGE)];
    const icols = 5;
    const iw = (W - 80 - gap * (icols - 1)) / icols;
    shown.forEach((item, i) => {
      const selected = !inRoom && (item.id === 'none' ? !now : now?.id === item.id);
      this.button(`item:${item.id}`, item.name, 40 + (i % icols) * (iw + gap), 414 + Math.floor(i / icols) * 70, iw, 60, { small: true, selected });
    });
    if (pages > 1) {
      this.button('itempage:-1', '◀', W - 300, 624, 90, 56, { small: true });
      this.ctx.fillStyle = '#cbd5e1';
      this.ctx.font = '28px system-ui, sans-serif';
      this.ctx.fillText(`${this.itemPage + 1}/${pages}`, W - 196, 662);
      this.button('itempage:1', '▶', W - 130, 624, 90, 56, { small: true });
    }
    // Colour of the item at this spot (every copy of that item): swatches, then "Own".
    if (now?.id) {
      const picked = library?.color(now.id);
      ITEM_SWATCHES.forEach((color, i) => this.button(`itemcolor:${now.id}:${i}`, '', 40 + i * 60, 626, 52, 52, { swatch: color, selected: sameColor(color, picked) }));
      this.button(`itemcolor:${now.id}:own`, 'Own', 640, 626, 74, 52, { small: true, selected: !picked });
    }
    const others = Object.keys(held).filter(spot => !MENU_SPOTS.includes(spot));
    const y = H - 84;
    this.button('itemsclear', 'Put all down', 40, y, 220, 64, { small: true, disabled: !Object.keys(held).length });
    this.ctx.fillStyle = '#94a3b8';
    this.ctx.font = '22px system-ui, sans-serif';
    this.ctx.fillText(others.length ? `Also on: ${others.map(spotLabel).join(', ')}` : 'Grip an item\'s orange dot to move it; stick ↕ while holding', 280, y + 26, W - 320);
    this.ctx.fillText('links it to any bone nearby (orange line), keeping where you put it.', 280, y + 54, W - 320);
  }

  /** Companions in the room (pick one, remove it) and characters to add. */
  _room(selected) {
    const items = this.companions.items;
    this._label(items.length ? 'In the room: pick one (the ▼ above them shows which)' : 'Nobody in the room yet', 224);
    const cols = 3;
    const w = (W - 80 - 12 * (cols - 1)) / cols;
    items.forEach((item, i) => {
      const x = 40 + (i % cols) * (w + 12);
      const y = 242 + Math.floor(i / cols) * 80;
      this.button(`select:${i}`, `${i + 1}. ${item.name}${item.hidden ? ' (hidden)' : ''}`, x, y, w, 70, { selected: item === selected, small: true });
    });
    let y = 242 + Math.ceil(items.length / cols) * 80 + 6;
    if (selected) {
      this.button('hide', selected.hidden ? 'Show' : 'Hide', 40, y, 180, 66, { small: true, selected: selected.hidden });
      this.button('showall', 'Show all', 232, y, 180, 66, { small: true, disabled: !items.some(item => item.hidden) });
      this.button('renamechar', 'Rename', 424, y, 180, 66, { small: true });
      this.button('removecompanion', 'Remove from room', 616, y, W - 656, 66, { small: true });
    }
    y += 100;
    this._label('Add to the room', y);
    // Loaded characters, then My models not loaded yet (they load first: "load 4.2 s" = last time).
    const entries = [
      ...(this.library?.packages ?? []).map(pkg => [pkg.id, `+ ${pkg.manifest.name ?? pkg.id}`]),
      ...[...(this.library?.pending?.values() ?? [])].map(p => [p.id, p.loading ? `${p.name}: loading…` : `+ ${p.name} (load${this.loadNote?.(p.id) ? ` ${this.loadNote(p.id)}` : ''})`])
    ];
    const cols2 = 4;
    const w2 = (W - 80 - 12 * (cols2 - 1)) / cols2;
    entries.slice(0, 12).forEach(([id, label], i) => {
      this.button(`addpkg:${id}`, label, 40 + (i % cols2) * (w2 + 12), y + 18 + Math.floor(i / cols2) * 74, w2, 64, { small: true });
    });
  }

  _accessories(companion) {
    let y = 220;
    const slots = this.accessories.slots();
    if (!slots.length) return this._note('No accessories installed.');
    for (const slot of slots) {
      const items = this.accessories.forSlot(slot);
      const current = companion.style.accessories[slot];
      this._label(slotLabel(slot), y + 4);
      y += 18;
      const options = [['none', 'None'], ...items.map(item => [item.id, item.name])];
      const w = Math.min(230, (W - 80 - 12 * (options.length - 1)) / options.length);
      options.forEach(([id, name], i) => {
        this.button(`acc:${slot}:${id}`, name, 40 + i * (w + 12), y, w, 76, { selected: (current?.id ?? 'none') === id, small: true });
      });
      y += 100;
      const item = current && this.accessories.get(current.id);
      if (item?.colors?.length) {
        this._label('Colour', y + 4);
        y += 18;
        this._swatches(item.colors, current.color, (color, i) => `acccolor:${slot}:${i}`, y);
        y += 100;
      }
    }
  }

  _outfit(companion) {
    const zones = companion.outfitZones;
    if (!zones.length) return this._note('This companion has no outfit zones set up in its manifest.');
    if (!zones.some(z => z.id === this.zone)) this.zone = zones[0].id;
    this._label('Part', 224);
    const w = Math.min(230, (W - 80 - 12 * (zones.length - 1)) / zones.length);
    zones.forEach((zone, i) => this.button(`zone:${zone.id}`, zone.label ?? zone.id, 40 + i * (w + 12), 242, w, 76, { selected: zone.id === this.zone }));
    this._label('Colour', 360);
    const current = companion.style.outfit[this.zone];
    const swatches = companion.outfitSwatches;
    this._swatches(swatches, current, (color, i) => `outfit:${this.zone}:${i}`, 378);
    const rows = Math.ceil(swatches.length / 9);
    this.button(`outfit:${this.zone}:original`, 'Original', 40, 378 + rows * 92 + 8, 220, 70, { selected: !current, small: true });
  }

  /**
   * Bone groups (lit = dots shown): hide hair while posing the face, etc.
   * Groups come from the first word of the bone names; ordered by how many of
   * their dots are near a controller now, then by size.
   */
  _bones(companion, inAnimate = false) {
    if (inAnimate) this.button('animbones:close', '◀ Keyframes', W - 236, 188, 196, 50, { small: true, selected: true });
    const groups = this._boneGroups();
    if (!groups.length) {
      this._note('No bone groups: rigged models with hair, skirt, face or finger bones have them.');
      this._limitsButton();
      return;
    }
    this._label(inAnimate ? 'Lit = dots and ghost bones shown. Nearest first.' : 'Lit = dots shown. Nearest your controllers first (near / all).', 224, inAnimate ? W - 300 : W - 80);
    this._limitsButton();
    const cols = 4;
    const w = (W - 80 - 12 * (cols - 1)) / cols;
    const h = 62;
    groups.forEach((group, i) => {
      const x = 40 + (i % cols) * (w + 12);
      const y = 246 + Math.floor(i / cols) * (h + 10);
      const count = group.hidden ? 'hidden' : `${group.near}/${group.total}`;
      this.button(`bonegroup:${encodeURIComponent(group.name)}`, `${group.name} · ${count}`, x, y, w, h, { selected: !group.hidden, small: true });
    });
    const y = H - 104;
    this.button('bonegroup:all', 'Show all', 40, y, 200, 72, { small: true, disabled: !groups.some(g => g.hidden) });
    const all = this.actions.all;
    this.button('bonesall', all ? 'Joints: All' : 'Joints: All (off)', 252, y, 280, 72, { small: true, selected: all });
    this.ctx.fillStyle = '#94a3b8';
    this.ctx.font = '22px system-ui, sans-serif';
    this.ctx.fillText(all ? 'Purple / pink dots on. Aim + trigger: hide / show.' : 'Turn All on to see purple / pink bone dots.', 40, y - 14, W - 80);
  }

  /** Joint limits on / off (bottom right of the Bones tab). */
  _limitsButton() {
    const on = this.actions.limits;
    this.button('limits', on ? 'Limits: on' : 'Limits: off', 544, H - 104, 190, 72, { small: true, selected: on });
    const tied = this.actions.anchorNames?.().length ?? 0;
    this.button('freeanchors', tied ? `Free anchors (${tied})` : 'Free anchors', 746, H - 104, W - 786, 72, { small: true, disabled: !tied });
  }

  /** Separate clothing parts as on/off buttons (lit = worn). */
  _clothes(companion) {
    const garments = companion.garments;
    if (!garments.length) {
      this._note('No separate clothes found in this model.');
      this._note('Clothes painted onto the body can only be recoloured (Outfit tab).', 300);
      return;
    }
    this._label('Lit = worn. Aim and pull the trigger to take off / put on.', 224);
    const cols = 4;
    const w = (W - 80 - 12 * (cols - 1)) / cols;
    const h = 62;
    garments.forEach((garment, i) => {
      const x = 40 + (i % cols) * (w + 12);
      const y = 246 + Math.floor(i / cols) * (h + 10);
      this.button(`garment:${garment.id}`, garment.label, x, y, w, h, { selected: companion.isWorn(garment.id), small: true });
    });
    const rows = Math.ceil(garments.length / cols);
    this.button('garment:all', 'All on', 40, Math.min(246 + rows * (h + 10) + 8, H - 80), 220, 64, { small: true });
  }

  _swatches(colors, current, idFor, y) {
    const size = 80;
    colors.forEach((color, i) => {
      const x = 40 + (i % 9) * (size + 26);
      const row = Math.floor(i / 9);
      this.button(idFor(color, i), '', x, y + row * (size + 12), size, size, { swatch: color, selected: sameColor(color, current) });
    });
  }
}

function slotLabel(slot) {
  return { head: 'Head', neck: 'Neck', back: 'Back', lHand: 'Left hand', rHand: 'Right hand' }[slot] ?? slot;
}

function sameColor(a, b) {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase();
}
