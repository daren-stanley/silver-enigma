import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { LIMITED, AXES, DEG, JOINT_NAMES, axisInfo, decompose, compose, clampAngles, otherSide } from '../companions/jointLimits.js';

const AXIS_COLORS = { x: '#f87171', z: '#60a5fa', y: '#4ade80' };
const AXIS_VECTORS = { x: new THREE.Vector3(1, 0, 0), z: new THREE.Vector3(0, 0, 1), y: new THREE.Vector3(0, 1, 0) };
const UP_JOINTS = new Set(['spine', 'neck', 'head']); // bones that point up at rest (the rest hang down)
// Bone tree: [joint, depth].
const TREE = [['hips', 0], ['spine', 1], ['neck', 2], ['head', 3], ['lUpperArm', 2], ['lForearm', 3], ['lHand', 4], ['rUpperArm', 2], ['rForearm', 3], ['rHand', 4],
  ['lThigh', 1], ['lShin', 2], ['lFoot', 3], ['rThigh', 1], ['rShin', 2], ['rFoot', 3]];
const sideColor = joint => (/^l[A-Z]/.test(joint) ? 0x38bdf8 : /^r[A-Z]/.test(joint) ? 0xf87171 : 0x4ade80);

/**
 * Rig view (2D page, made for a phone): one character on its own 3D stage
 * with a dot on every driver joint, its bone tree, and per joint the range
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
  constructor({ root, library, limits, report = () => {}, limitsOn = () => true, setLimitsOn = () => {} }) {
    this.root = root;
    this.library = library;
    this.limits = limits;
    this.report = report;
    this.limitsOn = limitsOn;
    this.setLimitsOn = setLimitsOn;
    this.$ = selector => root.querySelector(selector);
    this.tries = {};      // joint -> { x, z, y } shown in the preview
    this.selected = null;
    this._onLimits = () => { if (this.pkg) this._refresh(); };

    this.$('#rig-close').addEventListener('click', () => this.close());
    this.$('#rig-limits').addEventListener('click', () => { this.setLimitsOn(!this.limitsOn()); this._header(); });
    this.$('#rig-reset-all').addEventListener('click', () => {
      if (!this.pkg || !confirm(`Put every joint of "${this.name}" back to the default limits?`)) return;
      this.limits.reset(this.pkg.id);
      this.report(`Joint limits of "${this.name}" back to the defaults.`);
    });
    this.$('#rig-untry').addEventListener('click', () => { this.tries = {}; this._pose(); this._refresh(); });
    this.$('#rig-export').addEventListener('click', () => this.exportLimits());
    const file = this.$('#rig-import-file');
    this.$('#rig-import').addEventListener('click', () => { file.value = ''; file.click(); });
    file.addEventListener('change', async () => { if (file.files[0]) await this.importLimits(await file.files[0].text()); });
  }

  get open() { return !!this.pkg; }
  get name() { return this.pkg?.manifest.name ?? this.pkg?.id ?? ''; }

  /** Show a character (package id). */
  show(id) {
    this.close(true);
    const pkg = this.library.get(id);
    if (!pkg) return false;
    this.pkg = pkg;
    this.tries = {};
    this.root.hidden = false;
    document.body.classList.add('rig-open');
    this._setup();
    const companion = this.companion = this.library.create(id, { pose: pkg.poses.stand ? 'stand' : undefined });
    companion.lookAtUser = false;
    companion.breathing = false;
    companion.update(0);
    this.scene.add(companion.root);
    this._frame();
    this._buildDots();
    this.limits.onChange = this._onLimits;
    this.select(this.selected && LIMITED.includes(this.selected) ? this.selected : 'lUpperArm');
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
    this._resize();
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
    this.dots = TREE.map(([joint]) => {
      const dot = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: sideColor(joint), depthTest: false, transparent: true, opacity: 0.9 }));
      dot.renderOrder = 10;
      dot.userData.joint = joint;
      this.scene.add(dot);
      return dot;
    });
  }

  _placeDots() {
    const r = this.height * 0.014;
    for (const dot of this.dots) {
      const joint = dot.userData.joint;
      this.companion._jointWorld(joint, dot.position);
      const selected = joint === this.selected;
      const changed = LIMITED.includes(joint) && AXES.some(axis => this.limits.isChanged(this.pkg, joint, axis));
      dot.material.color.setHex(selected ? 0xfde047 : changed ? 0xfbbf24 : sideColor(joint));
      dot.material.opacity = joint === 'hips' ? 0.45 : 0.9;
      dot.scale.setScalar(selected ? r * 1.7 : r);
    }
  }

  _pick(event) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const pointer = new THREE.Vector2(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(pointer, this.camera);
    let best = null;
    for (const dot of this.dots) {
      if (!LIMITED.includes(dot.userData.joint)) continue;
      const reach = dot.scale.x * 3; // fingers are bigger than dots
      const distance = this.raycaster.ray.distanceToPoint(dot.position);
      if (distance < reach && (!best || distance / reach < best.score)) best = { joint: dot.userData.joint, score: distance / reach };
    }
    return best?.joint ?? null;
  }

  /** The preview pose: the standing pose with every "Try" value on top. */
  _pose() {
    const c = this.companion;
    c.setHeld(Object.fromEntries(Object.entries(this.tries).map(([joint, a]) => [joint, compose(a).toArray()])));
    c._applyPoseTargets(c._clock);
    c._snapToTargets();
    c.update(0);
  }

  /** Where a joint is now ({ x, z, y } degrees): its Try values, else the standing pose's. */
  angles(joint) {
    return this.tries[joint] ?? decompose(this.companion._current[joint]);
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
    if (!LIMITED.includes(joint)) return;
    const c = this.companion;
    const node = c.joints[joint];
    node.parent.updateWorldMatrix(true, false);
    const frame = new THREE.Group();
    node.parent.getWorldQuaternion(frame.quaternion);
    c._jointWorld(joint, frame.position);
    const rest = new THREE.Vector3(0, UP_JOINTS.has(joint) ? 1 : -1, 0);
    const radius = this.height * (joint.endsWith('Hand') || joint.endsWith('Foot') || joint === 'head' ? 0.08 : 0.13);
    const limits = this.limits.for(this.pkg)[joint];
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

  render() {
    if (!this.renderer || !this.companion || !this.dots?.length) return;
    this._placeDots();
    this.renderer.render(this.scene, this.camera);
  }

  // ------------------------------------------------------------------ DOM --
  select(joint) {
    if (joint === 'hips') return;
    this.selected = joint;
    this._refresh();
  }

  _header() {
    this.$('#rig-title').textContent = `Rig · ${this.name}`;
    const on = this.limitsOn();
    const button = this.$('#rig-limits');
    button.textContent = on ? 'Limits: on' : 'Limits: off';
    button.classList.toggle('on', on);
  }

  _refresh() {
    this._tree();
    this._panel();
    this._drawArcs();
    this.render();
    const caption = this.$('#rig-caption');
    caption.textContent = `${JOINT_NAMES[this.selected]}: red = ${axisInfo(this.selected, 'x').name.toLowerCase()}, blue = ${axisInfo(this.selected, 'z').name.toLowerCase()}, green = twist. Tap a dot to pick a joint; drag to turn, pinch to zoom.`;
  }

  _tree() {
    const tree = this.$('#rig-tree');
    tree.replaceChildren(...TREE.map(([joint, depth]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'rig-node';
      button.dataset.joint = joint;
      button.style.paddingLeft = `${8 + depth * 14}px`;
      const changed = LIMITED.includes(joint) && AXES.some(axis => this.limits.isChanged(this.pkg, joint, axis));
      button.textContent = `${depth ? '└ ' : ''}${JOINT_NAMES[joint]}${joint === 'hips' ? ' · no limits' : ''}${changed ? ' •' : ''}`;
      button.disabled = joint === 'hips';
      button.classList.toggle('selected', joint === this.selected);
      button.classList.toggle('changed', changed);
      button.addEventListener('click', () => {
        this.select(joint);
        this.$('.rig-side').scrollTo?.({ top: 0, behavior: 'smooth' }); // its sliders are at the top
      });
      return button;
    }));
  }

  _panel() {
    const joint = this.selected;
    const panel = this.$('#rig-joint');
    const limits = this.limits.for(this.pkg)[joint];
    const now = this.angles(joint);
    const title = document.createElement('p');
    title.className = 'rig-joint-title';
    title.textContent = JOINT_NAMES[joint];
    const blocks = AXES.map(axis => {
      const info = axisInfo(joint, axis);
      const block = document.createElement('div');
      block.className = 'rig-axis';
      block.dataset.axis = axis;
      block.style.setProperty('--axis', AXIS_COLORS[axis]);
      const head = document.createElement('div');
      head.className = 'rig-axis-head';
      const [min, max] = limits[axis];
      head.innerHTML = `<b></b><span></span>`;
      head.firstChild.textContent = `${info.name}${this.limits.isChanged(this.pkg, joint, axis) ? ' (changed)' : ''}`;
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
        input.addEventListener('input', () => this._slide(joint, axis, kind, +input.value, block));
        input.addEventListener('change', () => this._refresh());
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
    reset.disabled = !AXES.some(axis => this.limits.isChanged(this.pkg, joint, axis));
    reset.addEventListener('click', () => { this.limits.reset(this.pkg.id, joint); this.report(`${JOINT_NAMES[joint]}: default limits.`); });
    actions.append(reset);
    const other = otherSide(joint);
    if (other) {
      const mirror = document.createElement('button');
      mirror.type = 'button';
      mirror.id = 'rig-mirror';
      mirror.textContent = `Copy to ${JOINT_NAMES[other].toLowerCase()}`;
      mirror.addEventListener('click', () => { this.limits.mirrorJoint(this.pkg, joint); this.report(`${JOINT_NAMES[other]} now mirrors ${JOINT_NAMES[joint].toLowerCase()}.`); });
      actions.append(mirror);
    }
    panel.replaceChildren(title, ...blocks, actions);
  }

  /** A slider moved: Try turns the joint in the preview; from / to change the limit (saved straight away). */
  _slide(joint, axis, kind, value, block) {
    if (kind === 'try') {
      this.tries[joint] = { ...this.angles(joint), [axis]: value };
      this._pose();
    } else {
      const range = [...this.limits.for(this.pkg)[joint][axis]];
      if (kind === 'min') range[0] = value; else range[1] = value;
      // The other end gives way rather than crossing.
      if (range[0] > range[1]) { if (kind === 'min') range[1] = value; else range[0] = value; }
      const onChange = this.limits.onChange;
      this.limits.onChange = () => {}; // no full redraw mid-drag (it would replace the slider under the finger)
      this.limits.set(this.pkg.id, joint, axis, range);
      this.limits.onChange = onChange;
      const other = block.querySelector(`input[data-kind=${kind === 'min' ? 'max' : 'min'}]`);
      other.value = range[kind === 'min' ? 1 : 0];
      other.nextSibling.textContent = `${other.value}°`;
      const info = axisInfo(joint, axis);
      block.querySelector('.rig-axis-head span').textContent = `${info.min} ${range[0]}° … ${info.max} ${range[1]}°`;
    }
    const input = block.querySelector(`input[data-kind=${kind}]`);
    input.nextSibling.textContent = `${value}°`;
    const limits = this.limits.for(this.pkg)[joint];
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
