import * as THREE from 'three';
import { CanvasPanel, wrapText } from './CanvasPanel.js';

/**
 * Wrist main menu. Quest Browser has no DOM overlay in immersive-ar, so the
 * 2D page is invisible once MR starts: status messages are drawn here, and
 * its buttons open the full menu (FloatingMenu) on that tab, which takes this
 * panel's place on the wrist. It rides above the left controller, or floats
 * low in front of you with hand tracking.
 */
export class WristHud extends CanvasPanel {
  constructor(runtime, input) {
    super({ width: 768, height: 800, worldWidth: 0.2 });
    this.runtime = runtime;
    this.input = input;
    this.mesh.visible = false;
    this.enabled = true;
    this.state = { title: 'MR House', subtitle: '', message: '', picker: '', count: 0, joints: true, hands: true, sound: true, hidden: false, anyHidden: false };
    this.covered = false; // the full menu is open in this panel's place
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
    ctx.fillText(this.state.title, 34, 66, 560);
    // Version: shows at a glance whether the headset has the latest build.
    ctx.fillStyle = '#64748b';
    ctx.font = '22px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`v${__APP_VERSION__}`, 734, 46);
    ctx.textAlign = 'left';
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
    const { state } = this;
    const row = i => 322 + 96 * i;
    this.button('menu:poses', 'Poses', col(0), row(0), w, 84);
    this.button('menu:animate', 'Animate', col(1), row(0), w, 84);
    this.button('menu:room', 'Room', col(2), row(0), w, 84);
    this.button('menu:accessories', 'Extras', col(0), row(1), w, 84);
    this.button('menu:outfit', 'Outfit', col(1), row(1), w, 84);
    this.button('menu:clothes', 'Clothes', col(2), row(1), w, 84);
    this.button('hide', state.hidden ? 'Show' : 'Hide', col(0), row(2), w, 84, { disabled: !state.count, selected: state.hidden });
    this.button('showall', 'Show all', col(1), row(2), w, 84, { disabled: !state.anyHidden });
    const joints = state.joints === true ? 'on' : state.joints === false ? 'off' : state.joints;
    this.button('joints', `Joints: ${joints}`, col(2), row(2), w, 84, { selected: joints !== 'off' });
    this.button('hands', state.hands ? 'Hands: on' : 'Hands: off', col(0), row(3), w, 84, { selected: state.hands });
    this.button('sound', state.sound ? 'Sound: on' : 'Sound: off', col(1), row(3), w, 84, { selected: state.sound });
    this.button('exit', 'Exit MR', col(2), row(3), w, 84);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '23px system-ui, sans-serif';
    ctx.fillText('Trigger: place · Grip: carry / move a joint · A / B: pose · L-stick: hide', 34, 744, 700);
    ctx.fillText('X / Y: companion · Menu on Poses/Animate: X undo, Y joints, L-trigger anchor', 34, 778, 700);
  }

  update(active) {
    // Controllers put down (hands only): no panel floating in front of you; it comes back with a controller.
    const controllers = this.input.hands.some(hand => hand.source && hand.isController);
    this.mesh.visible = active && this.enabled && !this.covered && controllers;
    if (!active) return;
    const left = this.input.byHandedness('left');
    const host = left?.isController ? left.grip : this._float;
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
        this.mesh.position.set(0, 0.11, 0.02);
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
