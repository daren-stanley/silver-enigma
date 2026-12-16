/** Owns the companions in the room, the current selection and layout saving. */
export class CompanionManager {
  constructor(scene, library, storage, accessories) {
    this.scene = scene;
    this.library = library;
    this.accessories = accessories;
    this.storage = storage;
    this.items = [];
    this.selected = null;
    this._listeners = new Set();
  }

  onChange(fn) { this._listeners.add(fn); }
  changed(reason) {
    this.storage?.set('layout', this.serialize());
    for (const fn of this._listeners) fn(reason);
  }

  add(packageId, { position, yaw = 0, pose, style, held, offset, hidden, fine, anchors, spots, extra, move, items, itemsHand, boneGroupsOff, limitsFree } = {}) {
    const companion = this.library.create(packageId, { pose });
    if (style) companion.applyStyle(style, this.accessories);
    if (held || offset || fine || extra || move) companion.setHeld(held, offset, fine, extra, move);
    if (items) companion.setItems(items, itemsHand);
    if (anchors) companion.setAnchors(anchors, spots);
    if (boneGroupsOff) companion.setHiddenGroups(boneGroupsOff);
    if (limitsFree) companion.setFreeJoints(limitsFree);
    if (hidden) companion.setHidden(true);
    if (position) companion.root.position.fromArray(position);
    companion.root.rotation.set(0, yaw, 0);
    this.items.push(companion);
    this.scene.add(companion.root);
    this.select(companion, false);
    this.changed('add');
    return companion;
  }

  remove(companion = this.selected) {
    if (!companion) return;
    this.scene.remove(companion.root);
    companion.dispose();
    this.items = this.items.filter(item => item !== companion);
    if (this.selected === companion) this.select(this.items.at(-1) ?? null, false);
    this.changed('remove');
  }

  /** Replace a companion with the next package, keeping place and pose. */
  swap(companion = this.selected, step = 1) {
    if (!companion || this.library.packages.length < 2) return companion;
    const next = this.library.next(companion.packageId, step);
    const state = companion.serialize();
    const pose = next.poses[state.pose] ? state.pose : undefined;
    const index = this.items.indexOf(companion);
    this.scene.remove(companion.root);
    companion.dispose();
    const replacement = this.library.create(next.id, { pose });
    // Accessories carry over; outfit colours carry over for zones with the same id.
    replacement.applyStyle(state.style, this.accessories);
    if (state.items) replacement.setItems(state.items, true); // items carry over (another model's bones drop off)
    if (state.anchors) replacement.setAnchors(state.anchors);
    replacement.root.position.fromArray(state.position);
    replacement.root.rotation.set(0, state.yaw, 0);
    this.items[index] = replacement;
    this.scene.add(replacement.root);
    this.select(replacement, false);
    this.changed('swap');
    return replacement;
  }

  /** Put accessory `id` in `slot` (null removes it), keeping a chosen colour. */
  equip(companion, slot, id) {
    if (!id) {
      companion.setAccessory(slot, null);
    } else {
      const item = this.accessories.get(id);
      if (!item) return;
      const previous = companion.style.accessories[slot]?.color;
      const color = previous && item.colors.includes(previous) ? previous : item.defaultColor ?? item.colors[0];
      companion.setAccessory(slot, this.accessories.build(id, color), { id, color });
    }
    this.changed('style');
  }

  select(companion, notify = true) {
    if (this.selected === companion) return;
    this.selected?.setSelected(false);
    this.selected = companion;
    companion?.setSelected(true);
    if (notify) this.changed('select');
  }

  update(delta, viewerPosition) {
    for (const item of this.items) item.update(delta, viewerPosition);
  }

  hitTargets() { return this.items.filter(item => !item.hidden).map(item => item.hitProxy); }

  get visibleItems() { return this.items.filter(item => !item.hidden); }

  /** Hide / show a companion in the room. Hiding the selected one selects the next visible one. */
  setHidden(companion, hidden) {
    if (!companion) return;
    companion.setHidden(hidden);
    if (hidden && companion === this.selected) {
      const items = this.items;
      const start = items.indexOf(companion);
      const next = [...items.slice(start + 1), ...items.slice(0, start)].find(item => !item.hidden);
      if (next) this.select(next, false);
    }
    this.changed('hide');
  }

  clear() {
    for (const item of [...this.items]) {
      this.scene.remove(item.root);
      item.dispose();
    }
    this.items = [];
    this.selected = null;
  }

  serialize() {
    return {
      version: 1,
      companions: this.items.map(item => item.serialize()),
      selected: this.items.indexOf(this.selected)
    };
  }

  restore(layout) {
    if (!layout?.companions?.length) return false;
    this.clear();
    for (const entry of layout.companions) {
      if (!this.library.get(entry.packageId)) continue;
      const companion = this.library.create(entry.packageId, { pose: entry.pose });
      if (entry.style) companion.applyStyle(entry.style, this.accessories);
      if (entry.held || entry.offset || entry.fine || entry.extra || entry.move) companion.setHeld(entry.held, entry.offset, entry.fine, entry.extra, entry.move);
      if (entry.items) companion.setItems(entry.items, entry.itemsHand);
      if (entry.anchors) companion.setAnchors(entry.anchors, entry.spots);
      if (entry.boneGroupsOff) companion.setHiddenGroups(entry.boneGroupsOff);
      if (entry.limitsFree) companion.setFreeJoints(entry.limitsFree);
      if (entry.hidden) companion.setHidden(true);
      companion.root.position.fromArray(entry.position ?? [0, 0, -1.5]);
      companion.root.rotation.set(0, entry.yaw ?? 0, 0);
      this.items.push(companion);
      this.scene.add(companion.root);
    }
    this.select(this.items[layout.selected] ?? this.items.at(-1) ?? null, false);
    for (const fn of this._listeners) fn('restore');
    return this.items.length > 0;
  }
}
