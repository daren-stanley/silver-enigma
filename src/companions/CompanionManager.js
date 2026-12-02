export class CompanionManager {
  constructor(scene) { this.scene = scene; this.items = new Map(); }
  add(companion) {
    if (this.items.has(companion.id)) throw new Error(`Companion already loaded: ${companion.id}`);
    this.items.set(companion.id, companion);
    this.scene.add(companion.root);
  }
  remove(id) {
    const item = this.items.get(id);
    if (!item) return;
    this.scene.remove(item.root);
    item.dispose?.();
    this.items.delete(id);
  }
  get(id) { return this.items.get(id); }
}