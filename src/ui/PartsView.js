import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { listParts, autoTags, textureThumb, textureName, COLOR_HEX } from '../companions/types/modelParts.js';

const MAX_GROUPS = 24; // the headset's Clothes tab holds this many
const esc = text => String(text ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const tagText = (tag, groups) => tag === 'body' ? 'Body' : tag === 'hidden' ? 'Hidden' : groups[tag]?.label ?? 'Body';

/**
 * Parts view (2D page, phone first): what the import made of each part of a
 * My model, and the place to correct it. Every mesh (or material, on one-mesh
 * models) is listed with its texture, size and the bone that moves it, and
 * tagged Body (always shown), Hidden (never shown) or a clothes group (on / off
 * in the headset's Clothes tab: clothes, but also a sword, a bracelet, a belt
 * buckle fixed to the model). Tap a row or the model to pick a part: it shows
 * orange on the model, through everything else.
 *
 * Save keeps the tags with the model (record.parts) and reloads it;
 * "Automatic" goes back to what the import found.
 */
export class PartsView {
  constructor({ root, library, report = () => {}, onSave = async () => {}, onBones = () => {} }) {
    this.root = root;
    this.library = library;
    this.report = report;
    this.onSave = onSave;
    this.onBones = onBones;
    this.$ = selector => root.querySelector(selector);
    this.filter = 'all';
    this.fade = false;
    this.$('#parts-close').addEventListener('click', () => this.close());
    this.$('#parts-fade').addEventListener('click', () => { this.fade = !this.fade; this._header(); this._paint(); });
    this.$('#parts-bones').addEventListener('click', () => { const id = this.pkg?.id; this.close(); this.onBones(id); });
    this.$('#parts-save').addEventListener('click', () => this.save());
    this.$('#parts-auto').addEventListener('click', () => {
      if (!this.pkg) return;
      this.draft = structuredClone(this.auto);
      this.changed = true;
      this._refresh();
      this.report('Back to what the import found (not saved yet: press Save).');
    });
    this.$('#parts-add-group').addEventListener('click', () => this.addGroup());
    this.root.addEventListener('click', event => this._click(event));
    this.root.addEventListener('change', event => this._change(event));
  }

  get open() { return !!this.pkg; }
  get name() { return this.pkg?.manifest.name ?? this.pkg?.id ?? ''; }

  /** Open for a loaded package. False if it isn't loaded or has no model. */
  show(id) {
    this.close(true);
    const pkg = this.library.get(id);
    if (!pkg?.template) return false;
    this.pkg = pkg;
    this.parts = listParts(pkg.template);
    this.auto = autoTags(this.parts, pkg.autoGarments ?? pkg.garments ?? []);
    this.draft = pkg.partsTagged ? structuredClone(pkg.manifest.parts) : structuredClone(this.auto);
    for (const part of this.parts) this.draft.tags[part.key] ??= 'body';
    this.changed = false;
    this.selected = null;
    this.thumbs = new Map();
    this.root.hidden = false;
    document.body.classList.add('rig-open');
    this._setup();
    const companion = this.companion = this.library.create(id, { pose: pkg.poses.stand ? 'stand' : undefined });
    companion.lookAtUser = false;
    companion.breathing = false;
    companion.update(0);
    this.scene.add(companion.root);
    // The copy's meshes by template traversal index, with their own materials (put back on close).
    this.nodes = [];
    companion.model.traverse(node => this.nodes.push(node));
    this.original = new Map();
    for (const part of this.parts) {
      const mesh = this.nodes[part.node];
      if (mesh && !this.original.has(mesh)) this.original.set(mesh, { material: mesh.material, visible: mesh.visible, renderOrder: mesh.renderOrder });
    }
    this.ghost = new THREE.MeshBasicMaterial({ color: 0x64748b, transparent: true, opacity: 0.18, depthWrite: false });
    this.hiddenLook = new THREE.MeshBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.22, depthWrite: false, wireframe: true });
    this.highlight = new THREE.MeshBasicMaterial({ color: 0xfb923c, transparent: true, opacity: 0.9, depthTest: false });
    this._frame();
    this._refresh();
    return true;
  }

  close(quiet = false) {
    if (!this.pkg) return;
    for (const [mesh, { material, visible, renderOrder }] of this.original ?? []) { mesh.material = material; mesh.visible = visible; mesh.renderOrder = renderOrder; }
    this.scene.remove(this.companion.root);
    this.companion.dispose();
    for (const m of [this.ghost, this.hiddenLook, this.highlight, ...(this._copies?.values() ?? [])]) m?.dispose();
    this._copies = null;
    this.companion = null;
    this.pkg = null;
    this._resizeObserver?.disconnect();
    this.controls?.dispose();
    this.renderer?.dispose();
    this.renderer?.forceContextLoss();
    this.renderer = null;
    this.$('#parts-stage canvas')?.remove();
    this.root.hidden = true;
    document.body.classList.remove('rig-open');
    if (!quiet) this.onClose?.();
  }

  // ---------------------------------------------------------------- stage --
  _setup() {
    const stage = this.$('#parts-stage');
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    stage.prepend(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x556070, 2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(1, 3, 2);
    this.scene.add(sun);
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.01, 50);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.addEventListener('change', () => this.render());
    this.raycaster = new THREE.Raycaster();
    const canvas = this.renderer.domElement;
    let down = null;
    canvas.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
    canvas.addEventListener('pointerup', e => {
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 8) {
        const key = this.pickAt(e.clientX, e.clientY);
        if (key) this.select(key, true);
      }
      down = null;
    });
    this._resizeObserver = new ResizeObserver(() => this._resize());
    this._resizeObserver.observe(stage);
  }

  _frame() {
    const root = this.companion.model;
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root, true);
    if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(0, 0.9, 0), new THREE.Vector3(0.6, 1.8, 0.4));
    const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
    this.height = Math.max(size.y, 0.3);
    this.controls.target.copy(center);
    this.camera.near = this.height / 100;
    this.camera.far = this.height * 30;
    this.camera.position.set(center.x + this.height * 0.5, center.y + this.height * 0.15, center.z + this.height * 2.2);
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this._resize();
  }

  _resize() {
    if (!this.renderer) return;
    const stage = this.$('#parts-stage');
    const width = stage.clientWidth || 320, height = stage.clientHeight || 360;
    this.renderer.setSize(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.render();
  }

  render() { if (this.renderer) this.renderer.render(this.scene, this.camera); }

  /** Materials on the copy: as tagged (hidden = faint wireframe so it can still be picked), the picked part orange. */
  _paint() {
    if (!this.companion) return;
    const looks = new Map(); // mesh -> material (or array)
    for (const [mesh, { material }] of this.original) { mesh.visible = true; mesh.renderOrder = 0; looks.set(mesh, Array.isArray(material) ? material.slice() : material); }
    for (const part of this.parts) {
      const mesh = this.nodes[part.node];
      if (!mesh) continue;
      const tag = this.draft.tags[part.key];
      const selected = part.key === this.selected;
      const base = part.material;
      const look = selected ? this.highlight : tag === 'hidden' ? this.hiddenLook : this.fade && this.selected ? this.ghost : this._visibleCopy(base);
      if (part.slot === undefined) looks.set(mesh, look);
      else looks.get(mesh)[part.slot] = look;
      if (selected) mesh.renderOrder = 5;
    }
    for (const [mesh, material] of looks) mesh.material = material;
    this.render();
  }

  /** A material hidden in the file (an XPS alternate) still shows here: a visible copy. */
  _visibleCopy(material) {
    if (!material || material.visible !== false) return material;
    this._copies ??= new Map();
    if (!this._copies.has(material)) { const copy = material.clone(); copy.visible = true; this._copies.set(material, copy); }
    return this._copies.get(material);
  }

  /** The part under a point of the stage (client px), or null. */
  pickAt(x, y) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const pointer = new THREE.Vector2(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(pointer, this.camera);
    const meshes = [...this.original.keys()];
    const hits = this.raycaster.intersectObjects(meshes, false);
    for (const hit of hits) {
      const node = this.nodes.indexOf(hit.object);
      const slot = Array.isArray(hit.object.material) ? hit.face?.materialIndex ?? 0 : undefined;
      const part = this.parts.find(p => p.node === node && (p.slot === undefined || p.slot === slot));
      if (part && (!this.fade || !this.selected || this.draft.tags[part.key] !== 'hidden')) return part.key;
    }
    return null;
  }

  /** Where a part is on the stage (client px), for tests. */
  partScreen(key) {
    const part = this.parts.find(p => p.key === key);
    const mesh = part && this.nodes[part.node];
    if (!mesh) return null;
    const box = new THREE.Box3().setFromObject(mesh, true);
    const p = box.getCenter(new THREE.Vector3()).project(this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    return [rect.left + (p.x + 1) / 2 * rect.width, rect.top + (1 - p.y) / 2 * rect.height];
  }

  // ----------------------------------------------------------------- data --
  select(key, scroll = false) {
    this.selected = key;
    this._refresh();
    if (scroll) this.$(`.part-row[data-key="${key}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  /** Tag a part: 'body', 'hidden' or a group index. */
  setTag(key, tag) {
    if (!(key in this.draft.tags)) return;
    this.draft.tags[key] = tag;
    this.changed = true;
    this._refresh();
  }

  addGroup(label, key = null) {
    const groups = this.draft.groups;
    if (groups.length >= MAX_GROUPS) { this.report(`At most ${MAX_GROUPS} groups (the headset's Clothes tab holds that many).`); return -1; }
    label ??= prompt('Name of the new group (clothes or a prop: "Jacket", "Sword"…)', key ? this._partLabel(key) : '');
    label = label?.trim();
    if (!label) return -1;
    groups.push({ label: label.slice(0, 22), worn: true });
    const index = groups.length - 1;
    if (key) this.draft.tags[key] = index;
    this.changed = true;
    this._refresh();
    return index;
  }

  removeGroup(index) {
    const groups = this.draft.groups;
    if (!groups[index]) return;
    groups.splice(index, 1);
    for (const [key, tag] of Object.entries(this.draft.tags)) {
      if (tag === index) this.draft.tags[key] = 'body';
      else if (typeof tag === 'number' && tag > index) this.draft.tags[key] = tag - 1;
    }
    this.changed = true;
    this._refresh();
  }

  renameGroup(index, label) {
    label = label?.trim();
    if (!label || !this.draft.groups[index]) return;
    this.draft.groups[index].label = label.slice(0, 22);
    this.changed = true;
    this._refresh();
  }

  setWorn(index, worn) {
    if (!this.draft.groups[index]) return;
    this.draft.groups[index].worn = worn;
    this.changed = true;
    this._refresh();
  }

  /** The tags to save: only groups something is in (index order kept). */
  result() {
    const used = new Set(Object.values(this.draft.tags).filter(tag => typeof tag === 'number'));
    const map = new Map();
    const groups = [];
    this.draft.groups.forEach((group, i) => { if (used.has(i)) { map.set(i, groups.length); groups.push({ ...group }); } });
    const tags = {};
    for (const [key, tag] of Object.entries(this.draft.tags)) tags[key] = typeof tag === 'number' ? map.get(tag) : tag;
    return { groups, tags };
  }

  /** Save: the same as automatic → the saved tags are dropped (the import's search runs again next time). */
  async save() {
    if (!this.pkg) return;
    const result = this.result();
    const autoResult = (() => { const keep = this.draft; this.draft = structuredClone(this.auto); const r = this.result(); this.draft = keep; return r; })();
    const same = JSON.stringify(result) === JSON.stringify(autoResult);
    const id = this.pkg.id;
    this.close(true);
    await this.onSave(id, same ? null : result);
  }

  _partLabel(key) {
    const part = this.parts.find(p => p.key === key);
    const name = (part?.slot !== undefined ? part.materialName : part?.name) || part?.materialName || part?.name || 'Part';
    return name.replace(/\s*\(Instance\)/gi, '').replace(/\.\d+$/, '').replace(/[_\s]+/g, ' ').trim().slice(0, 22);
  }

  // ------------------------------------------------------------------- UI --
  _thumb(part) {
    if (!this.thumbs.has(part.key)) this.thumbs.set(part.key, textureThumb(part.material));
    return this.thumbs.get(part.key);
  }

  _counts() {
    const out = { all: this.parts.length, body: 0, groups: 0, hidden: 0, rigid: 0 };
    for (const part of this.parts) {
      const tag = this.draft.tags[part.key];
      if (tag === 'body') out.body++; else if (tag === 'hidden') out.hidden++; else out.groups++;
      if (part.rigid) out.rigid++;
    }
    return out;
  }

  _shown(part) {
    const tag = this.draft.tags[part.key];
    switch (this.filter) {
      case 'body': return tag === 'body';
      case 'groups': return typeof tag === 'number';
      case 'hidden': return tag === 'hidden';
      case 'rigid': return part.rigid;
      default: return true;
    }
  }

  _header() {
    this.$('#parts-title').textContent = `Parts: ${this.name}`;
    const fade = this.$('#parts-fade');
    fade.textContent = this.fade ? 'Others: faded' : 'Others: shown';
    fade.classList.toggle('on', this.fade);
    this.$('#parts-save').textContent = this.changed ? 'Save' : 'Save (no changes)';
  }

  _options(tag, short = false) {
    const groups = this.draft.groups;
    const opt = (value, label) => `<option value="${value}"${String(tag) === String(value) ? ' selected' : ''}>${esc(label)}</option>`;
    return opt('body', short ? 'Body' : 'Body (always shown)') + groups.map((g, i) => opt(i, short ? `👕 ${g.label}` : `Clothes / prop: ${g.label}`)).join('')
      + opt('hidden', short ? 'Hidden' : 'Hidden (never shown)') + (groups.length < MAX_GROUPS ? opt('new', '+ New group…') : '');
  }

  _refresh() {
    if (!this.pkg) return;
    this._header();
    const counts = this._counts();
    const auto = this.auto.tags;
    // Summary + filter.
    this.$('#parts-summary').textContent = `${counts.all} parts: ${counts.body} body, ${counts.groups} in ${this.draft.groups.length} group${this.draft.groups.length === 1 ? '' : 's'}, ${counts.hidden} hidden${counts.rigid ? `, ${counts.rigid} fixed to a bone` : ''}.${this.pkg.partsTagged ? ' Tags set by you.' : ' As the import found them.'}`;
    const filters = [['all', 'All'], ['body', 'Body'], ['groups', 'Clothes & props'], ['hidden', 'Hidden'], ['rigid', 'Fixed to a bone']];
    this.$('#parts-filter').innerHTML = filters.map(([id, label]) => `<button type="button" class="rig-garment${this.filter === id ? ' on' : ''}" data-filter="${id}">${label} (${counts[id]})</button>`).join('');
    // Groups.
    this.$('#parts-groups').innerHTML = this.draft.groups.map((group, i) => {
      const n = Object.values(this.draft.tags).filter(tag => tag === i).length;
      return `<div class="parts-group"><label class="check"><input type="checkbox" data-worn="${i}"${group.worn ? ' checked' : ''}> on at start</label>
        <button type="button" class="quiet parts-group-name" data-rename="${i}">${esc(group.label)}</button><span>${n} part${n === 1 ? '' : 's'}</span>
        <button type="button" class="quiet" data-remove="${i}" aria-label="Remove group ${esc(group.label)}">✕</button></div>`;
    }).join('') || '<p class="hint">No clothes or props groups. Tag a part to make one.</p>';
    // Picked part.
    const part = this.parts.find(p => p.key === this.selected);
    const detail = this.$('#parts-detail');
    if (part) {
      const thumb = this._thumb(part);
      const tex = part.material?.map;
      const texInfo = tex ? `${esc(textureName(part.material) || 'texture')}${tex.image?.width ? ` · ${tex.image.width}×${tex.image.height}` : ''}` : 'no texture (plain colour)';
      const tag = this.draft.tags[part.key];
      detail.innerHTML = `<div class="part-detail">
        ${thumb ? `<img src="${thumb}" alt="" class="part-thumb big">` : `<span class="part-thumb big" style="background:${COLOR_HEX(part.material)}"></span>`}
        <div><p class="rig-joint-title">${esc(part.name || '(no name)')}</p>
        <p class="hint">Material: ${esc(part.materialName || '—')}${part.slot !== undefined ? ` (material ${part.slot + 1} of the mesh)` : ''}<br>Texture: ${texInfo}<br>
        ${part.triangles.toLocaleString()} triangles · ${part.rigid ? `fixed to bone <b>${esc(part.bone)}</b>` : part.bone ? `moved mostly by <b>${esc(part.bone)}</b>` : 'not on a bone'}<br>
        Import found: ${esc(tagText(auto[part.key], this.auto.groups))}${part.shown ? '' : ' (hidden in the file)'}</p></div></div>
        <label for="parts-tag">This part is</label>
        <select id="parts-tag" data-key="${part.key}">${this._options(tag)}</select>
        <div class="row"><button type="button" id="parts-own" data-key="${part.key}">Own group: "${esc(this._partLabel(part.key))}"</button></div>`;
    } else detail.innerHTML = '<p class="hint">Tap a part on the model or in the list. It shows orange (through everything in front of it).</p>';
    // List.
    this.$('#parts-list').innerHTML = this.parts.filter(p => this._shown(p)).map(p => {
      const thumb = this._thumb(p);
      const tag = this.draft.tags[p.key];
      const changed = String(tag) !== String(auto[p.key]) || (typeof tag === 'number' && this.draft.groups[tag]?.label !== this.auto.groups[auto[p.key]]?.label);
      return `<div class="part-row${p.key === this.selected ? ' selected' : ''}${changed ? ' changed' : ''}" data-key="${p.key}">
        ${thumb ? `<img src="${thumb}" alt="" class="part-thumb">` : `<span class="part-thumb" style="background:${COLOR_HEX(p.material)}"></span>`}
        <button type="button" class="part-pick" data-pick="${p.key}"><b>${esc(p.slot !== undefined ? p.materialName || p.name : p.name || p.materialName || '(no name)')}</b>
        <small>${p.rigid ? `⚓ ${esc(p.bone)}` : p.bone ? esc(p.bone) : ''} · ${p.triangles.toLocaleString()} tris</small></button>
        <select data-tag="${p.key}" aria-label="Tag">${this._options(tag, true)}</select></div>`;
    }).join('') || '<p class="hint">Nothing here.</p>';
    this._paint();
  }

  _click(event) {
    const t = event.target.closest('button');
    if (!t || !this.pkg) return;
    if (t.dataset.filter) { this.filter = t.dataset.filter; return this._refresh(); }
    if (t.dataset.pick) return this.select(t.dataset.pick);
    if (t.dataset.remove !== undefined) return this.removeGroup(+t.dataset.remove);
    if (t.dataset.rename !== undefined) { const i = +t.dataset.rename; return this.renameGroup(i, prompt('Group name', this.draft.groups[i].label)); }
    if (t.id === 'parts-own') return this.addGroup(this._partLabel(t.dataset.key), t.dataset.key);
  }

  _change(event) {
    const t = event.target;
    if (!this.pkg) return;
    if (t.dataset.worn !== undefined) return this.setWorn(+t.dataset.worn, t.checked);
    const key = t.dataset.tag ?? (t.id === 'parts-tag' ? t.dataset.key : null);
    if (!key) return;
    if (t.value === 'new') { if (this.addGroup(undefined, key) < 0) this._refresh(); return; }
    this.setTag(key, t.value === 'body' || t.value === 'hidden' ? t.value : +t.value);
  }
}
