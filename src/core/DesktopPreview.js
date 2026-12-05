import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

/**
 * Flat-screen preview so the app can be tried (and tested) outside the
 * headset: a mock room with a sofa and window sill, orbit camera, and
 * click-to-place. Everything here is hidden while an MR session runs.
 */
export class DesktopPreview {
  constructor(runtime, interaction, companions, uiPanels = () => []) {
    this.uiPanels = uiPanels;
    this.runtime = runtime;
    this.interaction = interaction;
    this.companions = companions;
    this.group = new THREE.Group();
    this.surfaces = [];
    runtime.scene.add(this.group);
    runtime.scene.background = new THREE.Color(0x0b1020);
    this._buildRoom();

    this.controls = new OrbitControls(runtime.camera, runtime.renderer.domElement);
    this.controls.target.set(0.4, 0.8, -1.2);
    this.controls.enableDamping = true;
    this.controls.update();

    this.raycaster = new THREE.Raycaster();
    const canvas = runtime.renderer.domElement;
    let down = null;
    canvas.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY }; });
    canvas.addEventListener('pointerup', e => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
      this._click(e);
    });
  }

  _buildRoom() {
    const grid = new THREE.GridHelper(8, 16, 0x334155, 0x1e293b);
    this.group.add(grid);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(8, 8).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ visible: false }));
    this._surface(floor);

    const sofaMat = new THREE.MeshBasicMaterial({ color: 0x475569 });
    const edges = new THREE.LineBasicMaterial({ color: 0x94a3b8 });
    const box = (w, h, d, x, y, z, surface) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), sofaMat);
      mesh.position.set(x, y, z);
      mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry), edges));
      if (surface) this._surface(mesh); else this.group.add(mesh);
      return mesh;
    };
    // Sofa: seat top at 0.42 m
    box(2.0, 0.42, 0.85, 1.9, 0.21, -1.6, true);
    box(2.0, 0.45, 0.2, 1.9, 0.645, -1.95, false);
    box(0.2, 0.2, 0.85, 0.8, 0.52, -1.6, true);
    box(0.2, 0.2, 0.85, 3.0, 0.52, -1.6, true);
    // Window with a sill at 0.9 m
    const frame = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1.2, 1.2, 0.05)), new THREE.LineBasicMaterial({ color: 0x7dd3fc }));
    frame.position.set(-1.6, 1.55, -1.9);
    this.group.add(frame);
    box(1.3, 0.06, 0.3, -1.6, 0.92, -1.75, true);
  }

  _surface(mesh) {
    this.surfaces.push(mesh);
    this.group.add(mesh);
  }

  _click(event) {
    const rect = this.runtime.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.runtime.camera);
    const panels = this.uiPanels().filter(panel => panel.mesh.visible);
    const uiHit = this.raycaster.intersectObjects(panels.map(panel => panel.mesh), false)[0];
    if (uiHit) {
      const panel = uiHit.object.userData.panel;
      panel.click(panel.hitTest(uiHit.uv));
      return;
    }
    const companionHit = this.raycaster.intersectObjects(this.companions.hitTargets(), false)[0];
    if (companionHit) {
      const companion = companionHit.object.userData.companion;
      if (companion !== this.companions.selected) {
        this.companions.select(companion);
        this.interaction.report(`Selected ${companion.name}.`);
      } else this.interaction.cyclePose(1);
      return;
    }
    const hit = this.raycaster.intersectObjects(this.surfaces, false)[0];
    if (hit && hit.face && hit.face.normal.clone().transformDirection(hit.object.matrixWorld).y > 0.65) {
      this.interaction.placeAt(hit.point);
    }
  }

  setActive(active) {
    this.group.visible = active;
    this.controls.enabled = active;
    this.runtime.scene.background = active ? new THREE.Color(0x0b1020) : null;
  }

  update() { if (this.group.visible) this.controls.update(); }
}
