import * as THREE from 'three';
import { CanvasPanel } from './CanvasPanel.js';

const TABS = [['room', 'Room'], ['poses', 'Poses'], ['animate', 'Animate'], ['accessories', 'Extras'], ['outfit', 'Outfit'], ['clothes', 'Clothes']];
const POSES_PER_PAGE = 20;
const W = 1024;
const H = 768;

/**
 * Floating menu for finer changes to the selected companion: pick a pose,
 * choose accessories and their colours, recolour outfit zones. Opened from
 * the wrist menu (or the 2D page in the desktop preview). It stays where it
 * opened, beside you, until closed.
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
    this.zone = null;
    this.posePage = 0;
    this.mesh.visible = false;
    scene.add(this.mesh);
    this.onClick = id => this._handle(id);
    companions.onChange(() => { if (this.visible) this.redraw(); });
  }

  open(tab, viewer, forward) {
    this.tab = tab ?? this.tab;
    const right = new THREE.Vector3(-forward.z, 0, forward.x);
    this.mesh.position.copy(viewer).addScaledVector(forward, 0.7).addScaledVector(right, 0.12);
    this.mesh.position.y -= 0.12;
    this.mesh.lookAt(viewer);
    this.mesh.visible = true;
    this.redraw();
  }

  close() { this.mesh.visible = false; }

  _handle(id) {
    const [kind, a, b] = id.split(':');
    const companion = this.companions.selected;
    if (kind === 'close') return this.close();
    if (kind === 'tab') { this.tab = a; return this.redraw(); }
    if (kind === 'select') { this.companions.select(this.companions.items[+a]); return this.redraw(); }
    if (kind === 'addpkg') { this.actions.addCompanion(a); return this.redraw(); }
    if (kind === 'anim') { this.actions.animation(a, b); return this.redraw(); }
    if (kind === 'removecompanion') { this.actions.removeCompanion(); return this.redraw(); }
    if (!companion) return;
    if (kind === 'pose') this.actions.setPose(a);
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
    if (kind === 'outfit') this.actions.setOutfitColor(a, b === 'original' ? null : companion.outfitSwatches[+b]);
    this.redraw();
  }

  draw(ctx) {
    this.background(40);
    const companion = this.companions.selected;
    ctx.fillStyle = '#38e8ff';
    ctx.font = '700 46px system-ui, sans-serif';
    ctx.fillText(companion ? companion.name : 'No companion selected', 40, 74, 560);
    this.button('close', '✕', W - 116, 26, 80, 70);
    TABS.forEach(([key, label], i) => this.button(`tab:${key}`, label, 40 + i * 160, 110, 150, 72, { selected: this.tab === key, small: true }));
    if (this.tab === 'room') return this._room(companion);
    if (!companion) return this._note('Select a companion first: aim at one and pull the trigger.');
    if (this.tab === 'animate') this._animate(companion);
    if (this.tab === 'poses') this._poses(companion);
    if (this.tab === 'accessories') this._accessories(companion);
    if (this.tab === 'outfit') this._outfit(companion);
    if (this.tab === 'clothes') this._clothes(companion);
  }

  _note(text, y = 250) {
    this.ctx.fillStyle = '#cbd5e1';
    this.ctx.font = '30px system-ui, sans-serif';
    this.ctx.fillText(text, 40, y, W - 80);
  }

  _label(text, y) {
    this.ctx.fillStyle = '#94a3b8';
    this.ctx.font = '600 28px system-ui, sans-serif';
    this.ctx.fillText(text, 40, y);
  }

  /** Pose buttons (saved poses last, marked ★), then Save pose / Delete. */
  _poses(companion) {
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
      const label = `${pose.frames ? '▶ ' : pose.custom ? '★ ' : ''}${pose.label ?? key}`;
      this.button(`pose:${key}`, label, x, y, w, h, { selected: key === companion.poseKey, small: true });
    });
    const y = H - 104;
    this.button('savepose', 'Save pose', 40, y, 250, 72, { small: true });
    if (companion.pose?.custom) this.button('deletepose', 'Delete ★', 302, y, 220, 72, { small: true });
    if (pages > 1) {
      this.button('posepage:-1', '◀', W - 300, y, 90, 72, { small: true });
      this.ctx.fillStyle = '#cbd5e1';
      this.ctx.font = '28px system-ui, sans-serif';
      this.ctx.fillText(`${this.posePage + 1}/${pages}`, W - 196, y + 46);
      this.button('posepage:1', '▶', W - 130, y, 90, 72, { small: true });
    }
    this.ctx.fillStyle = '#94a3b8';
    this.ctx.font = '22px system-ui, sans-serif';
    this.ctx.fillText('Grip a joint to move it, then Save pose: ★ poses work for every companion.', 40, y - 14, W - 80);
  }

  /** Keyframes of the animation being made, their times, play / save. */
  _animate() {
    const anim = this.actions.anim;
    const { ctx } = this;
    this._label(anim.frames.length ? `Keyframes: ${anim.index + 1} picked (pick one to change its times, or to pose from it)` : 'Pose the companion with grip, then "Add keyframe". Repeat, then Play.', 224);
    anim.frames.forEach((frame, i) => {
      const x = 40 + (i % 8) * 116, y = 242 + Math.floor(i / 8) * 80;
      this.button(`anim:sel:${i}`, `${i + 1}`, x, y, 104, 70, { selected: i === anim.index });
    });
    const rows = Math.max(1, Math.ceil(anim.frames.length / 8));
    let y = 242 + rows * 80 + 10;
    const frame = anim.frames[anim.index];
    if (frame) {
      const row = (label, key, value, hint) => {
        this._label(label, y + 46);
        this.button(`anim:${key}:-0.25`, '−', 300, y, 90, 66);
        ctx.fillStyle = '#f8fafc';
        ctx.font = '700 32px system-ui, sans-serif';
        ctx.fillText(`${value.toFixed(2)} s`, 410, y + 45);
        this.button(`anim:${key}:0.25`, '+', 540, y, 90, 66);
        ctx.fillStyle = '#64748b';
        ctx.font = '22px system-ui, sans-serif';
        ctx.fillText(hint, 650, y + 42, W - 690);
        y += 78;
      };
      row('Move in', 'blend', frame.blend ?? 0.8, anim.index === 0 ? 'from the last one (loop)' : 'from the one before');
      row('Hold', 'hold', frame.hold ?? 0.4, 'stays still this long');
      this.button('anim:update', 'Update from pose', 40, y, 300, 62, { small: true });
      this.button('anim:del', 'Delete keyframe', 352, y, 280, 62, { small: true });
    }
    const by = H - 104;
    this.button('anim:add', 'Add keyframe', 40, by, 250, 72, { small: true });
    this.button(anim.playing ? 'anim:stop' : 'anim:play', anim.playing ? '■ Stop' : '▶ Play', 302, by, 200, 72, { small: true, disabled: anim.frames.length < 2, selected: anim.playing });
    this.button('anim:save', 'Save animation', 514, by, 270, 72, { small: true, disabled: anim.frames.length < 2 });
    this.button('anim:clear', 'Clear', 796, by, 188, 72, { small: true, disabled: !anim.frames.length });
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
      this.button(`select:${i}`, `${i + 1}. ${item.name}`, x, y, w, 70, { selected: item === selected, small: true });
    });
    let y = 242 + Math.ceil(items.length / cols) * 80 + 6;
    if (selected) this.button('removecompanion', `Remove ${selected.name} from the room`, 40, y, W - 80, 66, { small: true });
    y += 100;
    this._label('Add to the room', y);
    const packages = this.library?.packages ?? [];
    const cols2 = 4;
    const w2 = (W - 80 - 12 * (cols2 - 1)) / cols2;
    packages.slice(0, 12).forEach((pkg, i) => {
      this.button(`addpkg:${pkg.id}`, `+ ${pkg.manifest.name ?? pkg.id}`, 40 + (i % cols2) * (w2 + 12), y + 18 + Math.floor(i / cols2) * 74, w2, 64, { small: true });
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
