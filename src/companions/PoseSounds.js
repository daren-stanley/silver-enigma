import * as THREE from 'three';
import { SoundStore } from '../persistence/LocalModelStore.js';

/**
 * Sounds attached to saved poses and animations ("Sound…" in My poses on the
 * 2D page). A still pose plays its sound once when a companion takes it; an
 * animation plays it each time it loops back to the first keyframe. The sound
 * comes from the companion's head (positional audio), so with several
 * companions you hear who is "speaking".
 *
 * Files stay in IndexedDB on this device; the pose itself only remembers the
 * file name (pose.sound), so poses still save in localStorage.
 */
export class PoseSounds {
  constructor({ camera, companions, poses }) {
    this.camera = camera;
    this.companions = companions;
    this.poses = poses;
    this.files = new Map();   // pose key -> Blob
    this.buffers = new Map(); // pose key -> Promise<AudioBuffer>
    this.listener = null;     // made on first use (it starts an AudioContext)
    this.muted = false;
    this.plays = 0;           // how many times a sound started (tests)
    this._state = new WeakMap(); // companion -> { key, start, cycle }
    this._audio = new WeakMap(); // companion -> PositionalAudio
  }

  async load() {
    if (!SoundStore.available) return;
    try {
      for (const record of await SoundStore.all()) {
        if (this.poses.has(record.id)) this.files.set(record.id, record.file);
        else SoundStore.remove(record.id); // its pose was deleted
      }
    } catch (error) {
      console.warn('Pose sounds could not be loaded:', error);
    }
  }

  has(key) { return this.files.has(key); }

  async attach(key, file) {
    if (!this.poses.has(key) || !file) return;
    this.files.set(key, file);
    this.buffers.delete(key);
    this.poses.setSound(key, file.name);
    if (SoundStore.available) await SoundStore.put({ id: key, name: file.name, file });
    this.resume();
    this._buffer(key)?.catch(() => {}); // decode now, so a bad file shows up straight away
  }

  async detach(key) {
    this.files.delete(key);
    this.buffers.delete(key);
    if (this.poses.has(key)) this.poses.setSound(key, null);
    if (SoundStore.available) await SoundStore.remove(key);
  }

  /** Call from a click / Enter MR: browsers only start audio after a user gesture. */
  resume() {
    this._context()?.resume?.().catch(() => {});
  }

  _context() {
    if (!this.listener) {
      this.listener = new THREE.AudioListener();
      this.camera.add(this.listener);
    }
    return this.listener.context;
  }

  _buffer(key) {
    if (!this.buffers.has(key)) {
      const file = this.files.get(key);
      if (!file) return null;
      const context = this._context();
      this.buffers.set(key, file.arrayBuffer().then(bytes => context.decodeAudioData(bytes)));
    }
    return this.buffers.get(key);
  }

  /** Per frame: start a sound when a companion takes a pose, or an animation loops. */
  update() {
    for (const companion of this.companions.items) {
      const now = { key: companion.poseKey, start: companion.poseStartedAt, cycle: companion.poseCycle };
      const last = this._state.get(companion);
      this._state.set(companion, now);
      if (!last || companion._preview) continue; // first sight (page load): stay quiet
      if (last.key === now.key && last.start === now.start && last.cycle === now.cycle) continue;
      if (last.key !== now.key || last.start !== now.start) this.stop(companion); // new pose: cut the old sound
      if (!companion.hidden && !this.muted && this.files.has(now.key)) this.play(companion, now.key);
    }
  }

  play(companion, key) {
    const buffer = this._buffer(key);
    if (!buffer) return;
    this.plays++;
    buffer.then(decoded => {
      if (companion.poseKey !== key || !this.companions.items.includes(companion)) return;
      let audio = this._audio.get(companion);
      if (!audio) {
        audio = new THREE.PositionalAudio(this.listener);
        audio.setRefDistance(1.2);
        companion.root.add(audio);
        this._audio.set(companion, audio);
      }
      // From the head.
      const head = companion.grabJointWorld?.('head');
      if (head) audio.position.copy(companion.root.worldToLocal(head));
      if (audio.isPlaying) audio.stop();
      audio.setBuffer(decoded);
      audio.play();
    }).catch(error => {
      console.warn(`The sound for "${this.poses.poses[key]?.label}" can't be played:`, error);
      this.buffers.delete(key);
    });
  }

  stop(companion) {
    const audio = this._audio.get(companion);
    if (audio?.isPlaying) audio.stop();
  }
}
