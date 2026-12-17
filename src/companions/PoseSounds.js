import * as THREE from 'three';
import { SoundStore } from '../persistence/LocalModelStore.js';

const LIB = 'lib:'; // SoundStore ids of library sounds ("lib:<name>")

/**
 * The sound library, and the sounds that play with saved poses and animations.
 *
 * Library: every sound you add (a file, or a microphone recording) lives here
 * by name, on this device (IndexedDB). Add, test, rename and delete them on
 * the 2D page ("Sound library") or pick / test them in the headset.
 *
 * Use: a pose or animation can have one sound (pose.sound = library name): a
 * still pose plays it once when a companion takes it, an animation each time
 * it loops back to the first keyframe. An animation's keyframes can have one
 * each too (frame.sound): it plays when the animation reaches that keyframe.
 * Sounds come from the companion's head (positional audio), so with several
 * companions you hear who is "speaking". Poses only remember the sound's name,
 * so they still save in localStorage.
 */
export class PoseSounds {
  constructor({ camera, companions, poses }) {
    this.camera = camera;
    this.companions = companions;
    this.poses = poses;
    this.lib = new Map();     // sound name -> File
    this.buffers = new Map(); // sound name -> Promise<AudioBuffer>
    this.listener = null;     // made on first use (it starts an AudioContext)
    this.muted = false;
    this.active = () => true; // main.js: only in MR (sounds stay quiet on the 2D page)
    this.plays = 0;           // how many times a sound started (tests)
    this.tests = 0;           // how many times a library sound was test-played
    this.onChange = () => {}; // the library changed (2D page redraws)
    this._state = new WeakMap();   // companion -> { key, start, cycle }
    this._arrived = new WeakMap(); // companion -> "start:cycle:index" of the keyframe last reached
    this._audio = new WeakMap();   // companion -> PositionalAudio
  }

  async load() {
    if (!SoundStore.available) return;
    try {
      const old = [];
      for (const record of await SoundStore.all()) {
        if (record.id.startsWith(LIB)) this.lib.set(record.name, record.file);
        else old.push(record); // saved before the library existed: one file per pose
      }
      for (const record of old) {
        if (this.poses.has(record.id) && !this.lib.has(record.name)) {
          this.lib.set(record.name, record.file);
          await SoundStore.put({ id: LIB + record.name, name: record.name, file: record.file });
        }
        SoundStore.remove(record.id);
      }
      this.onChange();
    } catch (error) {
      console.warn('Sounds could not be loaded:', error);
    }
  }

  /** Does this pose's sound file exist in the library? */
  has(key) { return this.lib.has(this.poses.poses[key]?.sound); }

  // ------------------------------------------------------------- library --
  /** Every sound in the library, by name: [{ name, file }]. */
  library() {
    return [...this.lib].map(([name, file]) => ({ name, file })).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** { poses, keyframes }: how many saved poses / animations and keyframes use a sound. */
  uses(name) { return this.poses.soundUses?.(name) ?? { poses: 0, keyframes: 0 }; }

  _unique(name) {
    name = (name ?? '').trim().slice(0, 60) || 'Sound';
    if (!this.lib.has(name)) return name;
    const dot = name.lastIndexOf('.');
    const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    for (let n = 2; ; n++) if (!this.lib.has(`${base} ${n}${ext}`)) return `${base} ${n}${ext}`;
  }

  /**
   * Add a sound file (.mp3, .wav, .ogg, .m4a… anything this browser can decode) to the library; returns its name.
   * It is decoded first: one that isn't sound, or can't be played here, is refused (throws). The same file added
   * twice is kept once; another file with the same name gets "name 2".
   */
  async add(file, name) {
    if (!file) return null;
    name = (name ?? file.name ?? '').trim();
    let buffer;
    try {
      buffer = await this._context().decodeAudioData(await file.arrayBuffer());
    } catch {
      throw new Error(`"${file.name}" isn't a sound this browser can play. Use an .mp3, .wav, .ogg or .m4a file.`);
    }
    const same = this.lib.get(name);
    if (same && same.size === file.size && same.type === file.type) return name;
    name = this._unique(name);
    const kept = name === file.name && file instanceof File ? file : new File([file], name, { type: file.type });
    this.lib.set(name, kept);
    this.buffers.set(name, Promise.resolve(buffer));
    if (SoundStore.available) await SoundStore.put({ id: LIB + name, name, file: kept });
    this.resume();
    this.onChange();
    return name;
  }

  /** Rename a library sound; poses and keyframes that use it follow. Returns the name it got ('' name keeps the old one). */
  async rename(name, to) {
    const file = this.lib.get(name);
    to = (to ?? '').trim().slice(0, 60);
    if (!file || !to || to === name) return name;
    to = this._unique(to);
    const renamed = new File([file], to, { type: file.type });
    this.lib.delete(name);
    this.lib.set(to, renamed);
    if (this.buffers.has(name)) { this.buffers.set(to, this.buffers.get(name)); this.buffers.delete(name); }
    if (SoundStore.available) {
      await SoundStore.put({ id: LIB + to, name: to, file: renamed });
      await SoundStore.remove(LIB + name);
    }
    this.poses.replaceSound?.(name, to);
    this.onChange();
    return to;
  }

  /** Delete a library sound; poses and keyframes that used it have no sound. */
  async remove(name) {
    if (!this.lib.has(name)) return;
    if (this._testing?.name === name) this.stopTest();
    this.lib.delete(name);
    this.buffers.delete(name);
    this.poses.replaceSound?.(name, null);
    if (SoundStore.available) await SoundStore.remove(LIB + name);
    this.onChange();
  }

  /** How long a library sound lasts (seconds), or 0 when it can't be decoded. */
  async duration(name) {
    try { return (await this._bufferByName(name))?.duration ?? 0; } catch { return 0; }
  }

  // ---------------------------------------------------------------- test --
  /** Play a library sound straight to the ears (no companion, works on the 2D page too). Playing it again stops it. */
  async test(name) {
    const wasPlaying = this._testing?.name === name;
    this.stopTest();
    if (wasPlaying) return;
    const decoded = this._bufferByName(name);
    if (!decoded) return;
    this.resume();
    const buffer = await decoded.catch(() => null);
    if (!buffer) return;
    const context = this._context();
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    this._testing = { name, source };
    this.tests++;
    source.onended = () => {
      if (this._testing?.source === source) { this._testing = null; this.onChange(); this.onTestEnd?.(); }
    };
    source.start();
    this.onChange();
  }

  stopTest() {
    const testing = this._testing;
    if (!testing) return;
    this._testing = null;
    try { testing.source.onended = null; testing.source.stop(); } catch { /* already over */ }
    this.onChange();
    this.onTestEnd?.();
  }

  /** Name of the sound being test-played, or null. */
  get testing() { return this._testing?.name ?? null; }

  // ------------------------------------------------------------ with poses --
  /** Give a pose / animation a sound: a file (it joins the library) — decoded first, refused if it isn't sound. */
  async attach(key, file) {
    if (!this.poses.has(key) || !file) return;
    const name = await this.add(file);
    this.poses.setSound(key, name);
  }

  async detach(key) {
    if (this.poses.has(key)) this.poses.setSound(key, null);
  }

  /** Give a pose a sound already in the library (by name). */
  async attachByName(key, name) {
    if (this.lib.has(name) && this.poses.has(key)) this.poses.setSound(key, name);
  }

  get canRecord() { return !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined'; }
  get recording() { return !!this._recorder; }
  /** Seconds recorded so far (0 when not recording). */
  get recordedFor() { return this._recorder ? (performance.now() - this._recordStart) / 1000 : 0; }

  /**
   * Record from the microphone (asks for permission the first time).
   * Stops by itself after `limit` seconds; `stopRecording()` stops sooner.
   * The recording joins the library ("Recording hh-mm-ss"); with a pose `key` it is given to that pose as well.
   * Resolves with the recording as a File.
   */
  async startRecording(key = null, limit = 15) {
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
        let kept = null;
        if (file.size) {
          try {
            const name = await this.add(file);
            if (key) await this.attachByName(key, name);
            kept = this.lib.get(name);
          } catch (error) { console.warn('The recording could not be kept:', error); }
        }
        resolve(kept);
        this.onRecordingDone?.(kept);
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

  _bufferByName(name) {
    if (!this.buffers.has(name)) {
      const file = this.lib.get(name);
      if (!file) return null;
      const context = this._context();
      this.buffers.set(name, file.arrayBuffer().then(bytes => context.decodeAudioData(bytes)));
    }
    return this.buffers.get(name);
  }

  /** The decoded sound of a saved pose / animation (by pose key). */
  _buffer(key) {
    const name = this.poses.poses[key]?.sound;
    return name ? this._bufferByName(name) : null;
  }

  /** Per frame: start a sound when a companion takes a pose, an animation loops, or it reaches a keyframe with a sound. */
  update() {
    for (const companion of this.companions.items) {
      const now = { key: companion.poseKey, start: companion.poseStartedAt, cycle: companion.poseCycle };
      const last = this._state.get(companion);
      this._state.set(companion, now);
      this._updateKeyframes(companion);
      if (!last || companion._preview) continue; // first sight (page load): stay quiet
      if (last.key === now.key && last.start === now.start && last.cycle === now.cycle) continue;
      if (last.key !== now.key || last.start !== now.start) this.stop(companion); // new pose: cut the old sound
      if (!companion.hidden && !this.muted && this.active() && this.has(now.key)) this.play(companion, now.key);
    }
  }

  /** Keyframe sounds (also while the animation being made plays as a preview). */
  _updateKeyframes(companion) {
    const frames = companion.pose?.frames;
    if (!frames?.some(frame => frame.sound)) { this._arrived.delete(companion); return; }
    const at = companion.frameArrival?.();
    const id = at && at.index >= 0 ? `${companion.poseStartedAt}:${at.cycle}:${at.index}` : null;
    const last = this._arrived.get(companion);
    this._arrived.set(companion, id);
    if (!id || id === last || last === undefined) return; // not at one / same one / first sight (page load)
    const name = frames[at.index]?.sound;
    if (!name || companion.hidden || this.muted || !this.active() || !this.lib.has(name)) return;
    const start = companion.poseStartedAt;
    this._playName(companion, name, () => companion.poseStartedAt === start);
  }

  play(companion, key) {
    const name = this.poses.poses[key]?.sound;
    if (name) this._playName(companion, name, () => companion.poseKey === key);
  }

  _playName(companion, name, stillValid) {
    const buffer = this._bufferByName(name);
    if (!buffer) return;
    this.plays++;
    buffer.then(decoded => {
      if (!stillValid() || !this.companions.items.includes(companion)) return;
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
      console.warn(`The sound "${name}" can't be played:`, error);
      this.buffers.delete(name);
    });
  }

  stop(companion) {
    const audio = this._audio.get(companion);
    if (audio?.isPlaying) audio.stop();
  }
}
