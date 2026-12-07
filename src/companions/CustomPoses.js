/**
 * Poses the user made by hand and saved ("Save pose" in the Poses menu).
 *
 * They are stored on this device (localStorage "mr-house:poses") and added to
 * every companion package, including ones loaded later from My models. Poses
 * are angles of the shared driver skeleton, so a pose made on one companion
 * fits all of them.
 */
export class CustomPoses {
  constructor(storage, library) {
    this.storage = storage;
    this.library = library;
    const saved = storage?.get('poses');
    this.order = Array.isArray(saved?.order) ? saved.order.filter(key => saved.poses?.[key]) : [];
    this.poses = saved?.poses ?? {};
    library.extraPoses = this; // packages built from now on get them too
    for (const pkg of library.packages) this.applyTo(pkg);
  }

  has(key) { return !!this.poses[key]; }

  applyTo(pkg) {
    for (const key of this.order) {
      pkg.poses[key] = this.poses[key];
      if (!pkg.poseOrder.includes(key)) pkg.poseOrder.push(key);
    }
  }

  /** Save a pose; returns its key. */
  add(pose) {
    const name = pose.frames ? 'My animation' : 'My pose';
    const labels = new Set(this.order.map(key => this.poses[key].label));
    let n = 1;
    while (labels.has(`${name} ${n}`)) n++;
    const key = `my-${Date.now().toString(36)}`;
    this.poses[key] = { ...pose, label: pose.label ?? `${name} ${n}` };
    this.order.push(key);
    this._save();
    for (const pkg of this.library.packages) this.applyTo(pkg);
    return key;
  }

  remove(key) {
    if (!this.poses[key]) return;
    delete this.poses[key];
    this.order = this.order.filter(k => k !== key);
    this._save();
    for (const pkg of this.library.packages) {
      delete pkg.poses[key];
      const index = pkg.poseOrder.indexOf(key);
      if (index >= 0) pkg.poseOrder.splice(index, 1); // in place: companions share this array
    }
  }

  _save() {
    this.storage?.set('poses', { version: 1, order: this.order, poses: this.poses });
  }
}
