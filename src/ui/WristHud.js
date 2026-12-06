import * as THREE from 'three';
import { CanvasPanel, wrapText } from './CanvasPanel.js';

/**
 * Wrist main menu. Quest Browser has no DOM overlay in immersive-ar, so the
 * 2D page is invisible once MR starts: status messages are drawn here, and
 * its buttons open the floating menu for finer changes. It rides above the
 * left controller, or floats low in front of you with hand tracking.
 */
export class WristHud extends CanvasPanel {
  constructor(runtime, input) {
    super({ width: 768, height: 560, worldWidth: 0.2 });
    this.runtime = runtime;
    this.input = input;
    this.mesh.visible = false;
    this.enabled = true;
    this.state = { title: 'MR House', subtitle: '', message: '' };
    this._host = null;
    this._float = new THREE.Group();
    this.redraw();
  }

  toggle() { this.enabled = !this.enabled; }

  set(fields) {
    Object.assign(this.state, fields);
    this.redraw();
  }

  draw(ctx) {
    this.background();
    ctx.fillStyle = '#38e8ff';
    ctx.font = '700 44px system-ui, sans-serif';
    ctx.fillText(this.state.title, 34, 66, 700);
    ctx.fillStyle = '#e2e8f0';
    ctx.font = '600 32px system-ui, sans-serif';
    ctx.fillText(this.state.subtitle, 34, 114, 700);
    ctx.fillStyle = '#fde68a';
    ctx.font = '29px system-ui, sans-serif';
    wrapText(ctx, this.state.message, 34, 162, 700, 36, 3);

    const y = 290;
    const w = 222;
    this.button('menu:poses', 'Poses', 34, y, w, 96);
    this.button('menu:accessories', 'Accessories', 34 + w + 12, y, w, 96);
    this.button('menu:outfit', 'Outfit', 34 + (w + 12) * 2, y, w, 96);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '24px system-ui, sans-serif';
    ctx.fillText('Point the right ray at a button and pull the trigger.', 34, 432);
    ctx.fillText('Trigger: place/select · Grip: carry, or move a hand/foot · A/B: pose', 34, 470);
    ctx.fillText('X: add · Y: swap · L-stick click: hide panel', 34, 506);
  }

  update(active) {
    this.mesh.visible = active && this.enabled;
    if (!active) return;
    const left = this.input.byHandedness('left');
    const host = left?.hasGamepad ? left.grip : this._float;
    if (host !== this._host) {
      this._host?.remove(this.mesh);
      host.add(this.mesh);
      this._host = host;
      if (host === this._float) {
        this.mesh.position.set(0, 0, 0);
        this.mesh.rotation.set(0, 0, 0);
        this.mesh.scale.setScalar(2);
        this.runtime.scene.add(this._float);
      } else {
        // Above the controller, tilted towards the eyes.
        this.mesh.position.set(0, 0.09, 0.02);
        this.mesh.rotation.set(-0.7, 0, 0);
        this.mesh.scale.setScalar(1);
        this.runtime.scene.remove(this._float);
      }
    }
    if (host === this._float) {
      // Lazy tag-along: lower-left of view, 0.75 m away.
      const viewer = this.runtime.getViewerPosition();
      const forward = this.runtime.getViewerForward();
      const target = viewer.clone().addScaledVector(forward, 0.75)
        .add(new THREE.Vector3(forward.z, 0, -forward.x).multiplyScalar(0.28));
      target.y -= 0.35;
      this._float.position.lerp(target, 0.08);
      this._float.lookAt(viewer);
    }
  }
}
