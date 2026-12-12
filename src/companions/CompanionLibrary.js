import { companionTypes } from './types/index.js';

/** Loads companion packages listed in public/companions/registry.json. */
export class CompanionLibrary {
  constructor(baseUrl) {
    this.baseUrl = new URL(baseUrl, window.location.href);
    this.packages = [];
    // My models known but not loaded this session (id -> { id, name, record, loading }):
    // big models take a while to unpack, so only the ones you pick get loaded.
    this.pending = new Map();
  }

  /** List a My models record without loading it (loadPending loads it). */
  addPending(record) {
    const id = `local-${record.id}`;
    if (!this.get(id)) this.pending.set(id, { id, name: record.name, record, loading: null });
    return id;
  }

  /** Load a pending My model (once, even if asked twice); resolves to its package. */
  loadPending(id) {
    const entry = this.pending.get(id);
    if (!entry) return Promise.resolve(this.get(id));
    entry.loading ??= this.addLocal(entry.record).then(pkg => {
      this.pending.delete(id);
      this.onLoaded?.(pkg);
      return pkg;
    }).finally(() => { entry.loading = null; });
    return entry.loading;
  }

  /** Free a loaded My model again (it stays listed, ready to load). */
  unload(id, record) {
    if (!this.get(id)) return;
    this.removePackage(id);
    this.addPending(record);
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
    return this._buildPackage(manifest, folder, id);
  }

  /**
   * Add a model from this device ("My models"). Its files are blob URLs, so
   * it uses the shared pose library and the default outfit zones.
   */
  async addLocal(record) {
    const id = `local-${record.id}`;
    const started = performance.now();
    this.removePackage(id);
    const manifest = {
      id,
      name: record.name,
      runtime: 'glb-humanoid',
      model: URL.createObjectURL(record.model),
      poseLibrary: '../poses/humanoid.json',
      defaultPose: 'stand',
      behaviours: { lookAtUser: true, headYawLimit: 70, headPitchLimit: 35, breathing: true },
      local: true
    };
    if (record.bones) manifest.bones = { ...record.bones }; // hand mapping from the bone form
    if (record.entry) manifest.entry = record.entry; // which model of a multi-model MMD zip
    if (record.parts) manifest.parts = record.parts; // body / hidden / clothes tags set in the Parts view
    if (record.mask) {
      const mask = URL.createObjectURL(record.mask);
      manifest.outfit = {
        material: 'auto',
        zones: [
          { id: 'top', label: 'Top', mask, channel: 'r' },
          { id: 'skirt', label: 'Skirt', mask, channel: 'g' },
          { id: 'socks', label: 'Socks', mask, channel: 'b' }
        ]
      };
    }
    // Pose library paths resolve as if the model sat in companions/local/.
    const pkg = await this._buildPackage(manifest, new URL('local/', this.baseUrl), id);
    pkg.loadMs = Math.round(performance.now() - started); // shown on its card; remembered for next time
    this.onLoadTime?.(id, pkg.loadMs);
    this.packages.push(pkg);
    this.pending.delete(id);
    return pkg;
  }

  removePackage(id) {
    const pkg = this.get(id);
    if (!pkg) return;
    this.packages = this.packages.filter(item => item !== pkg);
    if (pkg.manifest.local) {
      URL.revokeObjectURL(pkg.manifest.model);
      const mask = pkg.manifest.outfit?.zones?.[0]?.mask;
      if (mask) URL.revokeObjectURL(mask);
    }
  }

  async _buildPackage(manifest, folder, id) {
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
    this.extraPoses?.applyTo(pkg); // the user's saved poses (CustomPoses)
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
