/**
 * End-to-end controller test: builds nothing itself; run `npm run test:xr`
 * (which builds first). Serves dist/, emulates a Meta Quest 3 with Touch
 * controllers using IWER (Meta's Immersive Web Emulation Runtime), enters
 * mixed reality and drives every control, asserting the companion responds
 * exactly once per press.
 *
 * Needs Playwright with Chromium (`npx playwright install chromium`).
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { preview } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright'); // project-local or global (NODE_PATH) install
const iwer = readFileSync(require.resolve('iwer/build/iwer.min.js'), 'utf8');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

const server = await preview({ preview: { port: 4174, strictPort: false }, logLevel: 'silent' });
const url = server.resolvedUrls.local[0];
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
await page.addInitScript(`${iwer}
  window.xrDevice = new IWER.XRDevice(IWER.metaQuest3);
  xrDevice.installRuntime({ forceInstall: true });
  localStorage.clear();`);

let failed = false;
try {
  await page.goto(url);
  await page.waitForFunction(() => window.mrHouse?.companions.items.length === 1);
  await page.click('#enter-ar');
  await page.waitForFunction(() => window.mrHouse.runtime.presenting);
  await wait(500);

  const state = () => page.evaluate(() => {
    const { companions, input } = window.mrHouse;
    const c = companions.selected;
    return {
      count: companions.items.length,
      packageId: c?.packageId,
      pose: c?.poseKey,
      position: c?.root.position.toArray(),
      yaw: c?.root.rotation.y,
      controllers: input.hands.filter(h => h.hasGamepad).map(h => h.handedness).sort(),
      status: document.querySelector('#status').textContent
    };
  });
  const aim = (hand, from, to) => page.evaluate(({ hand, from, to }) => {
    const controller = xrDevice.controllers[hand];
    controller.position.set(...from);
    const d = to.map((v, i) => v - from[i]);
    const n = Math.hypot(...d);
    const yaw = Math.atan2(-d[0] / n, -d[2] / n), pitch = Math.asin(d[1] / n);
    const sy = Math.sin(yaw / 2), cy = Math.cos(yaw / 2), sx = Math.sin(pitch / 2), cx = Math.cos(pitch / 2);
    controller.quaternion.set(cy * sx, sy * cx, -sy * sx, cy * cx);
  }, { hand, from, to }).then(() => wait(250));
  const button = (hand, id, value) => page.evaluate(({ hand, id, value }) => xrDevice.controllers[hand].updateButtonValue(id, value), { hand, id, value });
  const tap = async (hand, id) => { await button(hand, id, 1); await wait(250); await button(hand, id, 0); await wait(300); };
  const chest = async () => { const p = (await state()).position; return [p[0], p[1] + 1.1, p[2]]; };
  const step = async (name, fn, check) => {
    await fn();
    const s = await state();
    check(s);
    console.log(`  ✓ ${name} — ${s.status}`);
  };
  const hand = [0.25, 1.2, -0.2];

  console.log('Quest 3 emulation: controller interaction');
  let s = await state();
  assert.deepEqual(s.controllers, ['left', 'right'], 'both Touch controllers connect with gamepads');
  await step('trigger on the floor places the companion', async () => { await aim('right', hand, [0.6, 0, -2.4]); await tap('right', 'trigger'); },
    s => { assert.ok(Math.abs(s.position[0] - 0.6) < 0.05 && Math.abs(s.position[2] + 2.4) < 0.05); assert.equal(s.position[1], 0); });
  await step('trigger on the companion changes pose once', async () => { await aim('right', hand, await chest()); await tap('right', 'trigger'); },
    s => assert.equal(s.pose, 'wave'));
  await step('A = next pose', () => tap('right', 'a-button'), s => assert.equal(s.pose, 'point'));
  await step('B = previous pose', () => tap('right', 'b-button'), s => assert.equal(s.pose, 'wave'));
  const target = await chest();
  await step('grip carries the companion onto a seat → sits', async () => {
    await aim('right', hand, target);
    await button('right', 'squeeze', 1);
    await wait(300);
    await aim('right', [0.25, 1.65, -0.2], [target[0] - 0.4, target[1] + 0.45, target[2]]);
    await wait(200);
    await button('right', 'squeeze', 0);
    await wait(300);
  }, s => { assert.ok(s.position[1] > 0.3 && s.position[1] < 0.6, `seat height ${s.position[1]}`); assert.equal(s.pose, 'sit'); });
  const yawBefore = (await state()).yaw;
  await step('thumbstick turns the companion', async () => {
    await page.evaluate(() => xrDevice.controllers.right.updateAxes('thumbstick', 0.9, 0));
    await wait(500);
    await page.evaluate(() => xrDevice.controllers.right.updateAxes('thumbstick', 0, 0));
    await wait(200);
  }, s => assert.ok(Math.abs(s.yaw - yawBefore) > 0.3));
  await step('right stick click turns it to face you', () => tap('right', 'thumbstick'), s => assert.ok(Math.abs(s.yaw - yawBefore) > 0.05));
  await step('X adds the next companion package', () => tap('left', 'x-button'), s => { assert.equal(s.count, 2); assert.equal(s.packageId, 'wire-scout'); });
  await step('Y swaps the selected companion package', () => tap('left', 'y-button'), s => { assert.equal(s.count, 2); assert.equal(s.packageId, 'wire-friend'); });
  const layout = await page.evaluate(() => JSON.parse(localStorage.getItem('mr-house:layout')));
  assert.equal(layout.companions.length, 2, 'layout saved');
  console.log('  ✓ layout saved to localStorage');
  assert.deepEqual(errors, [], 'no console errors');
  console.log('All controller checks passed.');
} catch (error) {
  failed = true;
  console.error('✗', error.message);
  await page.screenshot({ path: 'xr-test-failure.png' });
} finally {
  await browser.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
process.exit(failed ? 1 : 0);
