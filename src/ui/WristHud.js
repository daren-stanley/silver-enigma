import * as THREE from 'three';

const W = 768;
const H = 512;

/**
 * In-headset panel. Quest Browser has no DOM overlay in immersive-ar, so the
 * 2D page is invisible once MR starts; every status message also has to be
 * drawn here. The panel rides above the left controller, or floats low in
 * front of you when there is no left controller (hand tracking).
 */
export class WristHud {
  constructor(runtime, input) {
    this.runtime = runtime;
    this.input = input;
    this.canvas = document.createElement('canvas');
    this.canvas.width = W;
    this.canvas.height = H;
    this.ctx = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.18, 0.12),
      new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, depthTest: false })
    );
    this.mesh.renderOrder = 20;
    this.mesh.visible = false;
    this.enabled = true;
    this.state = { title: 'MR House', subtitle: '', message: '' };
    this._host = null;
    this._float = new THREE.Group();
    this._float.add(this.mesh);
    this._draw();
  }

  toggle() { this.enabled = !this.enabled; }

  set(fields) {
    Object.assign(this.state, fields);
    this._draw();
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
        this.mesh.scale.setScalar(2.2);
        this.runtime.scene.add(this._float);
      } else {
        // Above the controller, tilted towards the eyes.
        this.mesh.position.set(0, 0.085, 0.02);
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
        .add(new THREE.Vector3(forward.z, 0, -forward.x).multiplyScalar(0.28)); // to the left
      target.y -= 0.35;
      this._float.position.lerp(target, 0.08);
      this._float.lookAt(viewer);
    }
  }

  _draw() {
    const { ctx } = this;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(10, 16, 30, 0.86)';
    roundRect(ctx, 6, 6, W - 12, H - 12, 36);
    ctx.fill();
    ctx.strokeStyle = 'rgba(56, 232, 255, 0.7)';
    ctx.lineWidth = 4;
    ctx.stroke();

    ctx.fillStyle = '#38e8ff';
    ctx.font = '700 46px system-ui, sans-serif';
    ctx.fillText(this.state.title, 36, 74);
    ctx.fillStyle = '#e2e8f0';
    ctx.font = '600 36px system-ui, sans-serif';
    ctx.fillText(this.state.subtitle, 36, 126);

    ctx.fillStyle = '#fde68a';
    ctx.font = '32px system-ui, sans-serif';
    wrap(ctx, this.state.message, 36, 182, W - 72, 40, 3);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '26px system-ui, sans-serif';
    const help = [
      'Trigger: place / select / next pose   Grip: carry',
      'A/B: pose   Stick: turn   R-stick click: face me',
      'X: add companion   Y: swap   L-stick click: hide'
    ];
    help.forEach((line, i) => ctx.fillText(line, 36, 360 + i * 38));
    this.texture.needsUpdate = true;
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrap(ctx, text, x, y, maxWidth, lineHeight, maxLines) {
  const words = String(text ?? '').split(/\s+/);
  let line = '';
  let lines = 0;
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      ctx.fillText(line, x, y + lines * lineHeight);
      line = word;
      if (++lines >= maxLines) return;
    } else line = test;
  }
  if (line) ctx.fillText(line, x, y + lines * lineHeight);
}
