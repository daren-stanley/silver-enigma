/** Owns the companions in the room, the current selection and layout saving. */
export class CompanionManager {
  constructor(scene, library, storage) {
    this.scene = scene;
    this.library = library;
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

  add(packageId, { position, yaw = 0, pose } = {}) {
    const companion = this.library.create(packageId, { pose });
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
    replacement.root.position.fromArray(state.position);
    replacement.root.rotation.set(0, state.yaw, 0);
    this.items[index] = replacement;
    this.scene.add(replacement.root);
    this.select(replacement, false);
    this.changed('swap');
    return replacement;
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

  hitTargets() { return this.items.map(item => item.hitProxy); }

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
