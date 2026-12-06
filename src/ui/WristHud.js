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
    super({ width: 768, height: 700, worldWidth: 0.2 });
    this.runtime = runtime;
    this.input = input;
    this.mesh.visible = false;
    this.enabled = true;
    this.state = { title: 'MR House', subtitle: '', message: '', picker: '', count: 0, joints: true };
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
    ctx.font = '28px system-ui, sans-serif';
    wrapText(ctx, this.state.message, 34, 160, 700, 34, 2);

    // Which companion the controls act on: step through the ones in the room.
    const many = this.state.count > 1;
    this.button('pick:-1', '◀', 34, 222, 100, 84, { disabled: !many });
    ctx.fillStyle = '#0b1020';
    ctx.fillRect(146, 222, 476, 84);
    ctx.fillStyle = '#fde047';
    ctx.font = '700 34px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(this.state.picker || 'No companion', 384, 276, 460);
    ctx.textAlign = 'left';
    this.button('pick:1', '▶', 634, 222, 100, 84, { disabled: !many });

    const w = 222;
    const col = i => 34 + (w + 12) * i;
    this.button('menu:poses', 'Poses', col(0), 322, w, 84);
    this.button('menu:accessories', 'Accessories', col(1), 322, w, 84);
    this.button('menu:outfit', 'Outfit', col(2), 322, w, 84);
    this.button('menu:room', 'Room', col(0), 418, w, 84);
    this.button('joints', this.state.joints ? 'Joints: on' : 'Joints: off', col(1), 418, w, 84, { selected: this.state.joints });
    this.button('exit', 'Exit MR', col(2), 418, w, 84);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '24px system-ui, sans-serif';
    ctx.fillText('Point the right ray at a button and pull the trigger.', 34, 552);
    ctx.fillText('Trigger: place/select · Grip: carry, or move a joint · A/B: pose', 34, 590);
    ctx.fillText('X: add · Y: swap · L-stick click: hide panel', 34, 628);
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
