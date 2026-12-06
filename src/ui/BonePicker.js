import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

// Colours by side: the character's left, right, and the middle of the body.
const SIDE_COLORS = { l: 0x38bdf8, r: 0xf87171, c: 0x4ade80 };
const sideOf = joint => (/^l[A-Z]/.test(joint) ? 'l' : /^r[A-Z]/.test(joint) ? 'r' : 'c');

/**
 * A small 3D view for the bone form in the side panel: the model as a
 * see-through ghost with every bone drawn as a dot on top. Hover a dot to
 * read its name; click it to assign it to the joint being picked. Drag to
 * turn the view, scroll or pinch to zoom.
 *
 * It renders only when something changes, with its own WebGL canvas, and
 * borrows the model object: dispose() puts it back where it was.
 */
export class BonePicker {
  constructor(container, caption) {
    this.container = container;
    this.caption = caption;
    this.onPick = () => {};
    this.assigned = new Map(); // bone name -> joint
    this.active = null;
    this.hovered = null;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.autoClear = false;
    container.replaceChildren(this.renderer.domElement);
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
    this.ghostScene = new THREE.Scene();
    this.ghostScene.overrideMaterial = new THREE.MeshBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.18, depthWrite: false });
    this.boneScene = new THREE.Scene();
    this.floorScene = new THREE.Scene(); // a floor grid, so the model stands in a room
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.addEventListener('change', () => this.render());
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();

    const canvas = this.renderer.domElement;
    let down = null;
    canvas.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
    canvas.addEventListener('pointermove', e => this._hover(e));
    canvas.addEventListener('pointerleave', () => { this.hovered = null; this._refresh(); });
    canvas.addEventListener('pointerup', e => {
      // A click, not the end of a drag to turn the view.
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 6) this._click(e);
      down = null;
    });
    this._resizeObserver = new ResizeObserver(() => this._resize());
    this._resizeObserver.observe(container);
  }

  /** Show a model. faceZ: +1 if the character faces +Z, -1 if it faces -Z. */
  show(model, { faceZ = 1 } = {}) {
    this._restore();
    this.model = model;
    this._parent = model.parent;
    this.ghostScene.add(model);
    model.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(model, true);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const height = Math.max(size.y, size.x, size.z, 1e-3);
    const radius = height * 0.011;

    this.dots = [];
    const geometry = new THREE.SphereGeometry(1, 10, 8);
    const positions = [];
    const bones = [];
    model.traverse(node => { if (node.isBone) bones.push(node); });
    for (const bone of bones) {
      const p = bone.getWorldPosition(new THREE.Vector3());
      const material = new THREE.MeshBasicMaterial({ color: 0xe2e8f0, depthTest: false, transparent: true });
      const dot = new THREE.Mesh(geometry, material);
      dot.position.copy(p);
      dot.scale.setScalar(bone.children.some(c => c.isBone) ? radius : radius * 0.6);
      dot.renderOrder = 2;
      dot.userData.bone = bone.name;
      this.boneScene.add(dot);
      this.dots.push(dot);
      if (bone.parent?.isBone) positions.push(...bone.parent.getWorldPosition(new THREE.Vector3()).toArray(), ...p.toArray());
    }
    const lines = new THREE.LineSegments(
      new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(positions, 3)),
      new THREE.LineBasicMaterial({ color: 0x64748b, depthTest: false, transparent: true, opacity: 0.8 })
    );
    lines.renderOrder = 1;
    this.boneScene.add(lines);
    this._lines = lines;

    if (this._floor) { this.floorScene.remove(this._floor); this._floor.geometry.dispose(); this._floor.material.dispose(); }
    this._floor = new THREE.GridHelper(height * 4, 16, 0x38e8ff, 0x1e3a5f);
    this._floor.position.set(center.x, box.min.y, center.z);
    this.floorScene.add(this._floor);
    this.controls.target.copy(center);
    this.camera.near = height / 100;
    this.camera.far = height * 20;
    this.camera.position.set(center.x + height * 0.35, center.y + height * 0.1, center.z + faceZ * height * 2.1);
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this._resize();
    this._refresh();
  }

  /** joint -> bone name, for colouring. */
  setAssignments(assignments) {
    this.assigned = new Map(Object.entries(assignments).filter(([, bone]) => bone).map(([joint, bone]) => [bone, joint]));
    this._refresh();
  }

  /** The joint the next click assigns, and its label for the caption. */
  setActive(joint, label) {
    this.active = joint;
    this.activeLabel = label;
    this._refresh();
  }

  _resize() {
    // Fills its container (the big stage beside the form); a container
    // without a height gets a portrait view.
    const width = this.container.clientWidth || 300;
    const height = this.container.clientHeight > 100 ? this.container.clientHeight : Math.round(width * 1.2);
    this.renderer.setSize(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.render();
  }

  _pick(event) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    // Dots draw on top of everything, so take the one nearest the ray, not the nearest in depth.
    let best = null;
    for (const dot of this.dots ?? []) {
      const distance = this.raycaster.ray.distanceToPoint(dot.position);
      const reach = dot.scale.x * 2.2;
      if (distance < reach && (!best || distance / reach < best.score)) best = { dot, score: distance / reach };
    }
    return best?.dot.userData.bone ?? null;
  }

  _hover(event) {
    const bone = this._pick(event);
    if (bone === this.hovered) return;
    this.hovered = bone;
    this.renderer.domElement.style.cursor = bone ? 'pointer' : 'grab';
    this._refresh();
  }

  _click(event) {
    const bone = this._pick(event);
    if (bone && this.active) this.onPick(this.active, bone);
  }

  _refresh() {
    for (const dot of this.dots ?? []) {
      const joint = this.assigned.get(dot.userData.bone);
      const color = joint ? SIDE_COLORS[sideOf(joint)] : 0xe2e8f0;
      dot.material.color.setHex(color);
      dot.material.opacity = joint ? 1 : 0.55;
      const big = dot.userData.bone === this.hovered || (joint && joint === this.active);
      dot.material.color.offsetHSL(0, 0, big ? 0.15 : 0);
      dot.scale.setScalar((dot.userData.baseScale ??= dot.scale.x) * (big ? 1.8 : 1));
    }
    if (this.caption) {
      const hoverJoint = this.hovered && this.assigned.get(this.hovered);
      this.caption.textContent = this.hovered
        ? `${this.hovered}${hoverJoint ? ` (mapped to ${this.labels?.[hoverJoint] ?? hoverJoint})` : ''}. Click to use it for ${this.activeLabel ?? 'the chosen joint'}.`
        : this.active ? `Click the bone for: ${this.activeLabel}. Drag to turn, scroll to zoom.` : 'Pick a joint in the list, then click its bone.';
    }
    this.render();
  }

  render() {
    if (!this.model) return;
    this.renderer.clear();
    this.renderer.render(this.floorScene, this.camera);
    this.renderer.render(this.ghostScene, this.camera);
    this.renderer.clearDepth();
    this.renderer.render(this.boneScene, this.camera);
  }

  _restore() {
    if (!this.model) return;
    if (this._parent) this._parent.add(this.model);
    else this.ghostScene.remove(this.model);
    for (const dot of this.dots ?? []) { this.boneScene.remove(dot); dot.material.dispose(); }
    this.dots?.[0]?.geometry.dispose();
    if (this._lines) { this.boneScene.remove(this._lines); this._lines.geometry.dispose(); this._lines.material.dispose(); }
    this.model = null;
    this.dots = [];
  }

  dispose() {
    this._restore();
    this._resizeObserver.disconnect();
    this.controls.dispose();
    this.ghostScene.overrideMaterial.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.container.replaceChildren();
  }
}
