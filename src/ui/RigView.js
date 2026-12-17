import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { MAX_OFFSET, MAX_MOVE, DEFAULT_MOVE, MOVE_AXES, MOVE_NAMES, LIMITED, AXES, DEG, JOINT_NAMES, axisInfo, decompose, compose, clampAngles, otherSide, isMinor, MINOR_AXES, otherBoneName } from '../companions/jointLimits.js';

const AXIS_COLORS = { x: '#f87171', z: '#60a5fa', y: '#4ade80' };
const AXIS_VECTORS = { x: new THREE.Vector3(1, 0, 0), z: new THREE.Vector3(0, 0, 1), y: new THREE.Vector3(0, 1, 0) };
const UP_JOINTS = new Set(['spine', 'neck', 'head']); // bones that point up at rest (the rest hang down)
// Bone tree: [joint, depth].
const TREE = [['hips', 0], ['spine', 1], ['neck', 2], ['head', 3], ['lUpperArm', 2], ['lForearm', 3], ['lHand', 4], ['rUpperArm', 2], ['rForearm', 3], ['rHand', 4],
  ['lThigh', 1], ['lShin', 2], ['lFoot', 3], ['rThigh', 1], ['rShin', 2], ['rFoot', 3]];
const LEFT_NAME = /Left|left|LEFT|左|(^|[^A-Za-z])[Ll](?=[^a-z]|$)/;
const RIGHT_NAME = /Right|right|RIGHT|右|(^|[^A-Za-z])[Rr](?=[^a-z]|$)/;
const sideColor = joint => {
  if (isMinor(joint)) { const n = joint.slice(2); return LEFT_NAME.test(n) ? 0x7dd3fc : RIGHT_NAME.test(n) ? 0xfca5a5 : 0x86efac; }
  return /^l[A-Z]/.test(joint) ? 0x38bdf8 : /^r[A-Z]/.test(joint) ? 0xf87171 : 0x4ade80;
};

/**
 * Rig view (2D page, made for a phone): one character on its own 3D stage
 * with a dot on every joint (rigged models: every bone, minor ones smaller;
 * a branch's dots show when it is opened in the tree), its bone tree, and per joint the range
 * of movement on each axis (from / to sliders) with coloured arcs on the
 * model showing the ranges. "Try" sliders turn the joint to see what a value
 * looks like (arcs and needle in the joint's parent frame: what the limits
 * are measured against). Drag / one finger to turn the view, pinch or scroll
 * to zoom, two fingers to pan; tap a dot to pick a joint.
 *
 * Changes go to JointLimits (this browser); Export / Import carry them to
 * another device (the phone's limits to the headset).
 */
export class RigView {
  constructor({ root, library, limits, report = () => {}, limitsOn = () => true, setLimitsOn = () => {}, garmentsOf = () => null }) {
    this.root = root;
    this.library = library;
    this.limits = limits;
    this.report = report;
    this.limitsOn = limitsOn;
    this.setLimitsOn = setLimitsOn;
    this.garmentsOf = garmentsOf; // package id -> { garment: worn } of that character in the room
    this.$ = selector => root.querySelector(selector);
    this.tries = {};      // joint -> { x, z, y } shown in the preview
    this.selected = null;
    this.expanded = new Set(); // tree branches opened (minor bones with bones below)
    this.sliding = false;      // a slider is held: dots and arcs hide so the skin can be seen
    try { this.dotsOn = localStorage.getItem('mr-house:rigDots') !== 'off'; } catch { this.dotsOn = true; }
    // Let go of a slider anywhere: dots and arcs come back.
    const endSlide = () => { if (this.sliding) { this.sliding = false; this.render(); } };
    for (const type of ['pointerup', 'pointercancel', 'touchend', 'touchcancel']) window.addEventListener(type, endSlide, true);
    this._onLimits = () => { if (this.pkg) { this._pose(); this._refresh(); } };

    this.$('#rig-close').addEventListener('click', () => this.close());
    this.$('#rig-dots').addEventListener('click', () => this.setDots(!this.dotsOn));
    this.$('#rig-limits').addEventListener('click', () => {
      this.setLimitsOn(!this.limitsOn());
      this._header();
      if (this.limitsOn()) this._clampTries();
      this._pose();
      this._refresh();
      this.report(this.limitsOn() ? 'Limits on: Try stops each joint at its range, here and when posing in the headset.' : 'Limits off: joints turn freely (Try shows red past a range).');
    });
    this.$('#rig-reset-all').addEventListener('click', () => {
      if (!this.pkg || !confirm(`Put every joint of "${this.name}" back to the default limits?`)) return;
      this.limits.reset(this.pkg.id);
      this.limits.resetOffsets(this.pkg.id);
      this.limits.resetMoves(this.pkg.id);
      this.report(`Joint limits, bone locations and bone moves of "${this.name}" back to the defaults.`);
    });
    this.$('#rig-untry').addEventListener('click', () => { this.tries = {}; this._pose(); this._refresh(); });
    this.$('#rig-export').addEventListener('click', () => this.exportLimits());
    const file = this.$('#rig-import-file');
    this.$('#rig-import').addEventListener('click', () => { file.value = ''; file.click(); });
    file.addEventListener('change', async () => { if (file.files[0]) await this.importLimits(await file.files[0].text()); });
  }

  get open() { return !!this.pkg; }

  /** Bone dots on the stage on / off (the tree still picks joints). Remembered in this browser. */
  setDots(on) {
    this.dotsOn = on;
    try { localStorage.setItem('mr-house:rigDots', on ? 'on' : 'off'); } catch {}
    if (this.pkg) { this._header(); this.render(); }
  }
  get name() { return this.pkg?.manifest.name ?? this.pkg?.id ?? ''; }

  /** Show a character (package id). */
  show(id) {
    this.close(true);
    const pkg = this.library.get(id);
    if (!pkg) return false;
    this.pkg = pkg;
    this.tries = {};
    this.sliding = false;
    this.root.hidden = false;
    document.body.classList.add('rig-open');
    this._setup();
    const companion = this.companion = this.library.create(id, { pose: pkg.poses.stand ? 'stand' : undefined });
    companion.lookAtUser = false;
    companion.breathing = false;
    // Clothes as the character wears them in the room (changed here: this view only).
    for (const [garment, worn] of Object.entries(this.garmentsOf(id) ?? {})) companion.setGarment(garment, worn);
    this._clothesCache = new Map();
    companion.update(0);
    this.scene.add(companion.root);
    this._frame();
    this.entries = this._entries();
    this.expanded = new Set();
    // Branches with body joints below them (a root / centre bone above the hips, a lower-body bone) start open.
    for (const e of this.entries) if (!e.minor && !e.control) this._reveal(e.key);
    this._buildDots();
    this.limits.onChange = this._onLimits;
    this.select(this.selected && this._entry(this.selected)?.limited ? this.selected : 'lUpperArm');
    this._header();
    return true;
  }

  close(quiet = false) {
    if (!this.pkg) return;
    if (this.limits.onChange === this._onLimits) this.limits.onChange = () => {};
    this.scene.remove(this.companion.root);
    this.companion.dispose();
    this._clearArcs();
    for (const dot of this.dots ?? []) { this.scene.remove(dot); dot.material.dispose(); }
    this.dots = [];
    this.companion = null;
    this.pkg = null;
    this._resizeObserver?.disconnect();
    this.controls?.dispose();
    this.renderer?.dispose();
    this.renderer?.forceContextLoss();
    this.renderer = null;
    this.$('#rig-stage canvas')?.remove();
    this.root.hidden = true;
    document.body.classList.remove('rig-open');
    if (!quiet) this.onClose?.();
  }

  // ---------------------------------------------------------------- stage --
  _setup() {
    const stage = this.$('#rig-stage');
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    stage.prepend(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x556070, 2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(1, 3, 2);
    this.scene.add(sun);
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.01, 50);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.addEventListener('change', () => this.render());
    this.arcs = new THREE.Group();
    this.scene.add(this.arcs);
    this.raycaster = new THREE.Raycaster();
    const canvas = this.renderer.domElement;
    let down = null;
    canvas.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
    canvas.addEventListener('pointerup', e => {
      // A tap, not the end of a turn / pinch.
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 8) {
        const joint = this._pick(e);
        if (joint) this.select(joint);
      }
      down = null;
    });
    this._resizeObserver = new ResizeObserver(() => this._resize());
    this._resizeObserver.observe(stage);
  }

  _frame() {
    const companion = this.companion;
    companion.root.updateMatrixWorld(true);
    const box = new THREE.Box3();
    companion.root.traverse(node => { if ((node.isMesh || node.isLine) && node.visible && node !== companion.hitProxy && node !== companion.ring) box.expandByObject(node, true); });
    if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(0, 0.9, 0), new THREE.Vector3(0.6, 1.8, 0.4));
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    this.height = Math.max(size.y, 0.3);
    this.controls.target.copy(center);
    this.camera.near = this.height / 100;
    this.camera.far = this.height * 30;
    this.camera.position.set(center.x + this.height * 1.3, center.y + this.height * 0.2, center.z + this.height * 1.8); // three-quarter view: bends read
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this._refDistance = this.camera.position.distanceTo(center);
    this._resize();
  }

  // ---------------------------------------------------------- bone tree --
  /**
   * [{ key, depth, label, parent, children, limited, minor }] in tree order. Wireframe: the driver
   * joints. Rigged: every bone of the model, body bones under their joint names, the rest 'x:<bone>'
   * (bones above the hips, such as a root bone, move the whole body: listed, no limits).
   */
  _entries() {
    const c = this.companion;
    this._entryMap = new Map();
    if (!c.model || !c.minorBone) {
      const list = TREE.map(([key, depth]) => ({ key, depth, label: JOINT_NAMES[key], parent: depth ? TREE.slice(0, TREE.findIndex(t => t[0] === key)).reverse().find(t => t[1] === depth - 1)[0] : null, children: [], limited: LIMITED.includes(key), minor: false }));
      for (const e of list) this._entryMap.set(e.key, e);
      return list;
    }
    const jointOf = new Map(Object.entries(c.bones).filter(([, b]) => b).map(([j, b]) => [b, j]));
    const aboveHips = new Set();
    for (let b = c.bones.hips?.parent; b?.isBone; b = b.parent) aboveHips.add(b);
    const out = [];
    const seen = new Set();
    const walk = (bone, depth, parent) => {
      const joint = jointOf.get(bone);
      const key = joint ?? (bone.name ? `x:${bone.name}` : null);
      let entry = null;
      if (key && !seen.has(key)) {
        seen.add(key);
        const minor = !joint;
        entry = {
          key, depth, parent,
          label: joint ? `${JOINT_NAMES[joint]} · ${bone.name}` : bone.name,
          children: [],
          limited: joint ? LIMITED.includes(joint) : !aboveHips.has(bone) && !!c.minorBone(key),
          minor, bone
        };
        if (aboveHips.has(bone)) entry.label += ' · moves the whole body';
        out.push(entry);
        if (parent) this._entryMap.get(parent)?.children.push(key);
        this._entryMap.set(key, entry);
      }
      for (const child of bone.children) if (child.isBone) walk(child, entry ? depth + 1 : depth, entry ? key : parent);
    };
    const roots = [];
    c.model.traverse(node => { if (node.isBone && !node.parent?.isBone) roots.push(node); });
    for (const root of roots) walk(root, 0, null);
    // Controls (the chin / eye dots of the headset's Fine joints): values, not bones, listed under the head.
    const rig = c.fineRig;
    const head = out.findIndex(e => e.key === 'head');
    if (rig && head >= 0) {
      const controls = [];
      if (rig.hasMouth) controls.push({ key: 'f:mouth', label: `Chin · mouth open${rig.jaw ? ` · ${rig.jaw.name}` : ' (face shape)'}` });
      if (rig.eyes?.length) controls.push({ key: 'f:eyes', label: `Eyes · look${rig.eyes.length ? ` · ${rig.eyes.map(e => e.bone.name).join(', ')}` : ''}` });
      const list = controls.map(e => ({ ...e, depth: out[head].depth + 1, parent: 'head', children: [], limited: true, minor: false, control: true }));
      out.splice(head + 1, 0, ...list);
      for (const e of list) { this._entryMap.set(e.key, e); out[head].children.push(e.key); }
    }
    return out;
  }

  _entry(key) { return this._entryMap?.get(key) ?? this.entries?.find(e => e.key === key) ?? null; }
  _name(key) { return isMinor(key) ? key.slice(2) : JOINT_NAMES[key]; }
  _group(key) { return isMinor(key) ? this.companion.minorBone?.(key)?.group ?? null : null; }
  _lim(key) { return this.limits.of(this.pkg, key, this._group(key)); }
  /** The model bone behind a tree entry (body joint or minor bone), or null (wireframe, controls). */
  _bone(key) {
    const e = this._entry(key);
    if (!e || e.control || !this.companion.model) return null;
    return e.minor ? e.bone ?? null : this.companion.bones?.[key] ?? null;
  }
  _moved(key) { const b = this._bone(key); return !!b?.name && this.limits.offset(this.pkg, b.name).some(n => n !== 0); }
  _unlocked(key) { const b = this._bone(key); return !!b?.name && Object.keys(this.limits.moveOf(this.pkg, b.name)).length > 0; }
  _isChanged(key, axis) { const e = this._entry(key); return !!e?.limited && !e.control && this.limits.isChanged(this.pkg, key, axis, this._group(key)); }
  _axisInfo(key, axis) { return isMinor(key) ? MINOR_AXES[axis] : axisInfo(key, axis); }
  _otherSide(key) {
    if (!isMinor(key)) return otherSide(key);
    const other = otherBoneName(key.slice(2), name => !!this.companion.minorBone?.(`x:${name}`));
    return other ? `x:${other}` : null;
  }

  /**
   * Clothes filter: false for a minor bone when everything it (and the bones below it) moves is
   * hidden, i.e. the clothes it belongs to are taken off. Body joints always show.
   */
  _clothesShown(key) {
    const entry = this._entry(key);
    if (!entry?.minor || !entry.bone || !this.companion.boneShown) return true;
    if (!this._clothesCache.has(key)) this._clothesCache.set(key, this.companion.boneShown(entry.bone));
    return this._clothesCache.get(key);
  }

  /** Shown in the tree: not filtered out by the clothes, and every ancestor that is a minor bone is opened (body joints always are). */
  _visible(key) {
    if (!this._clothesShown(key)) return false;
    for (let e = this._entry(key); e?.parent; e = this._entry(e.parent)) {
      const p = this._entry(e.parent);
      if (p.minor && !this.expanded.has(p.key)) return false;
    }
    return true;
  }

  /** Open every branch down to this joint. */
  _reveal(key) {
    for (let e = this._entry(key); e?.parent; e = this._entry(e.parent)) this.expanded.add(e.parent);
  }

  _resize() {
    if (!this.renderer) return;
    const stage = this.$('#rig-stage');
    const width = stage.clientWidth || 320, height = stage.clientHeight || 360;
    this.renderer.setSize(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.render();
  }

  _buildDots() {
    const geometry = new THREE.SphereGeometry(1, 12, 10);
    this.dots = this.entries.map(({ key: joint }) => {
      const dot = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: sideColor(joint), depthTest: false, transparent: true, opacity: 0.9 }));
      dot.renderOrder = 10;
      dot.userData.joint = joint;
      this.scene.add(dot);
      return dot;
    });
  }

  _placeDots() {
    const r = this.height * 0.014;
    this.companion.root.updateMatrixWorld(true);
    for (const dot of this.dots) {
      const joint = dot.userData.joint;
      const entry = this._entry(joint);
      const selected = joint === this.selected;
      dot.visible = !this.sliding && this.dotsOn && (this._visible(joint) || (selected && this._clothesShown(joint)));
      if (!dot.visible) continue;
      if (entry.control) this.companion.fineRig.pointWorld(joint.slice(2), this.companion.fineValues(), dot.position);
      else if (entry.minor && entry.bone) entry.bone.getWorldPosition(dot.position);
      else this.companion._jointWorld(joint, dot.position);
      const changed = AXES.some(axis => this._isChanged(joint, axis)) || this._moved(joint) || this._unlocked(joint);
      dot.material.color.setHex(selected ? 0xfde047 : changed ? 0xfbbf24 : sideColor(joint));
      dot.material.opacity = !entry.limited ? 0.45 : 0.9;
      if (entry.control && !selected) dot.material.color.setHex(0xc084fc);
      const size = (entry.minor ? r * 0.55 : entry.control ? r * 0.8 : r) * this._viewScale(dot.position);
      dot.scale.setScalar(selected ? size * 1.7 : size);
    }
  }

  /** Dots keep the size they have at the first framing however far you zoom in or out. */
  _viewScale(point) {
    const ref = this._refDistance ?? this.height * 2.2;
    return THREE.MathUtils.clamp(this.camera.position.distanceTo(point) / ref, 0.05, 8);
  }

  _pick(event) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const pointer = new THREE.Vector2(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(pointer, this.camera);
    let best = null;
    for (const dot of this.dots) {
      if (!dot.visible || !this._entry(dot.userData.joint)?.limited) continue;
      const reach = Math.max(dot.scale.x * 3, this.height * 0.012); // fingers are bigger than dots
      const distance = this.raycaster.ray.distanceToPoint(dot.position);
      if (distance < reach && (!best || distance / reach < best.score)) best = { joint: dot.userData.joint, score: distance / reach };
    }
    return best?.joint ?? null;
  }

  /** The preview pose: the standing pose with every "Try" value on top. */
  _pose() {
    const c = this.companion;
    const body = Object.entries(this.tries).filter(([joint]) => !isMinor(joint) && !joint.startsWith('f:'));
    const fine = Object.fromEntries(Object.entries(this.tries).filter(([joint]) => joint.startsWith('f:')).map(([joint, v]) => [joint.slice(2), v]));
    c.setHeld(Object.fromEntries(body.map(([joint, a]) => [joint, compose(a).toArray()])), undefined, fine);
    c._applyPoseTargets(c._clock);
    c._snapToTargets();
    c.update(0);
    this._applyMinorTries();
  }

  /** Minor bones' Try values go straight onto the bones (after the rigs have set them). */
  _applyMinorTries() {
    const c = this.companion;
    for (const [key, a] of Object.entries(this.tries)) {
      const m = isMinor(key) && c.minorBone?.(key);
      if (m) m.bone.quaternion.copy(c.minorRotation(key, a));
    }
    c.root.updateMatrixWorld(true);
  }

  /** With limits on, every Try value is kept inside its joint's range. */
  _clampTries() {
    for (const [key, a] of Object.entries(this.tries)) {
      const e = this._entry(key);
      if (!e?.limited || e.control) continue;
      const { x, z, y } = clampAngles(a, this._lim(key));
      this.tries[key] = { x, z, y };
    }
  }

  /** Where a joint is now ({ x, z, y } degrees): its Try values, else the standing pose's. */
  angles(joint) {
    if (this.tries[joint]) return this.tries[joint];
    return isMinor(joint) ? this.companion.minorAngles(joint) : decompose(this.companion._current[joint]);
  }

  // ----------------------------------------------------------------- arcs --
  _clearArcs() {
    for (const child of [...(this.arcs?.children ?? [])]) {
      this.arcs.remove(child);
      child.traverse(node => { node.geometry?.dispose(); node.material?.dispose(); });
    }
  }

  /** Coloured fans for each axis's range, in the joint's parent frame, and a needle where the bone points now. */
  _drawArcs() {
    this._clearArcs();
    const joint = this.selected;
    this._drawMoveLines(joint);
    if (!this._entry(joint)?.limited || this._entry(joint).control) return;
    const c = this.companion;
    const frame = new THREE.Group();
    let rest, radius;
    if (isMinor(joint)) {
      // The bone's own frame at rest (+Y along the bone), in its parent's space.
      const m = c.minorBone(joint);
      m.bone.parent.updateWorldMatrix(true, false);
      m.bone.parent.getWorldQuaternion(frame.quaternion).multiply(m.rest).multiply(m.frame);
      m.bone.getWorldPosition(frame.position);
      rest = new THREE.Vector3(0, 1, 0);
      const scale = m.bone.getWorldScale(new THREE.Vector3()).x;
      radius = THREE.MathUtils.clamp(m.length * scale * 1.3, this.height * 0.025, this.height * 0.08);
    } else {
      const node = c.joints[joint];
      node.parent.updateWorldMatrix(true, false);
      node.parent.getWorldQuaternion(frame.quaternion);
      c._jointWorld(joint, frame.position);
      rest = new THREE.Vector3(0, UP_JOINTS.has(joint) ? 1 : -1, 0);
      radius = this.height * (joint.endsWith('Hand') || joint.endsWith('Foot') || joint === 'head' ? 0.08 : 0.13);
    }
    const limits = this._lim(joint);
    for (const axis of AXES) {
      const [a, b] = limits[axis];
      const from = axis === 'y' ? new THREE.Vector3(0, 0, 1) : rest; // twist: round the bone, from its front
      const r = axis === 'y' ? radius * 0.5 : radius;
      const steps = Math.max(2, Math.ceil((b - a) / 4));
      const points = [];
      for (let i = 0; i <= steps; i++) points.push(from.clone().applyAxisAngle(AXIS_VECTORS[axis], (a + (b - a) * i / steps) * DEG).multiplyScalar(r));
      const fan = [];
      for (let i = 0; i < steps; i++) fan.push(0, 0, 0, ...points[i].toArray(), ...points[i + 1].toArray());
      const color = new THREE.Color(AXIS_COLORS[axis]);
      const mesh = new THREE.Mesh(
        new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(fan, 3)),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthTest: false, depthWrite: false })
      );
      const outline = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), ...points, new THREE.Vector3()]),
        new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true })
      );
      mesh.renderOrder = outline.renderOrder = 8;
      frame.add(mesh, outline);
    }
    // Needle: where the bone points with the Try values (red if outside the limits).
    const now = this.angles(joint);
    const inside = clampAngles(now, limits).over < 0.5;
    const tip = rest.clone().applyQuaternion(compose(now)).multiplyScalar(radius * 1.2);
    const twist = new THREE.Vector3(0, 0, 1).applyAxisAngle(AXIS_VECTORS.y, now.y * DEG).multiplyScalar(radius * 0.6);
    const needle = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), tip, new THREE.Vector3(), twist]),
      new THREE.LineBasicMaterial({ color: inside ? 0xffffff : 0xef4444, depthTest: false, transparent: true })
    );
    needle.renderOrder = 9;
    frame.add(needle);
    this.arcs.add(frame);
  }

  /** Unlocked moves of the picked bone: a line per axis over its range (red left/right, green up/down, blue back/front). */
  _drawMoveLines(joint) {
    const bone = this._bone(joint);
    if (!bone?.name || !this.companion.moveFrame) return;
    this.companion._applyOffsets?.();
    const frame = this.companion.moveFrame(bone.name);
    if (!frame) return;
    const colors = { x: AXIS_COLORS.x, y: AXIS_COLORS.y, z: AXIS_COLORS.z };
    for (const [axis, { range, unit }] of Object.entries(frame.axes)) {
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([frame.origin.clone().addScaledVector(unit, range[0]), frame.origin.clone().addScaledVector(unit, range[1])]),
        new THREE.LineBasicMaterial({ color: colors[axis], depthTest: false, transparent: true })
      );
      line.renderOrder = 9;
      line.userData.moveAxis = axis;
      this.arcs.add(line);
    }
  }

  render() {
    if (!this.renderer || !this.companion || !this.dots?.length) return;
    this._placeDots();
    this.arcs.visible = !this.sliding;
    this.renderer.render(this.scene, this.camera);
  }

  // ------------------------------------------------------------------ DOM --
  select(joint) {
    const entry = this._entry(joint);
    if (!entry?.limited || !this._clothesShown(joint)) return;
    this.selected = joint;
    this._reveal(joint);
    if (entry.minor && entry.children.length) this.expanded.add(joint); // show what's below it too
    this._refresh();
  }

  _header() {
    this.$('#rig-title').textContent = `Rig · ${this.name}`;
    const on = this.limitsOn();
    const button = this.$('#rig-limits');
    button.textContent = on ? 'Limits: on' : 'Limits: off';
    button.classList.toggle('on', on);
    const dots = this.$('#rig-dots');
    dots.textContent = this.dotsOn ? 'Dots: on' : 'Dots: off';
    dots.classList.toggle('on', this.dotsOn);
  }

  _refresh() {
    this._clothes();
    this._tree();
    this._panel();
    this._drawArcs();
    this.render();
    const caption = this.$('#rig-caption');
    const j = this.selected;
    if (this._entry(j)?.control) { caption.textContent = `${this._entry(j).label.split(' · ')[0]}: a control (the purple dot), not a bone limit. Slide to try it. Tap a dot to pick a joint; drag to turn, pinch to zoom.`; return; }
    caption.textContent = `${this._name(j)}: red = ${this._axisInfo(j, 'x').name.toLowerCase()}, blue = ${this._axisInfo(j, 'z').name.toLowerCase()}, green = twist. Tap a dot to pick a joint (▸ opens a branch); drag to turn, pinch to zoom.`;
  }

  _tree() {
    const tree = this.$('#rig-tree');
    const count = key => { const e = this._entry(key); return e.children.reduce((n, k) => n + (this._clothesShown(k) ? 1 + count(k) : 0), 0); };
    const rows = this.entries.filter(e => this._visible(e.key)).map(({ key: joint, depth, label, minor, children, limited }) => {
      const row = document.createElement('div');
      row.className = 'rig-row';
      row.style.paddingLeft = `${Math.min(depth, 10) * 12}px`;
      if (minor && children.some(k => this._clothesShown(k))) {
        const open = this.expanded.has(joint);
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'rig-toggle';
        toggle.dataset.toggle = joint;
        toggle.textContent = open ? '▾' : `▸ ${count(joint)}`;
        toggle.title = open ? 'Close this branch' : 'Open this branch';
        toggle.addEventListener('click', () => {
          if (this.expanded.has(joint)) this.expanded.delete(joint); else this.expanded.add(joint);
          this._tree();
          this.render();
        });
        row.append(toggle);
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `rig-node${minor ? ' minor' : ''}`;
      button.dataset.joint = joint;
      const changed = AXES.some(axis => this._isChanged(joint, axis)) || this._moved(joint) || this._unlocked(joint);
      button.textContent = `${depth ? '└ ' : ''}${label}${!limited ? ' · no limits' : ''}${changed ? ' •' : ''}`;
      button.disabled = !limited;
      button.classList.toggle('selected', joint === this.selected);
      button.classList.toggle('changed', changed);
      button.addEventListener('click', () => {
        this.select(joint);
        this.$('.rig-side').scrollTo?.({ top: 0, behavior: 'smooth' }); // its sliders are at the top
      });
      row.append(button);
      return row;
    });
    tree.replaceChildren(...rows);
  }

  /** Clothes filter: a button per garment (on = worn); taking one off hides the bones that only move it. */
  _clothes() {
    const box = this.$('#rig-clothes');
    const head = this.$('#rig-clothes-head');
    const garments = this.companion.garments ?? [];
    box.hidden = head.hidden = !garments.length;
    if (!garments.length) return box.replaceChildren();
    const chips = garments.map(garment => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'rig-garment';
      button.dataset.garment = garment.id;
      const worn = this.companion.isWorn(garment.id);
      button.classList.toggle('on', worn);
      button.setAttribute('aria-pressed', worn);
      button.textContent = `${worn ? '✓ ' : ''}${garment.label}`;
      button.addEventListener('click', () => this.setGarment(garment.id, !this.companion.isWorn(garment.id)));
      return button;
    });
    const off = garments.filter(g => !this.companion.isWorn(g.id)).length;
    if (off) {
      const all = document.createElement('button');
      all.type = 'button';
      all.className = 'rig-garment quiet';
      all.id = 'rig-clothes-all';
      all.textContent = 'All on';
      all.addEventListener('click', () => { for (const g of garments) this.setGarment(g.id, true, false); this._afterClothes(); });
      chips.push(all);
    }
    const hidden = this.entries.filter(e => !this._clothesShown(e.key)).length;
    const note = document.createElement('p');
    note.className = 'rig-clothes-note';
    note.id = 'rig-clothes-note';
    note.textContent = hidden ? `${hidden} bone${hidden === 1 ? '' : 's'} of clothes taken off hidden. (Only in this view.)` : 'Take clothes off to hide their bones. (Only in this view.)';
    box.replaceChildren(...chips, note);
  }

  /** Put a garment on / take it off in this view (the character in the room keeps its clothes). */
  setGarment(id, worn, refresh = true) {
    if (!this.companion) return;
    this.companion.setGarment(id, worn);
    this._clothesCache.clear();
    if (refresh) this._afterClothes();
  }

  _afterClothes() {
    if (!this._clothesShown(this.selected)) {
      // The picked bone went with the clothes: pick the nearest joint above it that is still there.
      let e = this._entry(this.selected);
      while (e && !(e.limited && this._clothesShown(e.key))) e = this._entry(e.parent);
      this.selected = e?.key ?? 'lUpperArm';
    }
    this._refresh();
  }

  _panel() {
    const joint = this.selected;
    const panel = this.$('#rig-joint');
    if (this._entry(joint)?.control) return this._controlPanel(joint, panel);
    const limits = this._lim(joint);
    const now = this.angles(joint);
    const title = document.createElement('p');
    title.className = 'rig-joint-title';
    title.textContent = isMinor(joint) ? `${this._name(joint)}${this._group(joint) ? ` · ${this._group(joint)}` : ''}` : JOINT_NAMES[joint];
    const blocks = AXES.map(axis => {
      const info = this._axisInfo(joint, axis);
      const block = document.createElement('div');
      block.className = 'rig-axis';
      block.dataset.axis = axis;
      block.style.setProperty('--axis', AXIS_COLORS[axis]);
      const head = document.createElement('div');
      head.className = 'rig-axis-head';
      const [min, max] = limits[axis];
      head.innerHTML = `<b></b><span></span>`;
      head.firstChild.textContent = `${info.name}${this._isChanged(joint, axis) ? ' (changed)' : ''}`;
      head.lastChild.textContent = `${info.min} ${min}° … ${info.max} ${max}°`;
      const slider = (kind, label, value) => {
        const row = document.createElement('label');
        row.className = `rig-slider ${kind}`;
        const text = document.createElement('span');
        text.textContent = label;
        const input = document.createElement('input');
        Object.assign(input, { type: 'range', min: -180, max: 180, step: 1, value: Math.round(value) });
        input.dataset.axis = axis;
        input.dataset.kind = kind;
        const out = document.createElement('output');
        out.textContent = `${Math.round(value)}°`;
        input.addEventListener('pointerdown', () => { this.sliding = true; this.render(); });
        input.addEventListener('input', () => { this.sliding = true; this._slide(joint, axis, kind, +input.value, block); });
        input.addEventListener('change', () => { this.sliding = false; this._refresh(); });
        row.append(text, input, out);
        return row;
      };
      block.append(head, slider('try', 'Try', now[axis]), slider('min', `${info.min} (from)`, min), slider('max', `${info.max} (to)`, max));
      return block;
    });
    const actions = document.createElement('div');
    actions.className = 'row';
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'quiet';
    reset.id = 'rig-reset-joint';
    reset.textContent = 'Default';
    reset.disabled = !AXES.some(axis => this._isChanged(joint, axis));
    reset.addEventListener('click', () => { this.limits.reset(this.pkg.id, joint); this.report(`${this._name(joint)}: default limits.`); });
    actions.append(reset);
    const other = this._otherSide(joint);
    if (other) {
      const mirror = document.createElement('button');
      mirror.type = 'button';
      mirror.id = 'rig-mirror';
      const otherName = isMinor(other) ? this._name(other) : JOINT_NAMES[other].toLowerCase();
      mirror.textContent = `Copy to ${otherName}`;
      mirror.addEventListener('click', () => { this.limits.mirrorJoint(this.pkg, joint, other, this._group(joint)); this.limits.mirrorBone(this.pkg, this._bone(joint)?.name, this._bone(other)?.name); this.report(`${isMinor(other) ? otherName : JOINT_NAMES[other]} now mirrors ${isMinor(joint) ? this._name(joint) : JOINT_NAMES[joint].toLowerCase()} (limits, location and moves).`); });
      actions.append(mirror);
    }
    const location = this._locationBlock(joint);
    panel.replaceChildren(title, ...blocks, ...(location ? [location] : []), actions);
  }

  /**
   * Location: move the bone up to ±40 mm along the character's own axes (saved straight away, used by
   * every companion of this character). Skin round it follows; bones below it move with it.
   */
  _locationBlock(joint) {
    const bone = this._bone(joint);
    if (!bone?.name || !this.companion.boneRestBasis?.(bone)) return null;
    const block = document.createElement('div');
    block.className = 'rig-axis rig-location';
    block.style.setProperty('--axis', '#f59e0b');
    const head = document.createElement('div');
    head.className = 'rig-axis-head';
    head.innerHTML = '<b></b><span></span>';
    head.firstChild.textContent = `Location${this._moved(joint) ? ' (moved)' : ''}`;
    head.lastChild.textContent = `mm, up to ±${MAX_OFFSET} · ${bone.name}`;
    head.firstChild.textContent += this._unlocked(joint) ? ' · animates' : '';
    const value = [...this.limits.offset(this.pkg, bone.name)];
    const rows = [['Left / right', '+ = its left'], ['Up / down', '+ = up'], ['Back / front', '+ = forward']].map(([label, hint], i) => {
      const row = document.createElement('label');
      row.className = 'rig-slider';
      row.title = hint;
      const text = document.createElement('span');
      text.textContent = label;
      const input = Object.assign(document.createElement('input'), { type: 'range', min: -MAX_OFFSET, max: MAX_OFFSET, step: 0.5, value: value[i] });
      input.dataset.offset = String(i);
      const out = document.createElement('output');
      out.textContent = `${value[i]}`;
      input.addEventListener('pointerdown', () => { this.sliding = true; this.render(); });
      input.addEventListener('input', () => {
        this.sliding = true;
        value[i] = +input.value;
        out.textContent = `${value[i]}`;
        const onChange = this.limits.onChange;
        this.limits.onChange = () => {}; // no full redraw mid-drag
        this.limits.setOffset(this.pkg.id, bone.name, value);
        this.limits.onChange = onChange;
        this._pose();
        this.render();
      });
      input.addEventListener('change', () => { this.sliding = false; this._refresh(); });
      row.append(text, input, out);
      return row;
    });
    const centre = document.createElement('button');
    centre.type = 'button';
    centre.className = 'quiet';
    centre.id = 'rig-offset-reset';
    centre.textContent = 'Back to where the model has it';
    centre.disabled = !this._moved(joint);
    centre.addEventListener('click', () => { this.limits.setOffset(this.pkg.id, bone.name, [0, 0, 0]); this.report(`${bone.name}: back where the model has it.`); });
    block.append(head, ...rows, centre, this._moveBlock(bone));
    return block;
  }

  /**
   * Animate moves: every axis locked until unlocked here; then the headset's Animate → Move bones shows this
   * bone with a line along each unlocked axis, over the range set here (mm from where the bone sits).
   */
  _moveBlock(bone) {
    const wrap = document.createElement('div');
    wrap.className = 'rig-move';
    const title = document.createElement('div');
    title.className = 'rig-axis-head';
    title.innerHTML = '<b>Animate moves</b><span></span>';
    title.lastChild.textContent = 'locked unless unlocked · MR: Animate → Move bones';
    wrap.append(title);
    const axes = this.limits.moveOf(this.pkg, bone.name);
    for (const axis of MOVE_AXES) {
      const range = axes[axis];
      const row = document.createElement('div');
      row.className = 'rig-move-axis';
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.id = `rig-move-${axis}`;
      toggle.className = range ? 'on' : 'quiet';
      toggle.textContent = `${range ? '🔓' : '🔒'} ${MOVE_NAMES[axis]}`;
      toggle.style.setProperty('--axis', AXIS_COLORS[axis]);
      toggle.addEventListener('click', () => {
        this.limits.setMoveAxis(this.pkg, bone.name, axis, range ? null : [-DEFAULT_MOVE, DEFAULT_MOVE]);
        this.report(range ? `${bone.name}: ${MOVE_NAMES[axis].toLowerCase()} locked.` : `${bone.name}: ${MOVE_NAMES[axis].toLowerCase()} unlocked (±${DEFAULT_MOVE} mm). In the headset: Animate → Move bones.`);
      });
      row.append(toggle);
      if (range) {
        const value = [...range];
        [['from', -MAX_MOVE, 0, 0], ['to', 0, MAX_MOVE, 1]].forEach(([label, min, max, i]) => {
          const slider = document.createElement('label');
          slider.className = 'rig-slider';
          slider.style.setProperty('--axis', AXIS_COLORS[axis]);
          const text = document.createElement('span');
          text.textContent = label === 'from' ? (axis === 'x' ? 'Right' : axis === 'y' ? 'Down' : 'Back') : (axis === 'x' ? 'Left' : axis === 'y' ? 'Up' : 'Front');
          const input = Object.assign(document.createElement('input'), { type: 'range', min, max, step: 1, value: Math.abs(value[i]) * (i ? 1 : -1) });
          if (!i) { input.min = 0; input.max = MAX_MOVE; input.value = -value[0]; } // both sliders: further to the right = further
          input.dataset.move = `${axis}${i}`;
          const out = document.createElement('output');
          out.textContent = `${Math.abs(value[i])}`;
          input.addEventListener('input', () => {
            value[i] = i ? +input.value : -input.value;
            out.textContent = `${Math.abs(value[i])}`;
            const onChange = this.limits.onChange;
            this.limits.onChange = () => {};
            this.limits.setMoveAxis(this.pkg, bone.name, axis, value);
            this.limits.onChange = onChange;
            this._drawArcs();
            this.render();
          });
          input.addEventListener('change', () => this._refresh());
          slider.append(text, input, out);
          row.append(slider);
        });
      }
      wrap.append(row);
    }
    return wrap;
  }

  /** Chin / eyes: Try sliders for the control's values (what the headset's purple dot sets). */
  _controlPanel(key, panel) {
    const c = this.companion;
    const values = this.tries[key] ?? c.fineValues()[key.slice(2)] ?? (key === 'f:eyes' ? [0, 0] : [0]);
    const title = document.createElement('p');
    title.className = 'rig-joint-title';
    title.textContent = key === 'f:mouth' ? 'Chin (mouth)' : 'Eyes';
    const note = document.createElement('p');
    note.className = 'rig-clothes-note';
    note.textContent = key === 'f:mouth'
      ? `Opens the mouth with ${c.fineRig.jaw ? `the jaw bone ${c.fineRig.jaw.name}` : 'the face shape (morph)'}. In the headset: Fine joints, grab the chin dot.`
      : 'Turns the eyes together (±30° sideways, ±20° up / down). In the headset: Fine joints, grab the eye dot.';
    const sliders = (key === 'f:mouth' ? [['Open', 0, 100, 100, '%']] : [['Left / right', -30, 30, 1, '°'], ['Up / down', -20, 20, 1, '°']]).map(([label, min, max, scale, unit], i) => {
      const row = document.createElement('label');
      row.className = 'rig-slider try';
      row.style.setProperty('--axis', '#c084fc');
      const text = document.createElement('span');
      text.textContent = label;
      const input = Object.assign(document.createElement('input'), { type: 'range', min, max, step: 1, value: Math.round(values[i] * scale) });
      input.dataset.control = String(i);
      const out = document.createElement('output');
      out.textContent = `${input.value}${unit}`;
      input.addEventListener('pointerdown', () => { this.sliding = true; this.render(); });
      input.addEventListener('change', () => { this.sliding = false; this.render(); });
      input.addEventListener('input', () => {
        this.sliding = true;
        const next = [...(this.tries[key] ?? values)];
        next[i] = +input.value / scale;
        this.tries[key] = next;
        out.textContent = `${input.value}${unit}`;
        this._pose();
        this.render();
      });
      row.append(text, input, out);
      return row;
    });
    const block = document.createElement('div');
    block.className = 'rig-axis';
    block.style.setProperty('--axis', '#c084fc');
    block.append(...sliders);
    panel.replaceChildren(title, note, block);
  }

  /** A slider moved: Try turns the joint in the preview; from / to change the limit (saved straight away). */
  _slide(joint, axis, kind, value, block) {
    if (kind === 'try') {
      let a = { ...this.angles(joint), [axis]: value };
      if (this.limitsOn()) {
        // Limits on: the joint stops at its range, as when posing by hand in the headset.
        const { x, z, y } = clampAngles(a, this._lim(joint));
        a = { x, z, y };
        for (const other of block.parentNode.querySelectorAll('input[data-kind=try]')) {
          other.value = Math.round(a[other.dataset.axis]);
          other.nextSibling.textContent = `${other.value}°`;
        }
        value = Math.round(a[axis]);
      }
      this.tries[joint] = a;
      this._pose();
    } else {
      const range = [...this._lim(joint)[axis]];
      if (kind === 'min') range[0] = value; else range[1] = value;
      // The other end gives way rather than crossing.
      if (range[0] > range[1]) { if (kind === 'min') range[1] = value; else range[0] = value; }
      const onChange = this.limits.onChange;
      this.limits.onChange = () => {}; // no full redraw mid-drag (it would replace the slider under the finger)
      this.limits.set(this.pkg.id, joint, axis, range);
      this.limits.onChange = onChange;
      if (this.limitsOn() && this.tries[joint]) {
        this._clampTries();
        this._pose();
        const t = block.querySelector('input[data-kind=try]');
        t.value = Math.round(this.tries[joint][axis]);
        t.nextSibling.textContent = `${t.value}°`;
      }
      const other = block.querySelector(`input[data-kind=${kind === 'min' ? 'max' : 'min'}]`);
      other.value = range[kind === 'min' ? 1 : 0];
      other.nextSibling.textContent = `${other.value}°`;
      const info = this._axisInfo(joint, axis);
      block.querySelector('.rig-axis-head span').textContent = `${info.min} ${range[0]}° … ${info.max} ${range[1]}°`;
    }
    const input = block.querySelector(`input[data-kind=${kind}]`);
    input.nextSibling.textContent = `${value}°`;
    const limits = this._lim(joint);
    const tryInput = block.querySelector('input[data-kind=try]');
    tryInput.classList.toggle('outside', +tryInput.value < limits[axis][0] || +tryInput.value > limits[axis][1]);
    this._drawArcs();
    this.render();
  }

  // ------------------------------------------------------- export / import --
  async exportLimits() {
    const data = this.limits.export(this.pkg);
    const text = JSON.stringify(data, null, 1);
    const fileName = `${this.name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'character'}-limits.json`;
    const file = new File([text], fileName, { type: 'application/json' });
    this.lastExport = text;
    try {
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: `Joint limits: ${this.name}` });
        return this.report(`Shared ${fileName}. On the other device: Rig view → Import… and pick it.`);
      }
    } catch (error) {
      if (error?.name === 'AbortError') return;
    }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = fileName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
    this.report(`Saved ${fileName} (${Object.keys(data.limits).length} changed joint${Object.keys(data.limits).length === 1 ? '' : 's'}). On the other device: Rig view → Import… and pick it.`);
  }

  async importLimits(text) {
    let data;
    try { data = JSON.parse(text); } catch { return this.report('That file isn\'t a limits file (not JSON).'); }
    if (data?.packageId !== this.pkg.id && data?.name && data.name !== this.name
      && !confirm(`These limits were made for "${data.name}". Use them for "${this.name}"?`)) return;
    try {
      const joints = this.limits.import(data, this.pkg);
      this.report(joints ? `Imported limits for ${joints} joint${joints === 1 ? '' : 's'} onto "${this.name}".` : `"${this.name}" is back on the default limits (the file had no changes).`);
    } catch (error) {
      this.report(`Couldn't import: ${error.message}.`);
    }
  }
}
