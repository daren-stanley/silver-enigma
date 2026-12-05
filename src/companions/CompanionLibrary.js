import { companionTypes } from './types/index.js';

/** Loads companion packages listed in public/companions/registry.json. */
export class CompanionLibrary {
  constructor(baseUrl) {
    this.baseUrl = new URL(baseUrl, window.location.href);
    this.packages = [];
  }

  async load() {
    const registryUrl = new URL('registry.json', this.baseUrl);
    const registry = await fetchJson(registryUrl);
    const results = await Promise.allSettled(registry.companions.map(id => this._loadPackage(id)));
    this.errors = [];
    for (const [i, result] of results.entries()) {
      if (result.status === 'fulfilled') this.packages.push(result.value);
      else this.errors.push(`${registry.companions[i]}: ${result.reason.message}`);
    }
    if (this.errors.length) console.warn('[companions] skipped:', this.errors.join(' | '));
    if (!this.packages.length) throw new Error(`No companion packages could be loaded. ${this.errors.join('; ')}`);
    return this.packages;
  }

  async _loadPackage(id) {
    const folder = new URL(`${id}/`, this.baseUrl);
    const manifest = await fetchJson(new URL('manifest.json', folder));
    if (!companionTypes[manifest.runtime]) throw new Error(`unknown runtime "${manifest.runtime}"`);
    let poses = {};
    let order = [];
    if (manifest.poseLibrary) {
      const library = await fetchJson(new URL(manifest.poseLibrary, folder));
      poses = { ...library.poses };
      order = library.order ?? Object.keys(library.poses);
    }
    Object.assign(poses, manifest.poses ?? {});
    for (const key of Object.keys(manifest.poses ?? {})) if (!order.includes(key)) order.push(key);
    const poseOrder = (manifest.poseOrder ?? order).filter(key => poses[key]);
    if (!poseOrder.length) throw new Error('package defines no poses');
    const pkg = { id: manifest.id ?? id, folder: folder.href, manifest, poses, poseOrder };
    await companionTypes[manifest.runtime].preload?.(pkg);
    return pkg;
  }

  get(id) { return this.packages.find(pkg => pkg.id === id); }

  next(id, step = 1) {
    const index = this.packages.findIndex(pkg => pkg.id === id);
    return this.packages[(index + step + this.packages.length) % this.packages.length];
  }

  create(id, options) {
    const pkg = this.get(id);
    if (!pkg) throw new Error(`Companion package not loaded: ${id}`);
    const Type = companionTypes[pkg.manifest.runtime];
    return new Type(pkg, options);
  }
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} loading ${url.pathname ?? url}`);
  return response.json();
}
