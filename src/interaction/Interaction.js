import * as THREE from 'three';
import { ItemRig, SPOTS, TRACK, spotLabel } from '../items/ItemRig.js';
import { GhostSkeletons } from '../ui/GhostSkeletons.js';
import { WireframeHumanoid } from '../companions/types/WireframeHumanoid.js';

const MAX_COMPANIONS = 6;
const SEAT_MIN = 0.25;   // metres: surfaces in this band count as seats
const SEAT_MAX = 0.85;
const FLOOR_SNAP = 0.12;
const LIMB_REACH = 0.14;     // metres from the controller to a joint to grab it directly
const LIMB_RAY_REACH = 0.1;  // metres from the ray hit to a joint to grab it from afar
const SHOW_JOINTS = 0.5;     // metres: joint dots show when a controller is this close to a body
const FINE_REACH = 0.045;    // metres from the controller to a fingertip / chin / eye dot (fine mode)
const EXTRA_REACH = 0.04;    // metres from the controller to an extra bone's dot ("All" mode)
const EXTRA_SHOW = 0.3;      // metres: "All" mode shows the small dots this close to a controller
const ITEM_REACH = 0.04;     // metres from the controller to a held item to grip it
const DROP_REACH = 0.15;     // metres: an item let go this close to a spot / bone goes there
const SWITCH_MARGIN = 0.05;  // metres another spot must be nearer than the item's own to take it
const MOVE_REACH = 0.05;     // metres from the controller to a movable bone's dot (Animate → Move bones)
const VIEW_REF = 1.0;        // metres: joint dots are their set size at this distance from your eyes, and look the same size at any other
const MOVE_COLORS = { x: new THREE.Color('#f87171'), y: new THREE.Color('#4ade80'), z: new THREE.Color('#60a5fa') };
const LINK_REACH = 0.5;      // metres: bones a held item can be linked to with the stick (up / down)
const cloneItems = items => Object.fromEntries(Object.entries(items ?? {}).filter(([, e]) => e?.id).map(([spot, e]) => [spot, structuredClone(e)]));
const noItems = ({ items, ...frame }) => frame;
const UNDO_STEPS = 30;
const EDIT_TABS = ['poses', 'animate', 'hands', 'items', 'bones']; // menu open on one of these = edit mode

/**
 * Turns controller input into companion actions.
 *
 *   Trigger / pinch   aim at a surface: move the selected companion there
 *                     aim at a companion: select it (again: next pose)
 *   Grip (hold)       near a joint (or aiming at one): move it like you'd move a
 *                     person — hand/foot (the arm/leg follows; turn the
 *                     controller to turn the hand), elbow, knee, head, chest.
 *                     It stays where you let go until the pose changes;
 *                     "Save pose" in the Poses menu keeps it for every companion.
 *                     Anywhere else on a companion: carry it;
 *                     thumbstick up/down pushes/pulls, left/right turns it
 *   Thumbstick L/R    turn the selected companion
 *   Thumbstick U/D    (fine / All joints) step through dots close together
 *   A / B             next / previous pose (right controller)
 *   X / Y             next / previous companion (left controller)
 *   Edit mode (menu open on Poses, Animate, Hands or Items):
 *     X               undo the last move (joint, item, carry, anchor)
 *     Y               joint dots: on → fine → all → off
 *     Left trigger    anchor / un-anchor the joint held or last moved
 *   Left stick click  show / hide the wrist panel
 *   Right stick click turn the selected companion to face you
 */
const DOT_RADIUS = 0.016; // joint dots (m)
/** Controller vibration (where the browser supports it). */
const pulse = (hand, intensity, ms) => {
  try { hand.source?.gamepad?.hapticActuators?.[0]?.pulse?.(intensity, ms); } catch { /* no haptics */ }
};
export class Interaction {
  constructor({ runtime, input, companions, library, hud, report, poses }) {
    this.runtime = runtime;
    this.customPoses = poses;
    this.input = input;
    this.companions = companions;
    this.library = library;
    this.hud = hud;
    this.report = report;
    this.grabs = new Map(); // hand -> grab state
    this.showJoints = true;
    this.fine = false; // fine mode: grab fingers, chin, eyes of the selected companion instead of limbs
    this.all = false;  // "All" mode: limbs + fingers / chin / eyes + every other bone (hair, skirt…) of the selected companion
    this.anim = { frames: [], index: -1, playing: false }; // animation being made (Animate tab)
    this.trackLinking = false; // Animate → Item track → Link joints: the trigger on a joint dot links / unlinks it
    this.moveBones = false; // Animate → Move bones: only bones unlocked for moving show; grip slides them along their lines
    this.ghosts = 'both';   // keyframe ghosts: 'both' (before + after) / 'prev' / 'off'
    this._ghostCache = new WeakMap(); // keyframe -> { companion, points }
    this.undoStack = [];    // states before each move by hand (X in edit mode)
    this.lastJoint = null;  // { companion, joint } last gripped: the left trigger anchors it in edit mode
    this.roomItems = null;  // RoomItems (set by the app): items put down in the room
    this.sounds = null;     // PoseSounds (set by the app): ♪ in the Poses menu
    this.menu = null;       // FloatingMenu (set by the app): edit mode = open on an EDIT_TABS tab
    this._dirty = false;
    this._sinceSave = 0;

    input.raycastTargets = () => companions.hitTargets();
    this._buildJointMarkers();
    input.on('press', (hand, button) => this.press(hand, button));
    input.on('release', (hand, button) => this.release(hand, button));
  }

  press(hand, button) {
    if (hand.ui) {
      // The ray is on a menu: the trigger clicks it; grip does nothing; A/B/X/Y and the stick work as usual.
      if (button === 'trigger') hand.ui.panel.click(hand.ui.id);
      if (button === 'trigger' || button === 'grip') return;
    }
    if (!this.input.acceptsWorld(hand)) return; // hand gestures off: pinches only work on menus
    const left = hand.handedness === 'left';
    const editing = left && this.editing;
    switch (button) {
      // Left trigger: anchor the highlighted joint (yellow dot), else in edit mode the one last moved; else it places.
      case 'trigger':
        if (this.trackLinking && this.anim.track && !this.grabs.get(hand)?.joint) {
          const pick = this._highlighted();
          if (pick) return this.toggleTrackLink(pick.companion, pick.joint);
        }
        return left && !this.grabs.get(hand)?.joint && (editing || this._highlighted()) ? this.anchorSelected() : this.trigger(hand);
      case 'grip': return this.startGrab(hand);
      // Left X / Y: next / previous companion (edit mode: undo / joint dots). Right A / B: next / previous pose.
      case 'primary': return editing ? this.undo() : left ? this.selectStep(1) : this.cyclePose(1);
      case 'secondary': return editing ? this.cycleJoints() : left ? this.selectStep(-1) : this.cyclePose(-1);
      case 'stick': return left ? this.hud?.toggle() : this.faceMe();
    }
  }

  release(hand, button) {
    if (button === 'grip') this.endGrab(hand);
  }

  /** Edit mode: the full menu is open on Poses, Animate, Hands or Items. */
  get editing() { return !!this.menu?.visible && EDIT_TABS.includes(this.menu.tab) && !this.menu.keyboard; }

  _redrawMenu() { if (this.menu?.visible) this.menu.redraw(); }

  // --------------------------------------------------------------- sounds --
  /** In-headset ♪ for the selected companion's ★ / ▶ pose: a sound already on this device, or none. */
  async setPoseSound(name) {
    const companion = this.companions.selected;
    const key = companion?.poseKey;
    if (!this.sounds || !companion?.pose?.custom) return this.report('Pick one of your ★ poses or ▶ animations first.');
    if (name) await this.sounds.attachByName(key, name);
    else await this.sounds.detach(key);
    this.companions.changed('pose');
    this._redrawMenu();
    this.report(name ? `"${companion.poseLabel}" plays ${name}.` : `"${companion.poseLabel}" has no sound now.`);
  }

  /** ▶ / ■ in the sound pickers: play a library sound so you can hear it (again to stop). */
  async testSound(name) {
    await this.sounds?.test(name);
    this._redrawMenu();
  }

  /**
   * ● Record / ■ Stop: the microphone, up to 15 s. The recording joins the sound library and goes to the
   * selected ★ / ▶ pose (target 'pose') or the picked keyframe of the animation being made (target 'frame').
   */
  async recordPoseSound(target = 'pose') {
    const sounds = this.sounds;
    const companion = this.companions.selected;
    const key = companion?.poseKey;
    if (!sounds?.canRecord) return this.report('This browser can\'t record sound.');
    if (sounds.recording) { this.report('Saving the recording…'); return sounds.stopRecording(); }
    const frame = target === 'frame' ? this.anim.frames[this.anim.index] : null;
    if (target === 'frame' ? !frame : !companion?.pose?.custom) return this.report(target === 'frame' ? 'Pick a keyframe first.' : 'Pick one of your ★ poses or ▶ animations first.');
    const label = target === 'frame' ? `Keyframe ${this.anim.index + 1}` : `"${companion.poseLabel}"`;
    sounds.onRecordingDone = file => {
      if (file && frame) {
        frame.sound = file.name;
        if (this.anim.playing) companion.previewPose(this._animationPose());
      }
      this.companions.changed('pose');
      this._redrawMenu();
      this.report(file ? `Recorded "${file.name}": ${label} plays it${frame ? ' when it is reached' : ''}.` : 'Nothing was recorded.');
    };
    try {
      const done = sounds.startRecording(frame ? null : key);
      this.report('Recording… speak now (up to 15 s). ■ Stop when done.');
      this._redrawMenu();
      this._recordTick ??= setInterval(() => { if (sounds.recording) this._redrawMenu(); }, 500);
      await done;
    } catch (error) {
      this.report(`Couldn't record: ${error.message}. Allow the microphone for this site in the browser settings.`);
    }
    this._redrawMenu();
  }

  // ----------------------------------------------------------------- undo --
  /** Remember how everyone (and the room's items) is now, before a move by hand. */
  _remember() {
    this.undoStack.push({
      companions: new Map(this.companions.items.map(companion => [companion, companion.snapshot()])),
      room: this.roomItems?.serialize(),
      track: this.anim.track && { of: this.anim.track, links: structuredClone(this.anim.track.links), anchors: [...(this.anim.track.anchors ?? [])], spots: structuredClone(this.anim.track.spots ?? {}) }
    });
    if (this.undoStack.length > UNDO_STEPS) this.undoStack.shift();
    this._redrawMenu();
  }

  /** Forget the undo steps (the pose changed: they'd put back joints of another pose). */
  clearUndo() { this.undoStack = []; }

  /** X in edit mode: back to before the last move. */
  undo() {
    const step = this.undoStack.pop();
    this._redrawMenu();
    if (!step) return this.report('Nothing to undo (undo covers moves since the pose was last changed).');
    for (const [hand, grab] of this.grabs) { this.grabs.delete(hand); if (grab.joint) grab.companion.endLimbDrag(grab.joint); }
    for (const [companion, snap] of step.companions) if (this.companions.items.includes(companion)) companion.restoreSnapshot(snap);
    if (step.room && this.roomItems) { this.roomItems.restore(step.room); this.roomItems.save(); }
    if (step.track && step.track.of === this.anim.track) {
      Object.assign(this.anim.track, { links: step.track.links, anchors: step.track.anchors, spots: step.track.spots });
      this._ghostCache = new WeakMap();
    }
    this.companions.changed('pose');
    this.report(`Undone. ${this.undoStack.length ? `${this.undoStack.length} more to undo.` : 'Nothing more to undo.'}`);
  }

  // -------------------------------------------------------------- actions --
  /**
   * Trigger: place the selected companion where the ray meets a surface (it
   * no longer selects companions: X / Y does). While this controller grips a
   * joint, the trigger anchors / un-anchors that joint instead.
   */
  trigger(hand) {
    const grab = this.grabs.get(hand);
    if (grab?.joint) return this.toggleAnchor(grab.companion, grab.joint);
    if (!hand.surface) return this.report('Nothing to place on. Aim at the floor, sofa or a table.');
    if (!hand.surface.horizontal) return this.report('That surface is too steep. Aim at a floor, seat or table.');
    this.placeAt(hand.surface.point);
  }

  placeAt(point, companion = this.companions.selected) {
    if (!companion) {
      if (this.companions.items.length >= MAX_COMPANIONS) return;
      companion = this.companions.add(this._nextPackageId());
    }
    companion.root.position.copy(point);
    if (companion.root.position.y < FLOOR_SNAP) companion.root.position.y = 0;
    companion.faceTowards(this.runtime.getViewerPosition());
    const where = this._settle(companion);
    this.companions.changed('place');
    this.report(`${companion.name} placed ${where} — ${companion.poseLabel}.`);
    return companion;
  }

  addCompanion(packageId) {
    if (this.companions.items.length >= MAX_COMPANIONS) return this.report(`That's the maximum of ${MAX_COMPANIONS} companions.`);
    if (packageId && !this.library.get(packageId)) {
      // A My model listed but not loaded this session: load it first, then add.
      if (this.library.pending?.has(packageId)) this.loadCharacter?.(packageId, { add: true });
      return;
    }
    const viewer = this.runtime.getViewerPosition().clone();
    const forward = this.runtime.getViewerForward();
    const side = new THREE.Vector3(-forward.z, 0, forward.x).multiplyScalar((this.companions.items.length % 3 - 1) * 0.7);
    const position = viewer.addScaledVector(forward, 1.6).add(side).setY(0);
    const companion = this.companions.add(packageId ?? this._nextPackageId(), { position: position.toArray() });
    companion.faceTowards(this.runtime.getViewerPosition());
    this._settle(companion);
    this.companions.changed('add');
    this.report(`Added ${companion.name}. Aim at the floor or a seat and pull the trigger to place them.`);
    return companion;
  }

  /** Step the selection through the companions in the room. */
  selectStep(step) {
    const items = this.companions.items;
    if (!items.length) return;
    const index = items.indexOf(this.companions.selected);
    const next = items[(index + step + items.length) % items.length];
    this.companions.select(next);
    this.report(next.hidden ? `Selected ${items.indexOf(next) + 1}. ${next.name} (hidden: "Show" brings them back).` : `Selected ${items.indexOf(next) + 1}. ${next.name} (▼ above them).`);
  }

  /** Hide the selected companion (or show it again if it is hidden). */
  toggleHidden(companion = this.companions.selected) {
    if (!companion) return this.report('Select a companion first.');
    const hide = !companion.hidden;
    for (const [hand, grab] of this.grabs) if (grab.companion === companion) this.grabs.delete(hand);
    this.companions.setHidden(companion, hide);
    this.report(hide ? `${companion.name} hidden. "Show all" brings everyone back.` : `${companion.name} is back.`);
  }

  showAll() {
    const hidden = this.companions.items.filter(item => item.hidden);
    if (!hidden.length) return this.report('Nobody is hidden.');
    for (const item of hidden) item.setHidden(false);
    this.companions.changed('hide');
    this.report(`Showing ${hidden.length === 1 ? hidden[0].name : `all ${hidden.length}`} again.`);
  }

  /** Hand tracking pinches / grabs on companions and surfaces (menus always work). */
  toggleHandGestures() {
    this.input.handGestures = !this.input.handGestures;
    this.report(this.input.handGestures ? 'Hand gestures on: pinch to place / select, grab to move.' : 'Hand gestures off: hands only click menu buttons. Controllers work as normal.');
    return this.input.handGestures;
  }

  toggleJoints() {
    this.showJoints = !this.showJoints;
    this.fine = this.all = false;
    this.report(this.showJoints ? 'Joint dots on.' : 'Joint dots off (grip still moves joints).');
    return this.showJoints;
  }

  /** Wrist "Joints" button: on → fine (fingers, chin, eyes) → all (every bone) → off → on. */
  cycleJoints() {
    const mode = this.jointsMode;
    if (mode === 'on') this.setFineMode(true);
    else if (mode === 'fine') this.setAllMode(true);
    else if (mode === 'all') { this.all = false; this.showJoints = false; this._dropJointGrabs(); this.report('Joint dots off (grip still moves joints).'); }
    else { this.showJoints = true; this.report('Joint dots on.'); }
    this.hud?.set({ joints: this.jointsMode });
    this._redrawMenu();
    return this.jointsMode;
  }

  get jointsMode() { return this.all ? 'all' : this.fine ? 'fine' : this.showJoints ? 'on' : 'off'; }

  _dropJointGrabs() {
    for (const [hand, grab] of this.grabs) if (grab.joint) { this.grabs.delete(hand); grab.companion.endLimbDrag(grab.joint); }
  }

  /**
   * "All" joints: the usual dots, plus (on the selected companion, near a
   * controller) fingertips / chin / eyes and a small purple dot on every other
   * bone the model has: hair, skirt, tail, accessories, unrecognised fingers.
   */
  setAllMode(on) {
    this.all = !!on;
    if (this.all) { this.fine = false; this.showJoints = true; }
    this._dropJointGrabs();
    this.hud?.set({ joints: this.jointsMode });
    if (!this.all) return this.report('All joints off.');
    const companion = this.companions.selected;
    const extra = companion?.extraGrabJoints?.length ?? 0;
    const pink = companion?.skippedGrabJoints?.length ?? 0;
    if (!extra && !pink && !companion?.fineGrabJoints?.length) return this.report(`All joints on, but ${companion?.name ?? 'this companion'} has no bones beyond arms, legs, head and body (rigged models only).`);
    this.report(`All joints: ${extra} purple + ${pink} pink bone${pink === 1 ? '' : 's'} on ${companion.name} (pink = skipped by the auto-detection: helpers, shoulders, finger segments; may do little). Several close together: stick up/down picks.`);
  }

  setFineMode(on) {
    this.fine = !!on;
    if (this.fine) this.all = false;
    if (this.fine) this.showJoints = true;
    for (const [hand, grab] of this.grabs) if (grab.joint) { this.grabs.delete(hand); grab.companion.endLimbDrag(grab.joint); }
    this.hud?.set({ joints: this.jointsMode });
    const companion = this.companions.selected;
    if (!this.fine) return this.report('Fine joints off: grip moves arms, legs, head and body again.');
    if (!companion?.fineGrabJoints.length) return this.report(`Fine joints on, but ${companion?.name ?? 'this companion'} has no finger, mouth or eye bones (rigged models only). Hand shapes need finger bones too.`);
    this.report(`Fine joints: small dots on ${companion.name}'s fingertips${companion.fineGrabJoints.includes('mouth') ? ', chin' : ''}${companion.fineGrabJoints.includes('eyes') ? ', eyes' : ''}. Reach in and grip one.`);
  }

  /** Hands tab: a hand shape on 'l', 'r' or 'both'. */
  handShape(side, shape) {
    const companion = this.companions.selected;
    if (!companion) return;
    if (!companion.hasFingers) return this.report(`${companion.name} has no finger bones.`);
    companion.setHandShape(side, shape);
    this.companions.changed('pose');
    this.report(`${companion.name}: ${side === 'both' ? 'hands' : side === 'l' ? 'left hand' : 'right hand'} ${shape}. Save pose keeps it.`);
  }

  setFine(key, value, message) {
    const companion = this.companions.selected;
    if (!companion) return;
    if (!companion.fineGrabJoints.includes(key)) return this.report(`${companion.name} has no ${key === 'mouth' ? 'mouth shape or jaw bone' : 'eye bones'}.`);
    companion.setFine(key, value);
    this.companions.changed('pose');
    this.report(`${companion.name}: ${message}.`);
  }

  exit() {
    this.report('Leaving mixed reality.');
    this.runtime.exitAR?.();
  }

  // ------------------------------------------------------------ animation --
  /**
   * Make an animation from keyframes (Animate tab): pose the companion, add a
   * keyframe, pose again, add another... Each keyframe has "move in" (seconds
   * to get there from the one before) and "hold" (seconds to stay). It loops.
   */
  animation(command, arg) {
    const companion = this.companions.selected;
    if (!companion) return this.report('Select a companion first.');
    const anim = this.anim;
    const frame = anim.frames[anim.index];
    if (['sel', 'play', 'stop', 'edit', 'save', 'saveas', 'clear'].includes(command)) this.clearUndo();
    // Items belong to the whole animation (each rides on its bone through every keyframe):
    // what the companion holds now is what the animation holds.
    if (['add', 'sel', 'update', 'play', 'stop', 'blend', 'hold', 'save', 'saveas'].includes(command) && (anim.frames.length || command === 'add')) anim.items = cloneItems(companion.currentItems());
    switch (command) {
      case 'add': {
        if (anim.playing) this.animation('stop');
        const { label, custom, items, ...pose } = companion.capturePose();
        anim.frames.push({ ...pose, ...this._trackFrame(companion), ...this._anchorFrame(companion), blend: anim.frames.length ? 1 : 0.8, hold: 0.4 });
        this._anchorsBack(companion, anim.frames.length - 1);
        anim.index = anim.frames.length - 1;
        anim.adding = true; // ghost = the keyframe just added, while posing the next
        return this.report(`Keyframe ${anim.frames.length} added. Move joints, then add the next one.`);
      }
      case 'sel':
        anim.index = +arg;
        anim.adding = false;
        if (anim.playing) return;
        companion.previewPose(this._framePose(anim.frames[anim.index]));
        return this.report(`Keyframe ${anim.index + 1}. Move joints and press "Update" to change it.`);
      case 'copy': {
        // A copy of the picked keyframe (times, sound, anchors and all): right after it, or ('end') as the last one.
        if (!frame) return;
        const from = anim.index;
        const at = arg === 'end' ? anim.frames.length : from + 1;
        anim.frames.splice(at, 0, JSON.parse(JSON.stringify(frame)));
        anim.index = at;
        anim.adding = false;
        if (anim.playing) companion.previewPose(this._animationPose());
        return this.report(`Keyframe ${from + 1} copied: the copy is keyframe ${at + 1}, now picked. Move joints and press "Update" to change it.`);
      }
      case 'move': {
        // The picked keyframe earlier / later in the order (arg -1 / 1).
        const to = anim.index + Math.sign(+arg);
        if (!frame || !anim.frames[to]) return;
        anim.frames.splice(anim.index, 1);
        anim.frames.splice(to, 0, frame);
        this.report(`Keyframe ${anim.index + 1} is now keyframe ${to + 1}.`);
        anim.index = to;
        anim.adding = false;
        if (anim.playing) companion.previewPose(this._animationPose());
        return;
      }
      case 'update':
        if (!frame) return;
        { const { label, custom, items, ...pose } = companion.capturePose(); anim.frames[anim.index] = { ...pose, ...this._trackFrame(companion), ...this._anchorFrame(companion), blend: frame.blend, hold: frame.hold, ...(frame.sound ? { sound: frame.sound } : {}) }; }
        this._anchorsBack(companion, anim.index);
        return this.report(`Keyframe ${anim.index + 1} updated.`);
      case 'blend':
      case 'hold': {
        if (!frame) return;
        // Fixed 0.1 s steps (arg = number of steps, ±1), in whole tenths so every press moves it the same.
        const min = command === 'blend' ? 1 : 0;
        // An old off-grid time (e.g. 0.65 s) goes to the next tenth that way (0.7 / 0.6), never a bigger jump.
        const now = (frame[command] ?? (command === 'blend' ? 0.8 : 0.4)) * 10;
        const tenths = +arg > 0 ? Math.floor(now + 1e-6) + 1 : Math.ceil(now - 1e-6) - 1;
        frame[command] = THREE.MathUtils.clamp(tenths, min, 100) / 10;
        if (anim.playing) companion.previewPose(this._animationPose());
        return;
      }
      case 'sound': {
        // The picked keyframe plays a library sound when the animation reaches it (arg = its name, none = no sound).
        if (!frame) return;
        if (arg) frame.sound = arg; else delete frame.sound;
        if (anim.playing) companion.previewPose(this._animationPose());
        return this.report(arg ? `Keyframe ${anim.index + 1} plays "${arg}" when it is reached.` : `Keyframe ${anim.index + 1} has no sound.`);
      }
      case 'del':
        if (!frame) return;
        anim.frames.splice(anim.index, 1);
        anim.index = Math.min(anim.index, anim.frames.length - 1);
        anim.adding = false;
        if (anim.playing && anim.frames.length < 2) this.animation('stop');
        return this.report(`Keyframe deleted. ${anim.frames.length} left.`);
      case 'play':
        if (anim.frames.length < 2) return this.report('Add at least two keyframes first.');
        anim.playing = true;
        companion.previewPose(this._animationPose());
        return this.report('Playing. Adjust the times while it plays; Save keeps it.');
      case 'stop':
        anim.playing = false;
        companion.previewPose(frame ? this._framePose(frame) : null);
        return this.report('Stopped.');
      case 'edit': {
        // Load a saved animation's keyframes to change them.
        const key = arg ?? companion.poseKey;
        const saved = this.customPoses?.poses[key];
        if (!saved?.frames?.length) return this.report('Pick a saved animation (▶ in the Poses menu) first.');
        const meta = {};
        for (const k of ['seated', 'seatDepth', 'fixedLegs', 'hipsHeight', 'lookWeight']) if (saved[k] !== undefined) meta[k] = saved[k];
        const frames = saved.frames.map(({ joints, offset, fine, extra, move, item, anchors, blend, hold, sound }) => JSON.parse(JSON.stringify({ ...meta, joints, ...(offset ? { offset } : {}), ...(fine ? { fine } : {}), ...(extra ? { extra } : {}), ...(move ? { move } : {}), ...(item ? { item } : {}), ...(anchors ? { anchors } : {}), blend, hold, ...(sound ? { sound } : {}) })));
        // Older animations kept items per keyframe: now each item rides through all of them, where it first was.
        const items = cloneItems(saved.items);
        for (const frame of saved.frames) {
          for (const [spot, entry] of Object.entries(frame.items ?? {})) {
            if (entry?.id && !items[spot] && !Object.values(items).some(e => e.id === entry.id)) items[spot] = structuredClone(entry);
          }
        }
        const track = saved.track ? structuredClone(saved.track) : null;
        if (track?.anchors) companion.setAnchors(track.anchors); // the animation's anchors (the body bends / moves up to them)
        this.anim = { frames, index: 0, playing: false, editing: key, items, track };
        companion.setTrackEdit(track);
        this._ghostCache = new WeakMap();
        companion.previewPose(this._framePose(frames[0]));
        return this.report(`Editing "${saved.label}": pick a keyframe, move joints, Update; then Save changes.`);
      }
      case 'save':
      case 'saveas': {
        if (anim.frames.length < 2) return this.report('Add at least two keyframes first.');
        if (!this.customPoses) return;
        let key = command === 'save' && this.customPoses.has(anim.editing) ? anim.editing : null;
        if (key) {
          const pose = this._animationPose();
          this.customPoses.update(key, pose);
          if (!this.customPoses.poses[key].only && this._ownedBy(pose, companion).only) this.customPoses.setOnly(key, companion.packageId);
        } else key = this.customPoses.add(this._ownedBy(this._animationPose(), companion));
        this.anim = { frames: [], index: -1, playing: false };
        this._endTrack(companion);
        for (const item of this.companions.items) if (item.poseKey === key && item !== companion) item.setPose(key);
        companion.setPose(key, true);
        this.companions.changed('pose');
        return this.report(`Saved "${companion.poseLabel}". ${this._whoText(key, companion, 'play')} (Poses menu, A/B). Give it a sound with ♪ in the Poses menu.`);
      }
      case 'ghosts': {
        const order = ['both', 'prev', 'off'];
        this.ghosts = order[(order.indexOf(this.ghosts) + 1) % order.length];
        return this.report({ both: 'Ghosts: the keyframe before (pink) and after (green).', prev: 'Ghosts: only the keyframe before (pink).', off: 'Ghosts off.' }[this.ghosts]);
      }
      case 'clear':
        this.anim = { frames: [], index: -1, playing: false };
        this._endTrack(companion);
        companion.previewPose(null);
        return this.report('Animation cleared.');
    }
  }

  /**
   * Keyframes to show as ghosts while posing: after "Add keyframe" the one just
   * added (you're posing the next); with a keyframe picked, the ones before and after.
   */
  ghostFrames() {
    const anim = this.anim;
    if (this.ghosts === 'off' || anim.playing || anim.index < 0 || !anim.frames.length) return [];
    if (anim.adding) return anim.frames[anim.index] ? [{ kind: 'prev', frame: anim.frames[anim.index] }] : [];
    const out = [];
    if (anim.frames[anim.index - 1]) out.push({ kind: 'prev', frame: anim.frames[anim.index - 1] });
    if (this.ghosts === 'both' && anim.frames[anim.index + 1]) out.push({ kind: 'next', frame: anim.frames[anim.index + 1] });
    return out;
  }

  _updateGhosts() {
    if (!this._ghosts) return;
    const companion = this.companions.selected;
    if (!companion || companion.hidden || !companion.sampleJoints) return this._ghosts.show([], null);
    const ghosts = this.ghostFrames().map(({ kind, frame }) => {
      let cached = this._ghostCache.get(frame);
      if (cached?.companion !== companion) {
        cached = { companion, points: companion.sampleJoints(this._framePose(frame)) };
        this._ghostCache.set(frame, cached);
      }
      return { kind, points: cached.points };
    });
    // Other bones (fingers, eyes, hair…): any that moved in one of the ghosts is drawn in each, so they compare.
    const moved = new Set();
    for (const { points } of ghosts) for (const bone of points.bones?.moved ?? []) moved.add(bone);
    const list = moved.size && companion.ghostBoneList ? companion.ghostBoneList(moved) : [];
    for (const ghost of ghosts) ghost.extra = this._ghostSegments(ghost.points.bones, list);
    // The eye pointer goes with the Face group; head / hand / foot pointers always show.
    const faceHidden = !companion.ghostGroupShown('Face');
    for (const ghost of ghosts) ghost.pointers = (ghost.points.pointers ?? []).filter(p => p.key !== 'eyes' || !faceHidden);
    this._ghosts.show(ghosts, companion.root);
  }

  /** Sticks and dots (root space) for a ghost's other bones. */
  _ghostSegments(sample, list) {
    const out = { segments: [], dots: [] };
    if (!sample || !list.length) return out;
    const seen = new Set();
    const add = (a, b) => {
      const pa = sample.pos.get(a), pb = b.isVector3 ? b : sample.pos.get(b);
      const key = b.isVector3 ? `${a.uuid}>tip` : a.uuid < b.uuid ? `${a.uuid}|${b.uuid}` : `${b.uuid}|${a.uuid}`;
      if (!pa || !pb || seen.has(key)) return;
      seen.add(key);
      out.segments.push([pa, pb]);
    };
    for (const g of list) {
      if (g.parent) add(g.parent, g.bone);
      for (const child of g.children) add(g.bone, child);
      const tip = sample.tips.get(g.bone);
      if (tip) add(g.bone, tip);
      const p = sample.pos.get(g.bone);
      if (p) out.dots.push(p);
    }
    return out;
  }

  /** A keyframe as a still pose, to keep editing from it. */
  _framePose(frame) {
    const { blend, hold, ...pose } = frame;
    if (this.anim.track) delete pose.anchors; // the track has its own, the same in every keyframe
    return { ...noItems(pose), ...(this.anim.items ? { items: this.anim.items } : {}), ...(this.anim.track ? { track: this.anim.track } : {}), label: 'Keyframe' };
  }

  /** Animate tab: one line on what the joint limits do to the animation being made ('' if nothing). */
  animLimitNote() {
    const companion = this.companions.selected;
    if (!companion?.limitReport || this.anim.frames.length < 2) return '';
    const report = companion.limitReport({ frames: this.anim.frames });
    if (!report.length) return '';
    const name = joint => companion.constructor.limitName(joint);
    const first = report.find(r => r.path !== 'past') ?? report[0];
    const text = first.path === 'past' ? `keyframe ${first.frame}: ${name(first.joint)} was posed past its limit (kept inside)`
      : first.path === 'long' ? `${first.from}→${first.to}: ${name(first.joint)} goes the long way round to stay in range`
        : `${first.from}→${first.to}: ${name(first.joint)} kept inside its limits`;
    return `Limits · ${text}${report.length > 1 ? ` (+${report.length - 1} more)` : ''}`;
  }

  _animationPose() {
    const [first] = this.anim.frames;
    const pose = { custom: true, items: cloneItems(this.anim.items), frames: this.anim.frames.map(({ joints, offset, fine, extra, move, item, anchors, blend, hold, sound }) => ({ joints, ...(offset ? { offset } : {}), ...(fine ? { fine } : {}), ...(extra ? { extra } : {}), ...(move ? { move } : {}), ...(item && this.anim.track ? { item } : {}), ...(anchors && !this.anim.track ? { anchors } : {}), blend, hold, ...(sound ? { sound } : {}) })) };
    if (this.anim.track) pose.track = structuredClone(this.anim.track);
    for (const key of ['seated', 'seatDepth', 'fixedLegs', 'hipsHeight', 'lookWeight']) if (first[key] !== undefined) pose[key] = first[key];
    if (this.anim.frames.some(f => f.fixedLegs)) pose.fixedLegs = true;
    if (this.anim.frames.some(f => f.lookWeight === 0)) pose.lookWeight = 0;
    return pose;
  }

  // ------------------------------------------------------------ item track --
  /**
   * Animate → Item track: an item keyframed on its own (grip its orange dot,
   * move it, Add keyframe / Update), in the companion's space. Linked joints
   * follow it, keeping where they were next to it when linked; the rest of
   * the body animates from the keyframes as usual.
   */
  _trackFrame(companion) {
    const item = this.anim.track && companion.captureTrackPlace();
    return item ? { item } : {};
  }

  /** A keyframe keeps what is anchored and where: playing, a joint anchored in two keyframes running stays on its spot. */
  _anchorFrame(companion) {
    const anchors = !this.anim.track && companion.captureAnchors?.();
    return anchors ? { anchors } : {};
  }

  /**
   * Joints often get anchored after the first keyframe was added: the keyframes
   * just before this one that have such a joint on the same spot get its anchor too.
   */
  _anchorsBack(companion, index) {
    const { frames } = this.anim;
    for (const [joint, spot] of Object.entries(frames[index].anchors ?? {})) {
      if (!spot?.p) continue;
      for (let i = index - 1; i >= 0 && !frames[i].anchors?.[joint]; i--) {
        const at = companion.sampleJoints(this._framePose(frames[i]))[joint];
        if (!at || Math.hypot(...at.toArray().map((v, k) => v / companion.scale - spot.p[k])) > 0.06) break; // (a breath moves a free hand up to 3 cm)
        frames[i].anchors = { ...(frames[i].anchors ?? { hips: true }), [joint]: structuredClone(spot) };
      }
    }
  }

  _endTrack(companion) {
    this.trackLinking = false;
    for (const item of this.companions.items) if (item._trackEdit || item === companion) item.setTrackEdit(null);
  }

  /** Re-show what is being edited (after the track appears / goes). */
  _refreshPreview(companion) {
    const anim = this.anim;
    if (anim.playing) companion.previewPose(this._animationPose());
    else if (anim.frames[anim.index]) companion.previewPose(this._framePose(anim.frames[anim.index]));
  }

  /**
   * Use an item (id) as the animation's item track, or change it to another
   * item; null removes the track. An item the companion holds comes off its
   * spot where it is, and the hand holding it is linked to it.
   */
  setTrackItem(id) {
    const companion = this.companions.selected;
    if (!companion) return this.report('Select a companion first.');
    const anim = this.anim;
    if (anim.playing) this.animation('stop');
    this._ghostCache = new WeakMap();
    const name = id && (ItemRig.library?.name(id) ?? id);
    if (!id) {
      if (!anim.track) return;
      anim.track = null;
      for (const frame of anim.frames) delete frame.item;
      this._endTrack(companion);
      this._refreshPreview(companion);
      this._redrawMenu();
      return this.report('Item track removed.');
    }
    if (anim.track) {
      anim.track.id = id;
      this._redrawMenu();
      return this.report(`Item track: now the ${name} (same path and links).`);
    }
    this._remember();
    anim.track = { id, links: {}, anchors: [...companion.anchors], spots: {} };
    const items = companion.currentItems();
    const spot = Object.keys(items).find(s => items[s]?.id === id && companion.itemRig.worldMatrix(s));
    let world;
    if (spot) {
      world = companion.itemRig.worldMatrix(spot);
      companion.setItem(spot, null);
      anim.items = cloneItems(companion.currentItems());
    } else {
      // In front of the chest, facing the way the companion faces.
      companion.root.updateWorldMatrix(true, false);
      const chest = companion.grabJointWorld('chest');
      const q = companion.root.getWorldQuaternion(new THREE.Quaternion());
      chest.addScaledVector(new THREE.Vector3(0, 0, 1).applyQuaternion(q), 0.35 * companion.scale);
      world = new THREE.Matrix4().compose(chest, q, new THREE.Vector3(1, 1, 1));
    }
    companion.setTrackEdit(anim.track);
    companion.setTrackWorld(world);
    for (const anchored of companion.anchors) this._respot(companion, anchored);
    const joint = spot && SPOTS[spot]?.hand ? spot : null;
    if (joint) anim.track.links[joint] = companion.trackLinkFor(joint);
    // Keyframes made before the track: the item starts where it is now in each of them.
    const here = companion.captureTrackPlace();
    for (const frame of anim.frames) frame.item ??= structuredClone(here);
    this._redrawMenu();
    this.report(`Item track: the ${name}${joint ? `, linked to the ${companion.constructor.limbLabel(joint)}` : ''}. Grip its orange dot to move it; "Link joints" then the trigger on a dot links / unlinks joints; Add keyframe / Update keeps where it is.`);
  }

  /** Link joints mode (trigger on a joint dot links / unlinks it). */
  setTrackLinking(on) {
    if (on && !this.anim.track) return this.report('Pick the item for the track first.');
    this.trackLinking = !!on;
    if (on && !this.showJoints) this.showJoints = true;
    this._redrawMenu();
    this.report(on ? 'Link joints: point at a joint (yellow dot) and pull the trigger to link it to the item (again: unlink). It keeps where it is next to the item.' : 'Link joints off: the trigger anchors / places again.');
  }

  /** Link a joint to the track item where it is now, or unlink it. */
  toggleTrackLink(companion, joint) {
    const track = this.anim.track;
    if (!track) return this.report('Pick the item for the track first.');
    if (companion !== this.companions.selected) return this.report(`The item track is ${this.companions.selected?.name ?? 'the selected companion'}'s: select ${companion.name} to make one for them.`);
    if (this.anim.playing) return this.report('Stop playing first, then link joints.');
    const label = companion.constructor.limbLabel(joint);
    if (!companion.canLink?.(joint)) return this.report(`The ${label} can't be linked: link body joints (white dots), or on a rigged model fingertips, mouth, eyes and other bones (Joints: Fine / All).`);
    this._remember();
    this._ghostCache = new WeakMap();
    if (track.links[joint]) {
      delete track.links[joint];
      this._redrawMenu();
      return this.report(`${companion.name}'s ${label} unlinked: it follows the keyframes again.`);
    }
    const link = companion.trackLinkFor(joint);
    if (!link) return this.report('The item has no place yet: grip its orange dot first.');
    track.links[joint] = link;
    this._redrawMenu();
    this.report(`${companion.name}'s ${label} linked: it follows the ${ItemRig.library?.name(track.id) ?? 'item'}, as far as it reaches.`);
  }

  clearTrackLinks() {
    if (!this.anim.track) return;
    this._remember();
    this.anim.track.links = {};
    this._ghostCache = new WeakMap();
    this._redrawMenu();
    this.report('Every joint unlinked from the item.');
  }

  /** A joint moved by hand while linked: it keeps its new place next to the item. */
  _relink(companion, joint) {
    const track = this.anim.track;
    if (!track?.links[joint] || companion._trackEdit !== track) return false;
    const link = companion.trackLinkFor(joint);
    if (link) track.links[joint] = link;
    this._ghostCache = new WeakMap();
    return true;
  }

  /**
   * An anchored joint's spot for the item track: where it is now (anchored, or
   * let go after a drag). It stays there in every keyframe and while playing.
   */
  _respot(companion, joint) {
    const track = this.anim.track;
    if (!track || companion._trackEdit !== track || joint === 'hips') return false;
    track.spots ??= {};
    const spot = companion.isAnchored?.(joint) && companion.trackSpotFor?.(joint);
    if (spot) track.spots[joint] = spot;
    else delete track.spots[joint];
    this._ghostCache = new WeakMap();
    return !!spot;
  }

  /** Names of the joints anchored for the item track (menu). */
  trackAnchorNames() {
    const companion = this.companions.selected;
    if (!this.anim.track || !companion) return [];
    return [...companion.anchors].map(joint => joint === 'hips' ? 'hips' : companion.constructor.limbLabel(joint));
  }

  /** Names of the linked joints (menu). */
  trackLinkNames() {
    const companion = this.companions.selected;
    return Object.keys(this.anim.track?.links ?? {}).map(joint => companion?.constructor.limbLabel(joint) ?? joint);
  }

  swapCompanion() {
    const current = this.companions.selected;
    if (!current) return this.report('Select a companion first.');
    if (this.library.packages.length < 2) return this.report('Only one companion package is installed.');
    const next = this.companions.swap(current);
    this.report(`Swapped to ${next.name}.`);
  }

  removeCompanion() {
    const current = this.companions.selected;
    if (!current) return;
    this.companions.remove(current);
    this.report(`Removed ${current.name}.`);
  }

  cyclePose(step) {
    const companion = this.companions.selected;
    if (!companion) return this.report('Place or select a companion first.');
    this.clearUndo();
    companion.cyclePose(step);
    this.companions.changed('pose');
    this.report(`${companion.name}: ${companion.poseLabel}`);
  }

  setPose(key) {
    const companion = this.companions.selected;
    if (!companion) return;
    this.clearUndo();
    companion.setPose(key);
    this.companions.changed('pose');
    this.report(`${companion.name}: ${companion.poseLabel}`);
  }

  /** Keep the selected companion's current pose (moved joints included) for every companion. */
  savePose() {
    const companion = this.companions.selected;
    if (!companion) return this.report('Select a companion first.');
    if (!this.customPoses) return;
    const key = this.customPoses.add(this._ownedBy(companion.capturePose(), companion));
    companion.setPose(key, true);
    this.companions.changed('pose');
    this.report(`Saved "${companion.poseLabel}". ${this._whoText(key, companion, 'use')} (Poses menu, A/B). Give it a sound with ♪ in the Poses menu.`);
    return key;
  }

  /**
   * A pose that moves the model's own bones (hair, skirt, tail… set in "All"
   * joints mode) is kept for that character only: those bones mean nothing on
   * another model. "For: …" in the Poses menu shares it with everyone.
   */
  _ownedBy(pose, companion) {
    const ownBone = items => Object.keys(items ?? {}).some(spot => spot.startsWith('x:')); // an item on this model's own bone
    const own = pose.extra || pose.move || ownBone(pose.items) || pose.frames?.some(frame => frame.extra || frame.move || ownBone(frame.items));
    return own ? { ...pose, only: companion.packageId } : pose;
  }

  _whoText(key, companion, verb) {
    return this.customPoses.poses[key]?.only
      ? `It moves ${companion.name}'s own bones, so it's kept for ${companion.name} only (Poses → "For" shares it)`
      : `Every companion can ${verb} it`;
  }

  /** Poses menu "For": the selected ★ / ▶ pose for this character only, or for everyone. */
  togglePoseOwner(key = this.companions.selected?.poseKey) {
    const companion = this.companions.selected;
    const pose = this.customPoses?.poses[key];
    if (!companion || !pose) return this.report('Pick one of your saved (★ / ▶) poses first.');
    this.setPoseOwner(key, pose.only ? null : companion.packageId);
  }

  /** Who a saved pose is for: a package id (that character only) or null (everyone). */
  setPoseOwner(key, packageId) {
    const pose = this.customPoses?.poses[key];
    if (!pose) return;
    this.customPoses.setOnly(key, packageId);
    for (const item of this.companions.items) if (item.poseKey === key && !item.poses[key]) item.setPose(item.poseOrder[0]);
    this.companions.changed('pose');
    const name = packageId && (this.library.get(packageId)?.manifest.name ?? this.library.pending?.get(packageId)?.name ?? packageId);
    this.report(packageId ? `"${pose.label}" is now for ${name} only.` : `"${pose.label}" is now for every companion.`);
  }

  /** Overwrite the selected companion's saved (★) still pose with how it stands now. */
  updatePose() {
    const companion = this.companions.selected;
    const key = companion?.poseKey;
    if (!this.customPoses?.has(key) || companion.pose?.frames) return this.report('Pick one of your saved (★) poses first.');
    this.customPoses.update(key, companion.capturePose());
    for (const item of this.companions.items) if (item.poseKey === key) item.setPose(key, item === companion);
    this.companions.changed('pose');
    this.report(`Updated "${companion.poseLabel}".`);
  }

  renamePose(key, label) {
    if (!this.customPoses?.has(key) || !label?.trim()) return;
    this.customPoses.rename(key, label);
    this.companions.changed('pose');
    this.report(`Renamed to "${label.trim()}".`);
  }

  deletePose(key = this.companions.selected?.poseKey) {
    if (!this.customPoses?.has(key)) return;
    const label = this.customPoses.poses[key].label;
    this.customPoses.remove(key);
    for (const companion of this.companions.items) if (companion.poseKey === key) companion.setPose(companion.poseOrder[0]);
    this.companions.changed('pose');
    this.report(`Deleted "${label}".`);
  }

  setAccessory(slot, id) {
    const companion = this.companions.selected;
    if (!companion) return;
    this.companions.equip(companion, slot, id);
    const item = id && this.companions.accessories.get(id);
    this.report(item ? `${companion.name}: ${item.name} on.` : `${companion.name}: ${slot} accessory off.`);
  }

  setAccessoryColor(slot, color) {
    const companion = this.companions.selected;
    if (!companion) return;
    companion.setAccessoryColor(slot, color);
    this.companions.changed('style');
  }

  setOutfitColor(zone, color) {
    const companion = this.companions.selected;
    if (!companion) return;
    companion.setOutfitColor(zone, color);
    this.companions.changed('style');
    const label = companion.outfitZones.find(z => z.id === zone)?.label ?? zone;
    this.report(color ? `${companion.name}: ${label} recoloured.` : `${companion.name}: ${label} back to original.`);
  }

  /** Take off / put on one clothing part; id "all" puts everything back on. */
  /**
   * Bones tab: the selected companion's dot groups (by bone name: Hair, Face,
   * Skirt…, plus Fingers / Face for fine dots) with how many dots each has
   * near a controller now (`near`, within EXTRA_SHOW) and in all (`total`).
   * Sorted most-near first (recently near: see heat), then biggest, so the groups in the way come first.
   */
  boneGroupList() {
    const companion = this.companions.selected;
    if (!companion?.groupableJoints) return [];
    const near = this.input.hands.filter(hand => hand.source && !hand.ui && this.input.acceptsWorld(hand)).map(hand => hand.origin);
    const groups = new Map();
    const p = new THREE.Vector3();
    for (const key of companion.groupableJoints) {
      const name = companion.boneGroupOf(key);
      if (!name) continue;
      const entry = groups.get(name) ?? { name, near: 0, total: 0, hidden: companion.hiddenGroups.has(name) };
      entry.total++;
      if (near.length && near.some(o => o.distanceTo(companion.grabJointWorld(key, p)) < EXTRA_SHOW)) entry.near++;
      groups.set(name, entry);
    }
    // Order by "heat": the near count, fading by half every 3 s, so the list keeps its order
    // while the hand travels from the bones to the menu.
    const now = performance.now() / 1000;
    this._groupHeat ??= new Map();
    for (const entry of groups.values()) {
      const old = this._groupHeat.get(`${companion.packageId}/${entry.name}`);
      const faded = old ? old.value * 0.5 ** ((now - old.t) / 3) : 0;
      entry.heat = Math.max(entry.near, faded);
      this._groupHeat.set(`${companion.packageId}/${entry.name}`, { value: entry.heat, t: now });
    }
    return [...groups.values()].sort((a, b) => Math.round(b.heat) - Math.round(a.heat) || b.total - a.total || a.name.localeCompare(b.name));
  }

  /** Hide / show one bone group's dots on the selected companion ('all' shows every group). */
  toggleBoneGroup(name) {
    const companion = this.companions.selected;
    if (!companion?.hiddenGroups) return;
    if (name === 'all') {
      companion.setHiddenGroups([]);
      this.companions.changed('style');
      return this.report(`${companion.name}: every bone group shown.`);
    }
    const hide = !companion.hiddenGroups.has(name);
    companion.setBoneGroupHidden(name, hide);
    for (const hand of this.input.hands) if (hand.pickJoint && companion.boneGroupOf(hand.pickJoint) === name) hand.pickJoint = null;
    this.companions.changed('style');
    this.report(`${companion.name}: ${name} bones ${hide ? 'hidden' : 'shown'}.`);
  }

  toggleGarment(id) {
    const companion = this.companions.selected;
    if (!companion) return;
    if (id === 'all') {
      for (const garment of companion.garments) companion.setGarment(garment.id, true);
      this.companions.changed('style');
      return this.report(`${companion.name}: all clothes on.`);
    }
    const garment = companion.garments.find(g => g.id === id);
    if (!garment) return;
    const worn = !companion.isWorn(id);
    companion.setGarment(id, worn);
    this.companions.changed('style');
    this.report(`${companion.name}: ${garment.label} ${worn ? 'on' : 'off'}.`);
  }

  // ---------------------------------------------------------------- items --
  /** Size of an item (every copy): step = ±1 through ITEM_SCALES, or 0 = back to its own size. */
  stepItemScale(id, step) {
    const library = ItemRig.library;
    if (!library?.get(id)) return;
    const value = step ? library.stepScale(id, step) : library.setScale(id, 1);
    this._redrawMenu();
    this.report(`${library.name(id)}: size ×${value} (every ${library.name(id).toLowerCase()} in the room).`);
  }

  /** Colour of an item (every copy of it, held or in the room); null = its own colour. */
  setItemColor(id, color) {
    const library = ItemRig.library;
    if (!library?.get(id)) return;
    library.setColor(id, color);
    this._redrawMenu();
    this.report(color ? `${library.name(id)}: new colour (every ${library.name(id).toLowerCase()} in the room).` : `${library.name(id)}: its own colour again.`);
  }

  /** Items tab: put an item (id) at a spot of the selected companion, or empty it (null). */
  setItem(spot, id) {
    const companion = this.companions.selected;
    if (!companion) return this.report('Select a companion first.');
    if (id && !companion.itemRig.has(spot)) return this.report(`${companion.name} has no ${spotLabel(spot)} to put it on.`);
    companion.setItem(spot, id);
    this.companions.changed('pose');
    const name = ItemRig.library?.name(id);
    this.report(id
      ? `${companion.name}: ${name} on the ${spotText(spot)}. Grip it to nudge it, or let go by another bone to move it there. Save pose keeps it.`
      : `${companion.name}: ${spotText(spot)} empty.`);
  }

  clearItems() {
    const companion = this.companions.selected;
    if (!companion) return;
    companion.clearItems();
    this.companions.changed('pose');
    this.report(`${companion.name} put everything down.`);
  }

  /** Items tab "Room": put an item in the room, half a metre in front of you (grip its dot to move it). */
  addRoomItem(id) {
    if (!this.roomItems || !id) return;
    this._remember();
    const viewer = this.runtime.getViewerPosition().clone();
    const forward = this.runtime.getViewerForward();
    const at = viewer.addScaledVector(forward, 0.5);
    at.y -= 0.25;
    const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(-forward.x, -forward.z));
    this.roomItems.add(id, new THREE.Matrix4().compose(at, turn, new THREE.Vector3(1, 1, 1)));
    this._redrawMenu();
    this.report(`${ItemRig.library?.name(id)} put in the room. Grip the orange dot in its middle to move it; let go next to a companion's hand or any bone to give it to them.`);
  }

  clearRoomItems() {
    if (!this.roomItems?.length) return this.report('No items in the room.');
    this._remember();
    for (const [hand, grab] of this.grabs) if (grab.room !== undefined) this.grabs.delete(hand);
    this.roomItems.clear();
    this._redrawMenu();
    this.report('Room items cleared (X undoes it in edit mode).');
  }

  /**
   * The item a grip would take: { companion, spot, distance } (held by a
   * companion) or { room: index, distance } (in the room), or null. Items are
   * gripped by the dot in their middle; a joint nearer the controller wins.
   */
  findItem(hand) {
    let found = null;
    for (const companion of this.companions.items) {
      if (companion.hidden) continue;
      const near = companion.itemRig.itemNear(hand.origin, ITEM_REACH);
      if (near && (!found || near.distance < found.distance)) found = { companion, ...near };
    }
    const room = this.roomItems?.near(hand.origin, ITEM_REACH);
    if (room && (!found || room.distance < found.distance)) found = { room: room.index, distance: room.distance };
    if (!found) return null;
    const joint = this.findGrabJoint(hand);
    if (joint && !joint.ray && joint.distance < found.distance) return null; // right on a joint: that wins
    return found;
  }

  /** Grip an item: it follows the controller; let go to leave it there (or by another bone / companion). */
  startItemGrab(hand) {
    const found = this.findItem(hand);
    if (!found) return false;
    this._remember();
    if (found.room !== undefined) {
      for (const [other, grab] of this.grabs) if (grab.room === found.room) this.grabs.delete(other);
      const rel = controllerMatrix(hand).invert().multiply(this.roomItems.matrix(found.room));
      this.grabs.set(hand, { room: found.room, rel });
      this.report(`Moving the ${this.roomItems.name(found.room)}. Let go anywhere to leave it, or next to a companion's hand / any bone to give it to them (stick up / down picks any bone nearby; the orange line shows which).`);
      return true;
    }
    const { companion, spot } = found;
    if (spot === TRACK) {
      for (const [other, grab] of this.grabs) if (grab.companion === companion && grab.track) this.grabs.delete(other);
      if (this.anim.playing) this.animation('stop');
      const rel = controllerMatrix(hand).invert().multiply(companion.itemRig.worldMatrix(TRACK));
      this.grabs.set(hand, { companion, track: true, spot: TRACK, rel });
      this.report(`Moving the ${ItemRig.library?.name(companion.track?.id) ?? 'item'}: linked joints follow it. Let go, then Add keyframe / Update keeps where it is.`);
      return true;
    }
    for (const [other, grab] of this.grabs) if (grab.companion === companion && grab.item === spot) this.grabs.delete(other);
    const before = structuredClone(companion.currentItems()[spot]);
    companion.setItemPlace(spot, { ...(before.at ? { at: before.at } : {}), ...(before.turn ? { turn: before.turn } : {}) }); // by hand now: an animation won't take it back
    const world = companion.itemRig.worldMatrix(spot);
    const rel = controllerMatrix(hand).invert().multiply(world);
    this.grabs.set(hand, { companion, item: spot, rel, before });
    this.companions.select(companion);
    this.report(`Moving ${companion.name}'s ${ItemRig.library?.name(before.id)}. Let go where it should sit: in the hand, next to any bone (head, hip, hair…) or another companion, or away from everyone to put it down in the room. Stick up / down picks any bone nearby to link it to (the orange line shows which).`);
    return true;
  }

  /** The nearest spot / bone on any companion to a world point (within DROP_REACH). */
  _dropSpot(point) {
    let best = null;
    for (const other of this.companions.items) {
      if (other.hidden) continue;
      const near = other.itemRig.nearestSpot(point, DROP_REACH);
      if (near && (!best || near.distance < best.distance)) best = { companion: other, ...near };
    }
    return best;
  }

  /** Where a held item sits now (world point), or null. */
  _heldItemPoint(grab, target = new THREE.Vector3()) {
    const world = grab.room !== undefined ? this.roomItems?.matrix(grab.room) : grab.companion.itemRig.worldMatrix(grab.item);
    return world ? target.setFromMatrixPosition(world) : null;
  }

  /**
   * What a held item links to when let go: { companion, spot } (rides on that
   * bone from then on, staying where it was let go) or { room: true }. The
   * stick (up / down) picks any bone within half a metre (grab.pick); else the
   * nearest spot / bone within 15 cm, else where it was, else the room.
   */
  linkTarget(grab) {
    if (grab.pick) return grab.pick;
    const point = this._heldItemPoint(grab);
    if (!point) return null;
    const best = this._dropSpot(point);
    if (grab.room !== undefined) return best ? { companion: best.companion, spot: best.spot } : { room: true };
    const { companion, item: spot } = grab;
    const own = companion.itemRig.spotWorld(spot)?.distanceTo(point) ?? Infinity;
    if (best && (best.companion !== companion || best.spot !== spot) && best.distance + SWITCH_MARGIN < own) return { companion: best.companion, spot: best.spot };
    if (own <= DROP_REACH * 2 || !this.roomItems) return { companion, spot };
    return { room: true };
  }

  /** Everything a held item can be linked to: bones within LINK_REACH (nearest first), then the room. */
  _linkOptions(grab) {
    const point = this._heldItemPoint(grab);
    const out = [];
    if (point) {
      for (const companion of this.companions.items) {
        if (companion.hidden) continue;
        for (const near of companion.itemRig.spotsNear(point, LINK_REACH)) out.push({ companion, ...near });
      }
    }
    out.sort((a, b) => a.distance - b.distance);
    const options = out.map(({ companion, spot }) => ({ companion, spot }));
    if (grab.item && !options.some(o => o.companion === grab.companion && o.spot === grab.item)) options.unshift({ companion: grab.companion, spot: grab.item });
    if (this.roomItems) options.push({ room: true });
    return options;
  }

  /** Stick up / down while holding an item: link it to the next / previous bone nearby. */
  stepLink(hand, step) {
    const grab = this.grabs.get(hand);
    if (!grab || (grab.room === undefined && !grab.item)) return;
    const options = this._linkOptions(grab);
    if (!options.length) return;
    const now = this.linkTarget(grab);
    const same = o => (o.room && now?.room) || (o.companion === now?.companion && o.spot === now?.spot);
    const index = options.findIndex(same);
    grab.pick = options[(index + step + options.length) % options.length];
    this.report(`Let go to link it to ${this.linkText(grab.pick)} (stick up / down: another bone).`);
  }

  /** "Mia's head", "the room"… for a link target. */
  linkText(target) {
    if (!target) return '';
    if (target.room) return 'the room';
    return `${this.companions.items.length > 1 ? `${target.companion.name}'s ` : ''}${spotText(target.spot)}`;
  }

  /** Let go of an item: it links to linkTarget (stays, another spot / bone of anyone, or the room), where it was let go. */
  _dropItem(grab) {
    const { companion, item: spot, before } = grab;
    const world = companion.itemRig.worldMatrix(spot);
    if (!world) return;
    const name = ItemRig.library?.name(before.id);
    const target = this.linkTarget(grab);
    if (target.room) {
      companion.setItem(spot, null);
      this.roomItems.add(before.id, world);
      return this.report(`${name} put down in the room. Grip its orange dot to move it; X undoes in edit mode.`);
    }
    if (target.companion === companion && target.spot === spot) return this.report(`${name} stays there. Save pose keeps where it is.`);
    const other = target.companion;
    const entry = other.itemRig.entryFromWorld(target.spot, world);
    if (other === companion) companion.moveItem(spot, target.spot, entry);
    else {
      const displaced = other.currentItems()[target.spot];
      companion.setItem(spot, displaced?.id ?? null);
      other.setItem(target.spot, before.id);
      other.setItemPlace(target.spot, entry);
    }
    this.report(`${name} now on ${other === companion ? '' : `${other.name}'s `}${spotText(target.spot)}: it follows that bone.${target.spot.startsWith('x:') ? ' Poses saved with it are kept for this character only.' : ''}`);
  }

  /** Let go of a room item: linked to a bone it goes to that companion, else it stays where it is. */
  _dropRoomItem(grab) {
    const world = this.roomItems.matrix(grab.room);
    if (!world) return;
    const target = this.linkTarget(grab);
    const name = this.roomItems.name(grab.room);
    if (!target || target.room) { this.roomItems.save(); return this.report(`${name} left there.`); }
    const id = this.roomItems.remove(grab.room);
    const other = target.companion;
    const displaced = other.currentItems()[target.spot];
    if (displaced?.id) this.roomItems.add(displaced.id, other.itemRig.worldMatrix(target.spot) ?? world); // what they held goes down where it was
    other.setItem(target.spot, id);
    other.setItemPlace(target.spot, other.itemRig.entryFromWorld(target.spot, world));
    this.companions.select(other);
    this.report(`${name} now on ${other.name}'s ${spotText(target.spot)}: it follows that bone.${displaced?.id ? ` The ${ItemRig.library?.name(displaced.id)} went down in the room.` : ''}`);
  }

  /**
   * Left trigger in edit mode: anchor / un-anchor the joint a controller holds,
   * else the one last moved (no grip needed, so nothing moves by accident).
   */
  anchorSelected() {
    const held = [...this.grabs.values()].find(grab => grab.joint && grab.companion === this.companions.selected);
    const last = this.lastJoint && this.companions.items.includes(this.lastJoint.companion) && !this.lastJoint.companion.hidden ? this.lastJoint : null;
    const pick = held ?? this._highlighted() ?? last;
    if (!pick) return this.report('Point at a joint (yellow dot), or move one first; then the left trigger anchors it.');
    return this.toggleAnchor(pick.companion, pick.joint);
  }

  /** The joint a controller is highlighting (yellow dot: grip would take it): { companion, joint }, right controller first. */
  _highlighted() {
    if (!this.showJoints) return null;
    const hands = this.input.hands.filter(hand => hand.source && !hand.ui && !this.grabs.has(hand) && this.input.acceptsWorld(hand))
      .sort((a, b) => (b.handedness === 'right') - (a.handedness === 'right'));
    for (const hand of hands) {
      if (this.findItem(hand)) continue; // grip would take an item there
      const found = this.findGrabJoint(hand);
      // A dot the controller is next to; a dot the right ray points at counts too (the left ray is for placing).
      if (found?.companion && !found.companion.hidden && (!found.ray || hand.handedness === 'right')) return { companion: found.companion, joint: found.joint };
    }
    return null;
  }

  /** Anchor / un-anchor a joint (left trigger in edit mode, or grip it and pull the trigger). */
  toggleAnchor(companion, joint) {
    const label = companion.constructor.limbLabel(joint);
    if (!companion.canAnchor?.(joint)) return this.report(`The ${label} can't be anchored.`);
    this._remember();
    const on = companion.toggleAnchor?.(joint);
    if (on === null || on === undefined) return;
    // Making an item track: its anchors are saved with the animation.
    if (this.anim.track && companion._trackEdit === this.anim.track) {
      this.anim.track.anchors = [...companion.anchors];
      this._respot(companion, joint); // anchored: stays here in every keyframe
      this._ghostCache = new WeakMap();
    }
    this.companions.changed('anchor');
    this._redrawMenu();
    const what = joint === 'hips' ? 'hips' : label;
    if (joint === 'hips') {
      return this.report(on ? `${companion.name}'s hips anchored: the body stays put while you move hands and feet.`
        : `${companion.name}'s hips free: drag a hand or foot further than it reaches and the body follows (anchored feet / hands stay put).`);
    }
    return this.report(on ? `${companion.name}'s ${what} anchored (blue ring): it stays on that spot; the body stops where it can't reach any further.`
      : `${companion.name}'s ${what} no longer anchored.`);
  }

  /** Free every anchored joint of the selected companion (the hips stay anchored, as usual). */
  freeAnchors() {
    const companion = this.companions.selected;
    if (!companion?.isTied) return this.report('Nothing is anchored besides the hips.');
    this._remember();
    companion.setAnchors(null);
    if (this.anim.track && companion._trackEdit === this.anim.track) Object.assign(this.anim.track, { anchors: [...companion.anchors], spots: {} });
    this._ghostCache = new WeakMap();
    this.companions.changed('anchor');
    this._redrawMenu();
    this.report(`${companion.name}: every anchor freed (hips as usual).`);
  }

  /** Names of the selected companion's anchored joints besides the hips (menu). */
  anchorNames() {
    const companion = this.companions.selected;
    return [...(companion?.anchors ?? [])].filter(joint => joint !== 'hips').map(joint => companion.constructor.limbLabel(joint));
  }

  faceMe() {
    const companion = this.companions.selected;
    if (!companion) return;
    companion.faceTowards(this.runtime.getViewerPosition());
    this.companions.changed('rotate');
    this.report(`${companion.name} turned to face you.`);
  }

  // ---------------------------------------------------------------- grabs --
  startGrab(hand) {
    if (this.moveBones && this.startMoveGrab(hand)) return;
    if (this.startItemGrab(hand)) return;
    if (!this.moveBones && this.startLimbGrab(hand)) return;
    const companion = hand.companion;
    if (!companion) return this.report('Aim the ray at a companion, then hold grip to move them.');
    // The other controller is posing this companion: don't carry them off (that would drop its joint).
    if ([...this.grabs.values()].some(grab => grab.companion === companion && grab.joint)) {
      return this.report(`Reach the second controller right onto another joint of ${companion.name} (the dot turns yellow), then grip.`);
    }
    for (const [other, grab] of this.grabs) if (grab.companion === companion) { this.grabs.delete(other); companion.endLimbDrag(grab.joint); }
    this._remember();
    this.companions.select(companion);
    const hitPoint = hand.companionPoint.clone();
    if (companion.isTied) {
      // Anchored hands / feet…: the body moves as far as they let it, it isn't carried off with them.
      companion.startLimbDrag('hips', null);
      this.lastJoint = { companion, joint: 'hips' };
      const offset = companion.grabJointWorld('hips').sub(hand.origin).addScaledVector(hand.direction, -hand.companionDistance);
      this.grabs.set(hand, { companion, joint: 'hips', distance: hand.companionDistance, offset });
      return this.report(`${companion.name} is anchored (${this.anchorNames().join(', ')}): the body moves as far as that allows. To carry them, free the anchors (Bones tab) or point at the floor + trigger.`);
    }
    this.grabs.set(hand, {
      companion,
      distance: hand.companionDistance,
      offset: companion.root.position.clone().sub(hitPoint)
    });
    this.report(`Moving ${companion.name}. Stick up/down: push/pull, left/right: turn. Release grip to drop.`);
  }

  /**
   * The joint a grip would take: the one closest to the controller, or else
   * the one the ray hits next to. Null when neither is close enough.
   */
  findGrabJoint(hand) {
    if (this.all || this.fine) {
      // Small dots win when the controller is right on one; else (All mode) the usual limbs.
      // Several close together: stick up/down steps through them (hand.pickJoint keeps the choice).
      const list = this.clusterAt(hand);
      if (list.length) {
        const picked = list.find(c => c.joint === hand.pickJoint) ?? list[0];
        return { ...picked, ray: false, cluster: list };
      }
      if (this.fine) return null;
    }
    let found = null;
    for (const companion of this.companions.items) {
      if (companion.hidden) continue;
      const near = companion.nearestGrabJoint(hand.origin, LIMB_REACH);
      if (near && (!found || near.distance < found.distance)) found = { companion, joint: near.joint, distance: near.distance, ray: false };
    }
    if (!found && hand.companion && hand.companionPoint) {
      const near = hand.companion.nearestGrabJoint(hand.companionPoint, LIMB_RAY_REACH, { ray: true });
      if (near) found = { companion: hand.companion, joint: near.joint, distance: near.distance, ray: true };
    }
    return found;
  }

  /**
   * Fine / All mode: the small dots of the selected companion within reach of
   * this controller, nearest first. In All mode, if there are any, the
   * nearest body joint (white dot) goes last so stepping can reach it too.
   */
  clusterAt(hand) {
    const companion = this.companions.selected;
    if (!companion || companion.hidden) return [];
    const list = companion.nearbyFineJoints(hand.origin, FINE_REACH);
    if (this.all) {
      list.push(...(companion.nearbyExtraJoints?.(hand.origin, EXTRA_REACH) ?? []));
      list.sort((a, b) => a.distance - b.distance);
      if (list.length) {
        const body = companion.nearestGrabJoint(hand.origin, LIMB_REACH);
        if (body) list.push(body);
      }
    }
    return list.map(c => ({ ...c, companion }));
  }

  /** Stick up/down near a cluster of dots: step the one a grip would take (up: nearer, down: further). */
  stepCluster(hand, step) {
    const found = this.findGrabJoint(hand);
    if (!found?.cluster || found.cluster.length < 2) return false;
    const list = found.cluster;
    const index = (list.findIndex(c => c.joint === found.joint) + step + list.length) % list.length;
    hand.pickJoint = list[index].joint;
    const companion = list[index].companion;
    const pink = companion.isSkippedJoint?.(hand.pickJoint) ? ' (pink: may do little)' : '';
    this.report(`${index + 1}/${list.length}: ${companion.constructor.limbLabel(hand.pickJoint)}${pink}. Grip to move it; stick up/down for the next.`);
    return true;
  }

  /** Grab a joint and move it (see findGrabJoint). Returns false when none is close enough. */
  startLimbGrab(hand) {
    const found = this.findGrabJoint(hand);
    if (!found) return false;
    const { companion, joint } = found;
    this._remember();
    this.lastJoint = { companion, joint };
    // The other controller can keep hold of a different joint of the same companion.
    for (const [other, grab] of this.grabs) {
      if (grab.companion !== companion || grab.item || grab.track || (grab.joint && grab.joint !== joint)) continue;
      this.grabs.delete(other);
      if (grab.joint) companion.endLimbDrag(grab.joint);
    }
    this.companions.select(companion);
    const jointPoint = companion.grabJointWorld(joint);
    // Directly: the limb follows the controller. From afar: it rides the ray.
    const distance = found.ray ? hand.companionDistance : 0;
    const offset = jointPoint.clone().sub(hand.origin).addScaledVector(hand.direction, -distance);
    companion.startLimbDrag(joint, controllerQuaternion(hand));
    this.grabs.set(hand, { companion, joint, distance, offset });
    this.report(`Moving ${companion.name}'s ${companion.constructor.limbLabel(joint)}. Release grip to leave it there; Poses menu → Save pose to keep it.`);
    return true;
  }

  endGrab(hand) {
    const grab = this.grabs.get(hand);
    if (!grab) return;
    this.grabs.delete(hand);
    if (grab.room !== undefined) return this._dropRoomItem(grab);
    if (grab.track) {
      const frame = this.anim.frames[this.anim.index];
      return this.report(`The item stays there. ${frame && !this.anim.adding ? `Update keeps it in keyframe ${this.anim.index + 1}` : 'Add keyframe keeps it'}; picking a keyframe puts it back where that one has it.`);
    }
    if (grab.move) {
      this.companions.changed('pose');
      const mm = grab.companion.moveValues?.()[grab.move];
      return this.report(`${grab.companion.name}'s ${grab.move} stays there${mm ? ` (${mm.map(v => Math.round(v)).join(' / ')} mm)` : ''}. Add keyframe / Update keeps it; X undoes.`);
    }
    if (grab.item) {
      this._dropItem(grab);
      return this.companions.changed('pose');
    }
    if (grab.joint) {
      grab.companion.endLimbDrag(grab.joint);
      this.companions.changed('pose');
      if (grab.companion.isAnchored?.(grab.joint)) this._respot(grab.companion, grab.joint); // an anchored joint stays where it was let go
      if (this._relink(grab.companion, grab.joint)) return this.report(`${grab.companion.name}'s ${grab.companion.constructor.limbLabel(grab.joint)} stays there next to the item (still linked).`);
      const pinned = grab.companion.isAnchored?.(grab.joint) && grab.joint !== 'hips' ? ' and is anchored (blue ring; left trigger frees it)' : '';
      return this.report(`${grab.companion.name}'s ${grab.companion.constructor.limbLabel(grab.joint)} stays there${pinned}. Poses menu → Save pose keeps it; A/B resets.`);
    }
    const where = this._settle(grab.companion);
    this.companions.changed('move');
    this.report(`${grab.companion.name} dropped ${where} — ${grab.companion.poseLabel}.`);
  }

  /** Snap to the floor and pick sit/stand to match the height reached. */
  _settle(companion) {
    const p = companion.root.position;
    if (p.y < FLOOR_SNAP) p.y = 0;
    const seat = p.y >= SEAT_MIN && p.y <= SEAT_MAX;
    const pose = companion.pose ?? {};
    if (companion.manifest.autoPose !== false) {
      if (seat && !pose.seated) companion.setPose(firstPose(companion, p => p.seated) ?? companion.poseKey);
      else if (p.y === 0 && pose.seated) companion.setPose(firstPose(companion, p => !p.seated && !(p.hipsHeight < 0.5)) ?? companion.poseKey);
    }
    if (p.y === 0) return 'on the floor';
    return seat ? `on a seat (${Math.round(p.y * 100)} cm)` : `on a surface (${Math.round(p.y * 100)} cm)`;
  }

  /** Cycle through installed packages: the one after the newest companion. */
  _nextPackageId() {
    const last = this.companions.items.at(-1);
    return last ? this.library.next(last.packageId).id : this.library.packages[0].id;
  }

  // ------------------------------------------------------------ per frame --
  update(delta) {
    const point = new THREE.Vector3();
    for (const [hand, grab] of this.grabs) {
      if (!hand.source) { this.grabs.delete(hand); if (grab.joint) grab.companion.endLimbDrag?.(grab.joint); continue; }
      if (grab.room !== undefined) {
        this.roomItems.setMatrix(grab.room, controllerMatrix(hand).multiply(grab.rel));
        continue;
      }
      if (grab.track) {
        grab.companion.setTrackWorld(controllerMatrix(hand).multiply(grab.rel));
        continue;
      }
      if (grab.item) {
        const world = controllerMatrix(hand).multiply(grab.rel);
        grab.companion.setItemPlace(grab.item, grab.companion.itemRig.entryFromWorld(grab.item, world));
        continue;
      }
      if (grab.move) {
        if (grab.distance) grab.distance = THREE.MathUtils.clamp(grab.distance - hand.axes.y * 1.0 * delta, 0.15, 8);
        point.copy(hand.origin).addScaledVector(hand.direction, grab.distance).add(grab.offset);
        grab.companion.moveBoneTowards(grab.move, point);
        continue;
      }
      if (grab.joint) {
        if (grab.distance) grab.distance = THREE.MathUtils.clamp(grab.distance - hand.axes.y * 1.0 * delta, 0.15, 8);
        point.copy(hand.origin).addScaledVector(hand.direction, grab.distance).add(grab.offset);
        grab.companion.dragLimb(point, controllerQuaternion(hand), grab.joint);
        this._limitFeedback(hand, grab);
        continue;
      }
      grab.distance = THREE.MathUtils.clamp(grab.distance - hand.axes.y * 2.0 * delta, 0.25, 8);
      point.copy(hand.origin).addScaledVector(hand.direction, grab.distance).add(grab.offset);
      point.y = Math.max(0, point.y);
      grab.companion.root.position.copy(point);
      grab.companion.root.rotation.y -= hand.axes.x * 2.4 * delta;
    }
    // Stick up/down: holding an item, pick the bone it links to; else step through dots that sit close together.
    for (const hand of this.input.hands) {
      const grab = this.grabs.get(hand);
      const holdsItem = grab && (grab.item || grab.room !== undefined);
      if (!hand.source || (grab && !holdsItem) || hand.ui) { hand.stickY = 0; continue; }
      const y = hand.axes.y;
      if (Math.abs(y) < 0.3) hand.stickY = 0;
      else if (Math.abs(y) > 0.6 && !hand.stickY) {
        hand.stickY = Math.sign(y);
        if (holdsItem) this.stepLink(hand, y < 0 ? -1 : 1);
        else if (this.all || this.fine) this.stepCluster(hand, y < 0 ? -1 : 1);
      }
    }
    this._drawLinks();
    this._drawTrackLinks();
    this._updateJointMarkers();
    this._scaleToView();
    this._updateGhosts();
    const selected = this.companions.selected;
    if (selected) {
      for (const hand of this.input.hands) {
        if (!hand.source || this.grabs.has(hand) || !hand.axes.x || Math.abs(hand.axes.x) < Math.abs(hand.axes.y)) continue;
        selected.root.rotation.y -= hand.axes.x * 2.2 * delta;
        this._dirty = true;
      }
    }
    this._sinceSave += delta;
    if (this._dirty && this._sinceSave > 0.6) {
      this._dirty = false;
      this._sinceSave = 0;
      this.companions.changed('rotate');
    }
  }

  // -------------------------------------------------------- joint markers --
  /**
   * Dots on every grabbable joint of a companion you reach towards or aim at,
   * and a bigger dot on the one a grip would take. Drawn on top, so they show
   * through clothes and hair.
   */
  _buildJointMarkers() {
    this.markers = new THREE.Group();
    this.markers.name = 'joint-markers';
    this.runtime.scene?.add(this.markers);
    const material = color => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, depthTest: false });
    this._dotGeometry = new THREE.SphereGeometry(DOT_RADIUS, 10, 8);
    this._dotMaterial = material('#ffffff');
    this._hotMaterial = material('#fde047');
    this._extraMaterial = material('#c084fc');
    this._skippedMaterial = material('#f472b6'); // pink: bones the auto-detection skipped
    this._itemMaterial = material('#fb923c');    // orange: an item's grab point
    this._limitMaterial = material('#ef4444');   // red: the joint being moved is held at its limit
    this._haloGeometry = new THREE.SphereGeometry(1, 16, 12);
    this._haloMaterial = new THREE.MeshBasicMaterial({ color: '#3b82f6', transparent: true, opacity: 0.45, depthTest: false, depthWrite: false });
    this._halos = [];
    this._dots = [];
    this._labels = [];          // name tags over the yellow (hovered / held) dots, one per controller
    this._labelTextures = new Map();
    this.markers.renderOrder = 999;
    if (this.runtime.scene) this._ghosts = new GhostSkeletons(this.runtime.scene);
  }

  /** What a hovered dot is called: "left knee · LeftLeg" (model bone name on rigged models), "(anchored)" if so. */
  jointLabel(companion, joint) {
    let text = companion.constructor.limbLabel(joint);
    const bone = !joint.startsWith('x:') && companion.bones?.[joint === 'chest' ? 'spine' : joint]?.name;
    if (bone && bone.toLowerCase() !== text.toLowerCase()) text += ` · ${bone}`;
    if (companion.isAnchored?.(joint)) text += ' (anchored)';
    const limit = companion._drags?.has(joint) && companion.limitState?.(joint);
    if (limit === 'limit') text += companion._anchorStop ? ' · held by anchors' : ' · at limit';
    return text;
  }

  // -------------------------------------------------------- joint limits --
  get limits() { return WireframeHumanoid.limitsOn; }

  /** Joint limits on / off for every companion (off: joints go anywhere, as before). */
  setLimits(on) {
    WireframeHumanoid.limitsOn = !!on;
    this.onLimits?.(!!on);
    this._redrawMenu();
    this.report(on
      ? 'Joint limits on: no joint goes outside its range (red dot = stopped there). Ranges: Rig view on the 2D page.'
      : 'Joint limits off: joints go anywhere.');
  }

  // -------------------------------------------------- bone moves (Animate) --
  /** Animate → Move bones: the selected companion's unlocked bones (Rig view) get dots and lines to slide them along. */
  setMoveBones(on) {
    this.moveBones = !!on;
    if (!this.moveBones) { this._redrawMenu(); return; }
    this._dropJointGrabs();
    const companion = this.companions.selected;
    const list = companion?.movableBones?.() ?? [];
    this._redrawMenu();
    if (!list.length) return this.report(`${companion?.name ?? 'This companion'} has no bones unlocked for moving. On the 2D page: Rig… → pick a bone → Location → unlock an axis (rigged models only).`);
    this.report(`Move bones: ${list.length} bone${list.length === 1 ? '' : 's'} can move. Grip a dot and slide it along its line (red = left/right, green = up/down, blue = back/front). Then Add keyframe / Update.`);
  }

  /** The movable bone a grip would take in Move bones mode: { companion, move, point, distance, ray } or null. */
  findMoveBone(hand) {
    const companion = this.companions.selected;
    if (!companion || companion.hidden || !companion.movableBones) return null;
    const p = new THREE.Vector3();
    let best = null;
    for (const { name, bone } of companion.movableBones()) {
      bone.getWorldPosition(p);
      const direct = p.distanceTo(hand.origin);
      const ray = hand.companion === companion && hand.companionPoint ? p.distanceTo(hand.companionPoint) : Infinity;
      if (direct <= MOVE_REACH && (!best || best.ray || direct < best.distance)) best = { companion, move: name, point: p.clone(), distance: direct, ray: false };
      else if (ray <= LIMB_RAY_REACH && (!best || (best.ray && ray < best.distance))) best = { companion, move: name, point: p.clone(), distance: ray, ray: true };
    }
    return best;
  }

  startMoveGrab(hand) {
    const found = this.findMoveBone(hand);
    if (!found) return false;
    this._remember();
    const distance = found.ray ? hand.companionDistance : 0;
    const offset = found.point.clone().sub(hand.origin).addScaledVector(hand.direction, -distance);
    this.grabs.set(hand, { companion: found.companion, move: found.move, distance, offset });
    this.report(`Moving ${found.companion.name}'s ${found.move} along its line. Release grip to leave it; Add keyframe / Update keeps it.`);
    return true;
  }

  /** Move bones mode: dots on the movable bones, their lines (range of each unlocked axis), tags on the hot ones. */
  _updateMoveMarkers(p) {
    for (const halo of this._halos) halo.visible = false;
    const companion = this.companions.selected;
    const hot = new Map(); // bone name -> held?
    for (const hand of this.input.hands) {
      if (!hand.source || hand.ui || !this.input.acceptsWorld(hand)) continue;
      const grab = this.grabs.get(hand);
      if (grab?.move) hot.set(grab.move, true);
      else if (!grab) { const found = this.findMoveBone(hand); if (found && !hot.has(found.move)) hot.set(found.move, false); }
    }
    let i = 0;
    const lines = [];
    const labels = [];
    if (companion && !companion.hidden && companion.movableBones) {
      for (const { name, bone } of companion.movableBones()) {
        const dot = this._dot(i++);
        dot.visible = true;
        bone.getWorldPosition(dot.position);
        dot.material = hot.has(name) ? this._hotMaterial : this._itemMaterial;
        dot.scale.setScalar(hot.has(name) ? 1.2 : 0.7);
        const frame = companion.moveFrame(name);
        for (const [axis, { range, unit }] of Object.entries(frame?.axes ?? {})) {
          lines.push([frame.origin.clone().addScaledVector(unit, range[0]), frame.origin.clone().addScaledVector(unit, range[1]), MOVE_COLORS[axis]]);
        }
        if (hot.has(name)) {
          const mm = companion.moveValues()[name] ?? [0, 0, 0];
          const parts = ['x', 'y', 'z'].map((axis, n) => frame?.axes[axis] ? `${axis === 'x' ? '↔' : axis === 'y' ? '↕' : '⤢'}${Math.round(mm[n])}` : null).filter(Boolean);
          labels.push({ companion, joint: `m:${name}`, point: dot.position.clone(), text: `${name} · ${parts.join(' ')} mm` });
        }
      }
    }
    for (; i < this._dots.length; i++) this._dots[i].visible = false;
    this._drawMoveLines(lines);
    this._drawLabels(labels);
  }

  _drawMoveLines(lines) {
    if (!this._moveLines) {
      const max = 96;
      const geometry = new THREE.BufferGeometry()
        .setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(max * 6), 3))
        .setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(max * 6), 3));
      this._moveLines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true, opacity: 0.9 }));
      this._moveLines.renderOrder = 999;
      this._moveLines.frustumCulled = false;
      this._moveLines.userData.max = max;
      this.markers.add(this._moveLines);
    }
    const { position, color } = this._moveLines.geometry.attributes;
    const n = Math.min(lines.length, this._moveLines.userData.max);
    for (let k = 0; k < n; k++) {
      const [a, b, c] = lines[k];
      position.setXYZ(k * 2, a.x, a.y, a.z);
      position.setXYZ(k * 2 + 1, b.x, b.y, b.z);
      color.setXYZ(k * 2, c.r, c.g, c.b);
      color.setXYZ(k * 2 + 1, c.r, c.g, c.b);
    }
    position.needsUpdate = color.needsUpdate = true;
    this._moveLines.geometry.setDrawRange(0, n * 2);
    this._moveLines.visible = n > 0;
    this._moveLines.userData.count = n;
  }

  /** Lines drawn in Move bones mode (tests). */
  get moveLineCount() { return this._moveLines?.visible ? this._moveLines.userData.count : 0; }

  /** Dots, rings and link ends keep the same size to your eye however near you are (their size is set for VIEW_REF). */
  _scaleToView() {
    const viewer = this.runtime.getViewerPosition?.();
    if (!viewer) return;
    const scale = obj => { if (obj?.visible) obj.scale.multiplyScalar(THREE.MathUtils.clamp(obj.position.distanceTo(viewer) / VIEW_REF, 0.05, 8)); };
    for (const dot of this._dots) scale(dot);
    for (const halo of this._halos) scale(halo);
    for (const link of this._links ?? []) scale(link.end);
  }

  /** A pulse in the controller when the moved joint reaches its limit. */
  _limitFeedback(hand, grab) {
    const state = grab.companion.limitState?.(grab.joint) ?? null;
    if (state === grab.limit) return;
    grab.limit = state;
    if (state === 'limit') pulse(hand, 0.25, 30);
  }

  _labelTexture(text) {
    let texture = this._labelTextures.get(text);
    if (texture) return texture;
    if (this._labelTextures.size > 64) { for (const t of this._labelTextures.values()) t.dispose(); this._labelTextures.clear(); }
    const canvas = document.createElement('canvas');
    canvas.width = 768;
    canvas.height = 96;
    const ctx = canvas.getContext('2d');
    ctx.font = '600 52px system-ui, sans-serif';
    const width = Math.min(760, ctx.measureText(text).width + 40);
    ctx.fillStyle = 'rgba(11,16,32,0.82)';
    ctx.beginPath();
    ctx.roundRect?.((768 - width) / 2, 8, width, 80, 24);
    if (!ctx.roundRect) ctx.rect((768 - width) / 2, 8, width, 80);
    ctx.fill();
    ctx.fillStyle = '#fde047';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 384, 50, 740);
    texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    this._labelTextures.set(text, texture);
    return texture;
  }

  /** Name tags over the joints the controllers are next to / pointing at / holding. */
  _drawLabels(entries) {
    const p = new THREE.Vector3();
    const seen = new Set();
    let n = 0;
    for (const { companion, joint, point, text: given } of entries) {
      const key = `${companion.instanceId}|${joint}`;
      if (!companion || companion.hidden || seen.has(key)) continue;
      seen.add(key);
      let sprite = this._labels[n];
      if (!sprite) {
        sprite = new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false, transparent: true }));
        sprite.renderOrder = 1000;
        sprite.scale.set(0.32, 0.04, 1);
        this.markers.add(sprite);
        this._labels[n] = sprite;
      }
      const text = given ?? this.jointLabel(companion, joint);
      sprite.material.map = this._labelTexture(text);
      sprite.userData.text = text;
      sprite.position.copy(point ?? companion.grabJointWorld(joint, p)).y += 0.045;
      sprite.visible = true;
      n++;
    }
    for (; n < this._labels.length; n++) this._labels[n].visible = false;
  }

  /** The joints the controllers highlight (yellow) or hold: [{ companion, joint }]. */
  _hoveredJoints() {
    const out = [];
    for (const hand of this.input.hands) {
      if (!hand.source || hand.ui || !this.input.acceptsWorld(hand)) continue;
      const grab = this.grabs.get(hand);
      const found = grab ? (grab.joint ? grab : null) : this.findGrabJoint(hand);
      if (found?.companion && found.joint) out.push({ companion: found.companion, joint: found.joint });
    }
    return out;
  }

  /** A line from each held item to the bone it will link to, with its name. */
  _drawLinks() {
    if (!this.markers) return;
    const p = new THREE.Vector3(), q = new THREE.Vector3();
    this._links ??= [];
    let n = 0;
    for (const [, grab] of this.grabs) {
      if (!grab.item && grab.room === undefined) continue;
      const target = this.linkTarget(grab);
      if (!target || !this._heldItemPoint(grab, p)) continue;
      let link = this._links[n];
      if (!link) {
        const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(6, 3));
        const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: '#fb923c', depthTest: false, transparent: true }));
        line.renderOrder = 1000;
        line.frustumCulled = false;
        const end = new THREE.Mesh(this._dotGeometry, this._itemMaterial);
        end.renderOrder = 1000;
        const label = new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false, transparent: true }));
        label.renderOrder = 1001;
        label.scale.set(0.32, 0.04, 1);
        this.markers.add(line, end, label);
        link = this._links[n] = { line, end, label };
      }
      const at = target.room ? null : target.companion.itemRig.spotWorld(target.spot, q);
      if (at) link.line.geometry.attributes.position.array.set([...p.toArray(), ...at.toArray()]);
      link.line.geometry.attributes.position.needsUpdate = true;
      link.line.visible = link.end.visible = !!at;
      if (at) { link.end.position.copy(at); link.end.scale.setScalar(0.8); }
      const text = `→ ${this.linkText(target)}${grab.pick ? '' : ' · stick ↕ to pick'}`;
      link.label.material.map = this._labelTexture(text);
      link.label.userData.text = text;
      link.label.position.copy(p).y += 0.06;
      link.label.visible = true;
      n++;
    }
    for (; n < this._links.length; n++) for (const part of Object.values(this._links[n])) part.visible = false;
  }

  /** Item track being made: an orange line from the item to each joint linked to it (not while playing). */
  _drawTrackLinks() {
    if (!this.markers) return;
    if (!this._trackLines) {
      this._trackLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: '#fb923c', depthTest: false, transparent: true, opacity: 0.85 }));
      this._trackLines.renderOrder = 1000;
      this._trackLines.frustumCulled = false;
      this.markers.add(this._trackLines);
    }
    const companion = this.companions.selected;
    const links = Object.keys(this.anim.track?.links ?? {});
    const from = companion && !companion.hidden && !this.anim.playing && links.length && companion._trackEdit === this.anim.track
      ? companion.itemRig.handleWorld(TRACK) : null;
    this.trackLinkLines = 0;
    if (!from) { this._trackLines.visible = false; return; }
    const points = [];
    const p = new THREE.Vector3();
    for (const joint of links) points.push(from.x, from.y, from.z, ...companion.grabJointWorld(joint, p).toArray());
    this._trackLines.geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    this._trackLines.visible = true;
    this.trackLinkLines = links.length;
  }

  /** Text of the link tags shown now (tests). */
  get linkLabels() { return (this._links ?? []).filter(link => link.label.visible).map(link => link.label.userData.text); }

  /** Text of the name tags shown now (tests). */
  get jointLabels() { return (this._labels ?? []).filter(sprite => sprite.visible).map(sprite => sprite.userData.text); }

  /** Blue ring (a see-through ball) round an anchored joint. */
  _halo(i) {
    if (!this._halos[i]) {
      const halo = new THREE.Mesh(this._haloGeometry, this._haloMaterial);
      halo.renderOrder = 998;
      this.markers.add(halo);
      this._halos[i] = halo;
    }
    return this._halos[i];
  }

  /** Small blue rings round the selected companion's anchored fingertips, mouth, eyes and other bones. */
  _smallHalos(h, p) {
    const companion = this.companions.selected;
    if (!companion || companion.hidden) return h;
    for (const joint of companion.anchors) {
      if (companion.constructor.grabJoints.includes(joint)) continue;
      const halo = this._halo(h++);
      halo.visible = true;
      halo.position.copy(companion.grabJointWorld(joint, p));
      halo.scale.setScalar(DOT_RADIUS * 1.2);
    }
    return h;
  }

  _dot(i) {
    if (!this._dots[i]) {
      const dot = new THREE.Mesh(this._dotGeometry, this._dotMaterial);
      dot.renderOrder = 999;
      this.markers.add(dot);
      this._dots[i] = dot;
    }
    return this._dots[i];
  }

  _updateJointMarkers() {
    if (!this.markers) return;
    if (this._moveLines && !this.moveBones) this._moveLines.visible = false;
    if (this.moveBones) return this._updateMoveMarkers(new THREE.Vector3());
    if (!this.showJoints) for (const halo of this._halos) halo.visible = false;
    if (!this.showJoints) { for (const dot of this._dots) dot.visible = false; this._drawLabels([]); return; }
    this._drawLabels(this._hoveredJoints());
    const shown = new Map(); // companion -> joints to highlight (held or about to be gripped, one per controller)
    const p = new THREE.Vector3();
    if (this.fine) return this._updateFineMarkers(p);
    const show = (companion, joint) => {
      if (!shown.has(companion)) shown.set(companion, new Set());
      if (joint) shown.get(companion).add(joint);
    };
    for (const hand of this.input.hands) {
      if (!hand.source || hand.ui || !this.input.acceptsWorld(hand)) continue;
      const grab = this.grabs.get(hand);
      if (grab) { if (grab.joint) show(grab.companion, grab.joint); continue; }
      const found = this.findGrabJoint(hand);
      if (found) show(found.companion, found.joint);
      if (hand.companion) show(hand.companion);
      for (const companion of this.companions.items) {
        if (shown.has(companion) || companion.hidden) continue;
        if (companion.nearestGrabJoint(hand.origin, SHOW_JOINTS)) show(companion);
      }
    }
    let i = 0, h = 0;
    for (const [companion, hot] of shown) {
      for (const joint of companion.constructor.grabJoints) {
        const dot = this._dot(i++);
        dot.visible = true;
        companion.grabJointWorld(joint, p);
        dot.position.copy(p);
        const isHot = hot.has(joint);
        const limit = isHot && companion._drags?.has(joint) ? companion.limitState?.(joint) : null;
        dot.material = limit === 'limit' ? this._limitMaterial : isHot ? this._hotMaterial : this._dotMaterial;
        dot.scale.setScalar(isHot ? 1.8 : 1);
        if (companion.isAnchored?.(joint)) {
          const halo = this._halo(h++);
          halo.visible = true;
          halo.position.copy(p);
          halo.scale.setScalar(DOT_RADIUS * 2.6);
        }
      }
    }
    if (this.all) {
      i = this._drawAllDots(i, shown, p);
      h = this._smallHalos(h, p);
    }
    i = this._drawItemDots(i, p);
    for (; i < this._dots.length; i++) this._dots[i].visible = false;
    for (; h < this._halos.length; h++) this._halos[h].visible = false;
  }

  /** Orange dot in the middle of every item (held or in the room) near a controller: grip it there to move the item. */
  _drawItemDots(i, p) {
    const hands = this.input.hands.filter(hand => hand.source && !hand.ui && this.input.acceptsWorld(hand));
    const hot = new Set();
    for (const hand of hands) {
      const grab = this.grabs.get(hand);
      const found = grab ? (grab.room !== undefined || grab.item || grab.track ? grab : null) : this.findItem(hand);
      if (!found) continue;
      hot.add(found.room !== undefined ? `room:${found.room}` : `${this.companions.items.indexOf(found.companion)}:${found.item ?? found.spot}`);
    }
    const draw = (key, point) => {
      if (!point) return;
      const isHot = hot.has(key);
      if (!isHot && !hands.some(hand => hand.origin.distanceTo(point) < SHOW_JOINTS)) return;
      const dot = this._dot(i++);
      dot.visible = true;
      dot.position.copy(point);
      dot.material = isHot ? this._hotMaterial : this._itemMaterial;
      dot.scale.setScalar(isHot ? 1.2 : 0.7);
    };
    this.companions.items.forEach((companion, n) => {
      if (companion.hidden) return;
      for (const spot of companion.itemRig.spots) draw(`${n}:${spot}`, companion.itemRig.handleWorld(spot, p));
    });
    for (let r = 0; r < (this.roomItems?.length ?? 0); r++) draw(`room:${r}`, this.roomItems.handleWorld(r, p));
    return i;
  }

  /** "All" mode: the selected companion's fine and extra dots near a controller (or held). */
  _drawAllDots(i, shown, p) {
    const companion = this.companions.selected;
    if (!companion || companion.hidden) return i;
    const hot = shown.get(companion) ?? new Set();
    const near = this.input.hands.filter(hand => hand.source && !hand.ui && this.input.acceptsWorld(hand)).map(hand => hand.origin);
    const draw = (joints, material, size) => {
      for (const joint of joints) {
        companion.grabJointWorld(joint, p);
        if (!hot.has(joint) && !near.some(o => o.distanceTo(p) < EXTRA_SHOW)) continue;
        const dot = this._dot(i++);
        dot.visible = true;
        dot.position.copy(p);
        dot.material = hot.has(joint) ? this._hotMaterial : material;
        dot.scale.setScalar(hot.has(joint) ? size * 1.6 : size);
      }
    };
    draw(companion.shownFineJoints ?? [], this._dotMaterial, 0.4);
    draw(companion.extraGrabJoints ?? [], this._extraMaterial, 0.35);
    draw(companion.skippedGrabJoints ?? [], this._skippedMaterial, 0.3);
    return i;
  }

  /** Fine mode: small dots on the selected companion's fingertips, chin and eyes, always shown. */
  _updateFineMarkers(p) {
    const companion = this.companions.selected;
    const hot = new Set();
    for (const hand of this.input.hands) {
      if (!hand.source || hand.ui || !this.input.acceptsWorld(hand)) continue;
      const grab = this.grabs.get(hand);
      const found = grab?.joint ? grab : this.findGrabJoint(hand);
      if (found) hot.add(found.joint);
    }
    let i = 0;
    if (companion && !companion.hidden) {
      for (const joint of companion.shownFineJoints) {
        const dot = this._dot(i++);
        dot.visible = true;
        dot.position.copy(companion.grabJointWorld(joint, p));
        dot.material = hot.has(joint) ? this._hotMaterial : this._dotMaterial;
        dot.scale.setScalar(hot.has(joint) ? 0.7 : 0.4);
      }
    }
    for (; i < this._dots.length; i++) this._dots[i].visible = false;
    for (let h = this._smallHalos(0, p); h < this._halos.length; h++) this._halos[h].visible = false;
  }
}

function controllerQuaternion(hand) {
  return hand.controller?.getWorldQuaternion(new THREE.Quaternion());
}

/** A spot in a sentence: "right hand", or a bone's own name as it is. */
function spotText(spot) {
  return spot.startsWith('x:') ? spotLabel(spot) : spotLabel(spot).toLowerCase();
}

function controllerMatrix(hand) {
  return new THREE.Matrix4().compose(hand.origin, controllerQuaternion(hand) ?? new THREE.Quaternion(), new THREE.Vector3(1, 1, 1));
}

function firstPose(companion, test) {
  return companion.poseOrder.find(key => test(companion.poses[key]));
}
