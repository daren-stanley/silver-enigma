import * as THREE from 'three';

/**
 * A flat panel drawn on a canvas, with buttons you can point a controller
 * ray at. Subclasses implement draw(ctx) and call this.button(...) to lay
 * out buttons; ray hits arrive as UV coordinates and are mapped back to the
 * button under them.
 */
export class CanvasPanel {
  constructor({ width = 1024, height = 640, worldWidth = 0.5 } = {}) {
    this.width = width;
    this.height = height;
    this.canvas = document.createElement('canvas');
    this.canvas.width = width;
    this.canvas.height = height;
    this.ctx = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(worldWidth, (worldWidth * height) / width),
      new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, depthTest: false })
    );
    this.mesh.renderOrder = 20;
    this.mesh.userData.panel = this;
    this.buttons = [];
    this.hover = null;
    this.onClick = null;
  }

  get visible() { return this.mesh.visible; }

  redraw() {
    const { ctx } = this;
    this.buttons = [];
    ctx.clearRect(0, 0, this.width, this.height);
    this.draw(ctx);
    this.texture.needsUpdate = true;
  }

  draw() {}

  /** Lay out and draw a button. opts: { selected, swatch, disabled, small } */
  button(id, label, x, y, w, h, opts = {}) {
    const { ctx } = this;
    const hovered = this.hover === id && !opts.disabled;
    this.buttons.push({ id, x, y, w, h, disabled: !!opts.disabled });
    roundRect(ctx, x, y, w, h, Math.min(18, h / 3));
    if (opts.swatch) {
      ctx.fillStyle = opts.swatch;
      ctx.fill();
      ctx.lineWidth = opts.selected ? 8 : hovered ? 6 : 2;
      ctx.strokeStyle = opts.selected ? '#ffffff' : hovered ? '#fde68a' : 'rgba(255,255,255,0.35)';
      ctx.stroke();
      if (label) {
        ctx.fillStyle = luminance(opts.swatch) > 0.55 ? '#0b1020' : '#ffffff';
        ctx.font = `600 ${opts.small ? 22 : 26}px system-ui, sans-serif`;
        centerText(ctx, label, x + w / 2, y + h / 2);
      }
      return;
    }
    ctx.fillStyle = opts.disabled ? 'rgba(51,65,85,0.5)' : opts.selected ? '#0891b2' : hovered ? '#1d4ed8' : '#1e293b';
    ctx.fill();
    ctx.lineWidth = hovered ? 5 : 2;
    ctx.strokeStyle = hovered ? '#fde68a' : opts.selected ? '#67e8f9' : 'rgba(148,163,184,0.45)';
    ctx.stroke();
    ctx.fillStyle = opts.disabled ? '#64748b' : '#f8fafc';
    ctx.font = `600 ${opts.small ? 24 : 30}px system-ui, sans-serif`;
    centerText(ctx, label, x + w / 2, y + h / 2, w - 16);
  }

  background(radius = 36) {
    const { ctx } = this;
    ctx.fillStyle = 'rgba(10, 16, 30, 0.9)';
    roundRect(ctx, 4, 4, this.width - 8, this.height - 8, radius);
    ctx.fill();
    ctx.strokeStyle = 'rgba(56, 232, 255, 0.7)';
    ctx.lineWidth = 4;
    ctx.stroke();
  }

  /** Button id at a UV coordinate on the panel (from a ray hit), or null. */
  hitTest(uv) {
    if (!uv) return null;
    const px = uv.x * this.width;
    const py = (1 - uv.y) * this.height;
    const hit = this.buttons.find(b => px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h);
    return hit && !hit.disabled ? hit.id : null;
  }

  setHover(id) {
    if (id === this.hover) return;
    this.hover = id;
    this.redraw();
  }

  click(id) {
    if (id) this.onClick?.(id);
  }

  /** World position of a button's centre (used by tests to aim at it). */
  buttonWorldPosition(id) {
    const b = this.buttons.find(item => item.id === id);
    if (!b) return null;
    const geo = this.mesh.geometry.parameters;
    const local = new THREE.Vector3(
      ((b.x + b.w / 2) / this.width - 0.5) * geo.width,
      (0.5 - (b.y + b.h / 2) / this.height) * geo.height,
      0
    );
    this.mesh.updateWorldMatrix(true, false);
    return this.mesh.localToWorld(local);
  }
}

export function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function wrapText(ctx, text, x, y, maxWidth, lineHeight, maxLines) {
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

function centerText(ctx, text, cx, cy, maxWidth) {
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, cx, cy, maxWidth);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
}

function luminance(hex) {
  const c = new THREE.Color(hex);
  return 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
}
