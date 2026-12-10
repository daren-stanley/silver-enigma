import * as THREE from 'three';

/**
 * Items put down in the room, not held by anyone: each sits where it was let
 * go (world space, real size) and is moved by gripping the dot in its middle.
 * Let go of one next to a companion's bone and it goes onto that bone; let go
 * of a companion's item far from every bone and it stays in the room.
 * Saved in localStorage (`mr-house:roomItems`) as [{ id, position, quaternion }].
 */
export class RoomItems {
  constructor(scene, library, storage) {
    this.scene = scene;
    this.library = library;
    this.storage = storage;
    this.list = []; // { id, group, object }
    this.group = new THREE.Group();
    this.group.name = 'room-items';
    scene.add(this.group);
  }

  get length() { return this.list.length; }

  /** Put an item in the room with a world matrix (scale is dropped: room items are real size). */
  add(id, matrix, save = true) {
    const group = new THREE.Group();
    group.name = `room-item:${id}`;
    const scale = new THREE.Vector3();
    matrix.decompose(group.position, group.quaternion, scale);
    this.group.add(group);
    const entry = { id, group, object: null };
    this.list.push(entry);
    this.library?.instance(id).then(object => {
      if (!object || !this.list.includes(entry)) return;
      entry.object = object;
      group.add(object);
    });
    if (save) this.save();
    return this.list.length - 1;
  }

  remove(index) {
    const [entry] = this.list.splice(index, 1);
    entry?.group.removeFromParent();
    this.save();
    return entry?.id;
  }

  clear() {
    for (const entry of this.list) entry.group.removeFromParent();
    this.list = [];
    this.save();
  }

  matrix(index, target = new THREE.Matrix4()) {
    const group = this.list[index]?.group;
    if (!group) return null;
    group.updateWorldMatrix(true, false);
    return target.copy(group.matrixWorld);
  }

  setMatrix(index, matrix) {
    const group = this.list[index]?.group;
    if (!group) return;
    matrix.decompose(group.position, group.quaternion, new THREE.Vector3());
  }

  /** The grab dot (item middle) of a room item. */
  handleWorld(index, target = new THREE.Vector3()) {
    const entry = this.list[index];
    if (!entry?.object) return null;
    entry.object.updateWorldMatrix(true, false);
    return entry.object.getWorldPosition(target);
  }

  /** The room item whose grab dot is within reach: { index, distance }, nearest. */
  near(point, reach) {
    let best = null;
    const p = new THREE.Vector3();
    this.list.forEach((entry, index) => {
      if (!this.handleWorld(index, p)) return;
      const distance = p.distanceTo(point);
      if (distance <= reach && (!best || distance < best.distance)) best = { index, distance };
    });
    return best;
  }

  name(index) { return this.library?.name(this.list[index]?.id) ?? 'item'; }

  serialize() {
    const round = v => +v.toFixed(4);
    return this.list.map(({ id, group }) => ({ id, position: group.position.toArray().map(round), quaternion: group.quaternion.toArray().map(round) }));
  }

  save() { this.storage?.set('roomItems', this.serialize()); }

  restore(list) {
    for (const entry of this.list) entry.group.removeFromParent();
    this.list = [];
    for (const { id, position, quaternion } of list ?? []) {
      if (!this.library?.get(id)) continue;
      const matrix = new THREE.Matrix4().compose(new THREE.Vector3().fromArray(position), new THREE.Quaternion().fromArray(quaternion), new THREE.Vector3(1, 1, 1));
      this.add(id, matrix, false);
    }
  }
}
