/**
 * Draws the app icons into public/icons/ (run once: `node tools/make-icons.mjs`).
 * Full-bleed navy square, content inside the middle 70% so it also works as a
 * maskable icon (Quest / Android crop it to a circle or rounded square).
 * A cyan wireframe house with a small wireframe companion inside.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { PNG } from 'pngjs';

// Shapes in a 0..1 unit square: line segments (cyan / pink) and circles (outline).
const CYAN = [94, 234, 212], PINK = [244, 114, 182], BG = [11, 16, 32];
const W = 0.028; // stroke width (unit square)
const house = [[0.22, 0.48, 0.5, 0.24], [0.5, 0.24, 0.78, 0.48], [0.28, 0.43, 0.28, 0.8], [0.72, 0.43, 0.72, 0.8], [0.2, 0.8, 0.8, 0.8], [0.62, 0.27, 0.62, 0.343], [0.62, 0.27, 0.69, 0.27], [0.69, 0.27, 0.69, 0.403]];
const figure = [[0.5, 0.55, 0.5, 0.67], [0.5, 0.58, 0.42, 0.65], [0.5, 0.58, 0.58, 0.64], [0.5, 0.67, 0.45, 0.79], [0.5, 0.67, 0.55, 0.79]];
const head = { x: 0.5, y: 0.5, r: 0.045 };

function segDist(px, py, [ax, ay, bx, by]) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

function colourAt(x, y) {
  let d = Infinity;
  for (const s of house) d = Math.min(d, segDist(x, y, s));
  if (d < W / 2) return CYAN;
  d = Infinity;
  for (const s of figure) d = Math.min(d, segDist(x, y, s));
  d = Math.min(d, Math.abs(Math.hypot(x - head.x, y - head.y) - head.r));
  if (d < W / 2) return PINK;
  return BG;
}

function draw(size, file) {
  const png = new PNG({ width: size, height: size });
  const n = 4; // 4×4 samples per pixel
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const sum = [0, 0, 0];
      for (let sy = 0; sy < n; sy++) for (let sx = 0; sx < n; sx++) {
        const c = colourAt((px + (sx + 0.5) / n) / size, (py + (sy + 0.5) / n) / size);
        sum[0] += c[0]; sum[1] += c[1]; sum[2] += c[2];
      }
      const i = (py * size + px) * 4;
      png.data[i] = sum[0] / (n * n); png.data[i + 1] = sum[1] / (n * n); png.data[i + 2] = sum[2] / (n * n); png.data[i + 3] = 255;
    }
  }
  writeFileSync(file, PNG.sync.write(png));
}

mkdirSync('public/icons', { recursive: true });
for (const size of [192, 512]) draw(size, `public/icons/icon-${size}.png`);
console.log('icons written to public/icons/');
