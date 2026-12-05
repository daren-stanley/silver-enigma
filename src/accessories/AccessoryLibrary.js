import { buildRibbon } from './ribbons.js';

/** Builders keyed by accessory "type". Add a new kind of accessory here once. */
const builders = {
  ribbon: buildRibbon
};

/**
 * Loads accessories listed in public/accessories/registry.json. Each one is
 * a folder with accessory.json: which slot it goes in (head, neck, back,
 * lHand, rHand), its type and style, and its colour swatches.
 */
export class AccessoryLibrary {
  constructor(baseUrl) {
    this.baseUrl = new URL(baseUrl, window.location.href);
    this.items = [];
    this.errors = [];
  }

  async load() {
    let registry;
    try {
      const response = await fetch(new URL('registry.json', this.baseUrl));
      if (!response.ok) return this.items; // accessories are optional
      registry = await response.json();
    } catch { return this.items; }
    const results = await Promise.allSettled((registry.accessories ?? []).map(async id => {
      const response = await fetch(new URL(`${id}/accessory.json`, this.baseUrl));
      if (!response.ok) throw new Error(`${response.status} loading ${id}/accessory.json`);
      const def = await response.json();
      if (!builders[def.type]) throw new Error(`unknown accessory type "${def.type}"`);
      return { ...def, id: def.id ?? id, slot: def.slot ?? 'head', colors: def.colors ?? [] };
    }));
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') this.items.push(result.value);
      else this.errors.push(`${registry.accessories[i]}: ${result.reason.message}`);
    });
    if (this.errors.length) console.warn('[accessories] skipped:', this.errors.join(' | '));
    return this.items;
  }

  get(id) { return this.items.find(item => item.id === id); }
  slots() { return [...new Set(this.items.map(item => item.slot))]; }
  forSlot(slot) { return this.items.filter(item => item.slot === slot); }

  build(id, color) {
    const def = this.get(id);
    if (!def) return null;
    const object = builders[def.type](def, color ?? def.defaultColor ?? def.colors[0] ?? '#e11d48');
    object.name = `accessory:${id}`;
    object.userData.accessory = def;
    return object;
  }
}
