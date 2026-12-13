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
    this.active = () => true; // main.js: only in MR (sounds stay quiet on the 2D page)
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

  /**
   * Give a pose a sound file (.mp3, .wav, .ogg, .m4a… anything this browser can decode). The file is decoded
   * first: one that isn't sound, or can't be played here, is refused (throws) and the pose keeps its old sound.
   */
  async attach(key, file) {
    if (!this.poses.has(key) || !file) return;
    let buffer;
    try {
      buffer = await this._context().decodeAudioData(await file.arrayBuffer());
    } catch {
      throw new Error(`"${file.name}" isn't a sound this browser can play. Use an .mp3, .wav, .ogg or .m4a file.`);
    }
    this.files.set(key, file);
    this.buffers.set(key, Promise.resolve(buffer));
    this.poses.setSound(key, file.name);
    if (SoundStore.available) await SoundStore.put({ id: key, name: file.name, file });
    this.resume();
  }

  async detach(key) {
    this.files.delete(key);
    this.buffers.delete(key);
    if (this.poses.has(key)) this.poses.setSound(key, null);
    if (SoundStore.available) await SoundStore.remove(key);
  }

  /** Sounds already on this device (any pose's), one per file name: [{ name, file }], for the in-headset picker. */
  library() {
    const byName = new Map();
    for (const file of this.files.values()) if (!byName.has(file.name)) byName.set(file.name, file);
    return [...byName].map(([name, file]) => ({ name, file })).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Give a pose a sound already on this device (by file name). */
  async attachByName(key, name) {
    const found = this.library().find(sound => sound.name === name);
    if (found) await this.attach(key, found.file);
  }

  get canRecord() { return !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined'; }
  get recording() { return !!this._recorder; }
  /** Seconds recorded so far (0 when not recording). */
  get recordedFor() { return this._recorder ? (performance.now() - this._recordStart) / 1000 : 0; }

  /**
   * Record from the headset microphone (asks for permission the first time).
   * Stops by itself after `limit` seconds; `stopRecording()` stops sooner.
   * Resolves with the recording as a File, given to pose `key`.
   */
  async startRecording(key, limit = 15) {
    if (this._recorder || !this.canRecord) return null;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find(t => MediaRecorder.isTypeSupported?.(t)) ?? '';
    const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const chunks = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    this._recorder = recorder;
    this._recordStart = performance.now();
    this._recordTimer = setTimeout(() => this.stopRecording(), limit * 1000);
    const done = new Promise(resolve => {
      recorder.onstop = async () => {
        stream.getTracks().forEach(track => track.stop());
        clearTimeout(this._recordTimer);
        this._recorder = null;
        const mime = recorder.mimeType || 'audio/webm';
        const stamp = new Date().toTimeString().slice(0, 8).replaceAll(':', '-');
        const file = new File(chunks, `Recording ${stamp}.${mime.includes('mp4') ? 'm4a' : 'webm'}`, { type: mime });
        if (file.size) await this.attach(key, file);
        resolve(file.size ? file : null);
        this.onRecordingDone?.(file.size ? file : null);
      };
    });
    recorder.start(250);
    this._done = done;
    return done;
  }

  stopRecording() {
    if (this._recorder?.state === 'recording') this._recorder.stop();
    return this._done;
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
      if (!companion.hidden && !this.muted && this.active() && this.files.has(now.key)) this.play(companion, now.key);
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
