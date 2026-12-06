import * as THREE from 'three';
import { CanvasPanel } from './CanvasPanel.js';

const TABS = [['poses', 'Poses'], ['accessories', 'Accessories'], ['outfit', 'Outfit'], ['clothes', 'Clothes']];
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
  constructor({ scene, companions, accessories, actions }) {
    super({ width: W, height: H, worldWidth: 0.56 });
    this.companions = companions;
    this.accessories = accessories;
    this.actions = actions;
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
    TABS.forEach(([key, label], i) => this.button(`tab:${key}`, label, 40 + i * 210, 110, 200, 72, { selected: this.tab === key, small: true }));
    if (!companion) return this._note('Select a companion first: aim at one and pull the trigger.');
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
      const label = `${pose.custom ? '★ ' : ''}${pose.label ?? key}`;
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
