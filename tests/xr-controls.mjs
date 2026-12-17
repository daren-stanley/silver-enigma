/**
 * End-to-end controller test: builds nothing itself; run `npm run test:xr`
 * (which builds first). Serves dist/, emulates a Meta Quest 3 with Touch
 * controllers using IWER (Meta's Immersive Web Emulation Runtime), enters
 * mixed reality and drives every control, asserting the companion responds
 * exactly once per press.
 *
 * Needs Playwright with Chromium (`npx playwright install chromium`).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { preview } from 'vite';
import { clothedModel } from './fixtures/clothed-model.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright'); // project-local or global (NODE_PATH) install
const iwer = readFileSync(require.resolve('iwer/build/iwer.min.js'), 'utf8');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

const server = await preview({ preview: { port: 4174, strictPort: false }, logLevel: 'silent' });
const url = server.resolvedUrls.local[0];
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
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

  // 2D page: character bar (pool) vs the room.
  const roomCount = () => page.evaluate(() => window.mrHouse.companions.items.length);
  assert.equal(await page.locator('#pool .card[data-id]').count(), 2, 'a card per character');
  await page.click('.card[data-id="wire-scout"]');
  assert.equal(await roomCount(), 2, 'clicking a card adds it to the room');
  assert.ok(await page.locator('.card[data-id="wire-scout"].in-room.selected').count(), 'card lit and selected');
  assert.equal(await page.locator('#room-chips .chip').count(), 2);
  await page.click('.card[data-id="wire-scout"] .toggle');
  assert.equal(await roomCount(), 1, '● takes it out of the room');
  await page.click('.card[data-id="wire-scout"] .more');
  await page.fill('#edit-name', 'Scouty');
  await page.click('#edit-save');
  await page.waitForFunction(() => window.mrHouse.library.get('wire-scout').manifest.name === 'Scouty');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('mr-house:names'))['wire-scout']), 'Scouty', 'rename saved');
  await page.click('.card[data-id="wire-scout"] .more');
  await page.fill('#edit-name', 'Wire Scout');
  await page.click('#edit-save');
  await page.waitForFunction(() => window.mrHouse.library.get('wire-scout').manifest.name === 'Wire Scout');
  console.log('  ✓ character bar: add, take out, rename');
  assert.match(await page.textContent('#version'), /^v\d+\.\d+\.\d+ · \d{4}-\d\d-\d\d \d\d:\d\d UTC/, 'version + build time on the page');
  console.log('  ✓ version shown');

  // Rig view (2D page): joint limits per character, bone tree, sliders, mirror, export / import, Limits on/off.
  {
    await page.click('#open-rig');
    await page.waitForSelector('#rig-view:not([hidden]) .rig-node');
    const id = await page.evaluate(() => window.mrHouse.rigView.pkg.id);
    const limitsOf = joint => page.evaluate(({ id, joint }) => window.mrHouse.jointLimits.for(window.mrHouse.library.get(id))[joint], { id, joint });
    const slide = (axis, kind, value) => page.$eval(`.rig-axis[data-axis=${axis}] input[data-kind=${kind}]`, (el, v) => {
      el.value = v; el.dispatchEvent(new Event('input')); el.dispatchEvent(new Event('change'));
    }, value);
    await page.click('.rig-node[data-joint="lShin"]');
    assert.equal(await page.textContent('.rig-joint-title'), 'Left knee', 'tree picks a joint');
    assert.deepEqual((await limitsOf('lShin')).x, [-5, 150], 'default knee bend');
    await slide('x', 'max', 120);
    assert.deepEqual((await limitsOf('lShin')).x, [-5, 120], 'to-slider sets the limit');
    assert.deepEqual(await page.evaluate(id => JSON.parse(localStorage.getItem('mr-house:limits'))[id].lShin.x, id), [-5, 120], 'saved in this browser');
    assert.ok(await page.locator('.rig-node[data-joint="lShin"].changed').count(), 'changed joint marked in the tree');
    assert.deepEqual(await page.evaluate(() => window.mrHouse.companions.selected.limits.lShin.x), [-5, 120], 'companions in the room use it');
    await slide('x', 'min', 130);
    assert.deepEqual((await limitsOf('lShin')).x, [130, 130], 'from past to: the other end gives way');
    await page.click('#rig-mirror');
    assert.deepEqual((await limitsOf('rShin')).x, [130, 130], 'copied to the other side');
    await page.click('#rig-reset-joint');
    assert.deepEqual((await limitsOf('lShin')).x, [-5, 150], 'Default puts the joint back');
    const exported = await page.evaluate(() => JSON.stringify(window.mrHouse.jointLimits.export(window.mrHouse.rigView.pkg)));
    page.once('dialog', dialog => dialog.accept());
    await page.click('#rig-reset-all');
    assert.deepEqual((await limitsOf('rShin')).x, [-5, 150], 'All defaults');
    await page.evaluate(text => window.mrHouse.rigView.importLimits(text), exported);
    assert.deepEqual((await limitsOf('rShin')).x, [130, 130], 'Import brings exported limits back');
    await page.evaluate(id => window.mrHouse.jointLimits.reset(id), id);
    // Try turns the joint in the Rig view only.
    await page.click('.rig-node[data-joint="lForearm"]');
    await slide('x', 'try', -90);
    const bent = await page.evaluate(() => [window.mrHouse.rigView.companion.joints.lForearm.quaternion.w, window.mrHouse.companions.selected.joints.lForearm.quaternion.w]);
    assert.ok(bent[0] < 0.8 && bent[1] > 0.95, `Try bends the Rig view's elbow only (${bent})`);
    // Tap a dot on the 3D stage.
    const tapAt = await page.evaluate(() => {
      const rv = window.mrHouse.rigView;
      rv.companion.root.updateMatrixWorld(true);
      const p = rv.companion._jointWorld('rHand').project(rv.camera);
      const r = rv.renderer.domElement.getBoundingClientRect();
      return [r.left + (p.x + 1) / 2 * r.width, r.top + (1 - p.y) / 2 * r.height];
    });
    await page.mouse.click(...tapAt);
    assert.equal(await page.evaluate(() => window.mrHouse.rigView.selected), 'rHand', 'tapping a dot picks its joint');
    await page.click('#rig-limits');
    assert.equal(await page.evaluate(() => window.mrHouse.interaction.limits), false, 'Limits: off');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('mr-house:settings')).limits), false, 'saved');
    await page.click('#rig-limits');
    assert.equal(await page.evaluate(() => window.mrHouse.interaction.limits), true, 'Limits: on again');
    await page.click('#rig-close');
    assert.ok(await page.evaluate(() => document.querySelector('#rig-view').hidden && !document.body.classList.contains('rig-open')), 'Rig view closes');
    console.log('  ✓ Rig view: tree, sliders, mirror, default, export / import, tap a dot, Limits on/off');
  }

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
    await check(s);
    console.log(`  ✓ ${name} — ${s.status}`);
  };
  const hand = [0.25, 1.2, -0.2];

  console.log('Quest 3 emulation: controller interaction');
  let s = await state();
  assert.deepEqual(s.controllers, ['left', 'right'], 'both Touch controllers connect with gamepads');
  await step('trigger on the floor places the companion', async () => { await aim('right', hand, [0.6, 0, -2.4]); await tap('right', 'trigger'); },
    s => { assert.ok(Math.abs(s.position[0] - 0.6) < 0.05 && Math.abs(s.position[2] + 2.4) < 0.05); assert.equal(s.position[1], 0); });
  const firstPose = s.pose ?? (await state()).pose;
  await step('trigger on the companion does not change its pose (trigger only places)', async () => { await aim('right', hand, await chest()); await tap('right', 'trigger'); },
    s2 => assert.equal(s2.pose, firstPose));
  await page.evaluate(() => window.mrHouse.interaction.setPose('wave'));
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
  await page.evaluate(() => window.mrHouse.interaction.addCompanion('wire-friend'));
  await wait(200);
  const selIndex = () => page.evaluate(() => window.mrHouse.companions.items.indexOf(window.mrHouse.companions.selected));
  assert.equal(await selIndex(), 1);
  await step('X selects the next companion', () => tap('left', 'x-button'), async s => { assert.equal(s.count, 2); assert.equal(await selIndex(), 0); });
  await step('Y selects the previous companion', () => tap('left', 'y-button'), async s => { assert.equal(s.count, 2); assert.equal(await selIndex(), 1); });
  // Menus: aim the right ray at a button on the wrist panel / floating menu and pull the trigger.
  const aimAtButton = async (panel, id) => {
    const p = await page.evaluate(({ panel, id }) => window.mrHouse[panel].buttonWorldPosition(id)?.toArray(), { panel, id });
    assert.ok(p, `button ${id} exists on ${panel}`);
    await aim('right', [0.2, 1.25, -0.15], p);
  };
  const positionBefore = (await state()).position;
  await step('wrist menu "Accessories" opens the floating menu', async () => {
    await aimAtButton('hud', 'menu:accessories');
    await tap('right', 'trigger');
  }, async () => {});
  assert.ok(await page.evaluate(() => window.mrHouse.menu.visible), 'menu visible');
  assert.deepEqual(await page.evaluate(() => [window.mrHouse.menu.onWrist, window.mrHouse.hud.mesh.visible, window.mrHouse.menu.mesh.parent === window.mrHouse.input.byHandedness('left').grip]),
    [true, false, true], 'menu sits on the left controller in the wrist panel\'s place');
  assert.deepEqual((await state()).position, positionBefore, 'clicking a menu does not move the companion');
  const style = () => page.evaluate(() => window.mrHouse.companions.selected.style);
  await step('menu: choose twin bows', async () => { await aimAtButton('menu', 'acc:head:ribbon-twin-bows'); await tap('right', 'trigger'); }, () => {});
  assert.equal((await style()).accessories.head?.id, 'ribbon-twin-bows');
  await step('menu: pick a ribbon colour', async () => { await aimAtButton('menu', 'acccolor:head:6'); await tap('right', 'trigger'); }, () => {});
  assert.equal((await style()).accessories.head?.color, '#38bdf8');
  await step('menu: Outfit tab, Skirt, colour', async () => {
    await aimAtButton('menu', 'tab:outfit'); await tap('right', 'trigger');
    await aimAtButton('menu', 'zone:skirt'); await tap('right', 'trigger');
    await aimAtButton('menu', 'outfit:skirt:3'); await tap('right', 'trigger');
  }, () => {});
  assert.equal((await style()).outfit.skirt, '#e11d48');
  await step('menu: accessory off', async () => {
    await aimAtButton('menu', 'tab:accessories'); await tap('right', 'trigger');
    await aimAtButton('menu', 'acc:head:none'); await tap('right', 'trigger');
  }, () => {});
  assert.equal((await style()).accessories.head, undefined);
  await step('menu: close', async () => { await aimAtButton('menu', 'close'); await tap('right', 'trigger'); }, () => {});
  assert.equal(await page.evaluate(() => window.mrHouse.menu.visible), false);
  assert.equal(await page.evaluate(() => window.mrHouse.hud.mesh.visible), true, 'wrist panel back');

  // Grab a hand directly with grip, move it, let go: the arm stays; a pose change resets it.
  const jointPos = joint => page.evaluate(j => window.mrHouse.companions.selected.grabJointWorld(j).toArray(), joint);
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const handStart = await jointPos('lHand');
  await page.evaluate(p => xrDevice.controllers.right.position.set(...p), handStart);
  await wait(250);
  // The ray origin sits a little off the grip position: line it up with the hand.
  const origin = await page.evaluate(() => window.mrHouse.input.hands.find(h => h.handedness === 'right').origin.toArray());
  const grip = handStart.map((v, i) => 2 * v - origin[i]);
  await page.evaluate(p => xrDevice.controllers.right.position.set(...p), grip);
  await wait(250);
  const lift = [0.05, 0.3, 0.15];
  await step('grip on a hand moves the arm', async () => {
    await button('right', 'squeeze', 1);
    await wait(250);
    await page.evaluate(p => xrDevice.controllers.right.position.set(...p), grip.map((v, i) => v + lift[i]));
    await wait(500);
  }, async s => {
    assert.match(s.status, /left hand/);
    const now = await jointPos('lHand');
    const want = handStart.map((v, i) => v + lift[i]);
    assert.ok(dist(now, want) < 0.04, `hand followed the controller (${dist(now, want).toFixed(3)} m off)`);
  });
  const handMoved = await jointPos('lHand');
  await step('releasing grip leaves the arm there', async () => {
    await button('right', 'squeeze', 0);
    await page.evaluate(p => xrDevice.controllers.right.position.set(...p), [0.3, 1.0, 0.3]);
    await wait(600);
  }, async s => {
    assert.match(s.status, /stays there/);
    assert.ok(dist(await jointPos('lHand'), handMoved) < 0.03, 'hand kept its place');
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('mr-house:layout')));
    assert.ok(saved.companions[saved.selected].held?.lUpperArm, 'moved arm saved in the layout');
  });
  await step('a pose change resets the arm', async () => { await tap('right', 'a-button'); await wait(800); },
    async () => assert.ok(dist(await jointPos('lHand'), handMoved) > 0.1, 'arm back in the pose'));

  // Any joint: put the controller on it (the ray origin sits a little off the grip position).
  const gripAt = async point => {
    await page.evaluate(p => xrDevice.controllers.right.position.set(...p), point);
    await wait(250);
    const o = await page.evaluate(() => window.mrHouse.input.hands.find(h => h.handedness === 'right').origin.toArray());
    const g = point.map((v, i) => 2 * v - o[i]);
    await page.evaluate(p => xrDevice.controllers.right.position.set(...p), g);
    await wait(250);
    return g;
  };
  const moveTo = p => page.evaluate(p => xrDevice.controllers.right.position.set(...p), p).then(() => wait(500));
  const sub = (a, b) => a.map((v, i) => v - b[i]);
  const angle = (a, b) => Math.acos(Math.min(1, a.reduce((t, v, i) => t + v * b[i], 0) / Math.hypot(...a) / Math.hypot(...b)));
  const markers = () => page.evaluate(() => window.mrHouse.interaction.markers.children.filter(d => d.visible).length);

  const elbow = await jointPos('lForearm');
  const shoulder = await jointPos('lUpperArm');
  let g = await gripAt(elbow);
  assert.ok(await markers() >= 10, 'joint dots show when the controller is near a companion');
  const elbowTarget = [elbow[0] + 0.15, elbow[1] + 0.15, elbow[2] + 0.1];
  await step('grip on an elbow swings the upper arm', async () => {
    await button('right', 'squeeze', 1); await wait(250);
    await moveTo(g.map((v, i) => v + elbowTarget[i] - elbow[i]));
    await button('right', 'squeeze', 0); await wait(300);
  }, async s => {
    assert.match(s.status, /left elbow/);
    const now = await jointPos('lForearm');
    const off = angle(sub(now, shoulder), sub(elbowTarget, shoulder));
    assert.ok(off < 0.08, `elbow points at the controller (${off.toFixed(3)} rad off)`);
  });

  const headQ = () => page.evaluate(() => { const head = window.mrHouse.companions.selected.joints.head; return head.getWorldQuaternion(head.quaternion.clone()).toArray(); });
  const headPoint = await jointPos('head');
  g = await gripAt(headPoint);
  const q0 = await headQ();
  await step('grip on the head: move it and turn the controller to turn the head', async () => {
    await button('right', 'squeeze', 1); await wait(250);
    await page.evaluate(({ p }) => {
      const c = xrDevice.controllers.right;
      c.position.set(p[0] + 0.08, p[1], p[2]);
      c.quaternion.set(0, Math.sin(0.3), 0, Math.cos(0.3)); // 0.6 rad about Y
    }, { p: g });
    await wait(500);
    await button('right', 'squeeze', 0); await wait(300);
  }, async s => {
    assert.match(s.status, /head/);
    const held = await page.evaluate(() => window.mrHouse.companions.selected.heldJoints);
    assert.ok(held.includes('neck') && held.includes('head'), `neck and head held (${held})`);
    const q1 = await headQ();
    const dot = Math.abs(q0.reduce((t, v, i) => t + v * q1[i], 0));
    assert.ok(2 * Math.acos(Math.min(1, dot)) > 0.3, 'head turned with the controller');
  });
  await page.evaluate(() => xrDevice.controllers.right.quaternion.set(0, 0, 0, 1));

  // Save the hand-made pose from the floating menu; every companion gets it.
  const posed = await page.evaluate(() => window.mrHouse.companions.selected.capturePose().joints);
  await step('menu: Poses → Save pose', async () => {
    await aimAtButton('hud', 'menu:poses'); await tap('right', 'trigger');
    await aimAtButton('menu', 'savepose'); await tap('right', 'trigger');
  }, s => { assert.match(s.status, /Saved "My pose 1"/); assert.match(s.pose, /^my-/); });
  const savedPoses = await page.evaluate(() => JSON.parse(localStorage.getItem('mr-house:poses')));
  assert.equal(savedPoses.order.length, 1, 'pose saved to localStorage');
  const key = savedPoses.order[0];
  assert.equal(savedPoses.poses[key].lookWeight, 0, 'head placed by hand keeps still');
  await page.evaluate(() => { const { companions } = window.mrHouse; companions.select(companions.items.find(c => c !== companions.selected)); });
  await wait(300);
  await step('the saved pose works on the other companion', async () => { await aimAtButton('menu', `pose:${key}`); await tap('right', 'trigger'); await wait(900); },
    async s => {
      assert.equal(s.pose, key);
      const other = await page.evaluate(() => window.mrHouse.companions.selected.capturePose().joints);
      for (const joint of ['lUpperArm', 'neck', 'head']) {
        assert.ok(other[joint] && posed[joint].every((v, i) => Math.abs(v - other[joint][i]) < 1), `${joint} matches (${posed[joint]} vs ${other[joint]})`);
      }
    });
  await step('menu: close', async () => { await aimAtButton('menu', 'close'); await tap('right', 'trigger'); }, () => {});

  // Joint limits: pull a knee backwards. The hip stops at its limit (30° back) however
  // far it is pushed; with Limits off it just goes.
  {
    const before = await page.evaluate(() => window.mrHouse.companions.selected.poseKey);
    const thighBack = () => page.evaluate(() => {
      const c = window.mrHouse.companions.selected;
      const hip = c.grabJointWorld('lThigh'), knee = c.grabJointWorld('lShin');
      const forward = c.root.getWorldDirection(hip.clone());
      const d = knee.sub(hip);
      return Math.atan2(-d.dot(forward), -d.y) * 180 / Math.PI; // + = knee behind the hip
    });
    const kneeBack = degrees => page.evaluate(deg => {
      const c = window.mrHouse.companions.selected;
      const hip = c.grabJointWorld('lThigh'), knee = c.grabJointWorld('lShin');
      const length = knee.distanceTo(hip);
      const back = c.root.getWorldDirection(hip.clone()).negate();
      const a = deg * Math.PI / 180;
      return hip.clone().addScaledVector(back, Math.sin(a) * length).add({ x: 0, y: -Math.cos(a) * length, z: 0 }).toArray();
    }, degrees);
    await page.evaluate(() => window.mrHouse.companions.selected.setPose('stand', true));
    await wait(300);
    const knee0 = await jointPos('lShin');
    const kneeGrip = await gripAt(knee0);
    const toKnee = async deg => { const t = await kneeBack(deg); await moveTo(kneeGrip.map((v, i) => v + t[i] - knee0[i])); };
    await button('right', 'squeeze', 1); await wait(250);
    await toKnee(50);
    const held = await thighBack();
    assert.ok(held > 28 && held < 31, `hip stops at its 30° limit (${held.toFixed(1)}°)`);
    assert.equal(await page.evaluate(() => window.mrHouse.companions.selected.limitState('lShin')), 'limit');
    assert.ok(await page.evaluate(() => window.mrHouse.interaction.markers.children.some(d => d.visible && d.material === window.mrHouse.interaction._limitMaterial)), 'red dot at the limit');
    assert.ok((await page.evaluate(() => window.mrHouse.interaction.jointLabels)).some(t => /left knee.*at limit/.test(t)), 'tag says at limit');
    await toKnee(95);
    const pushed = await thighBack();
    assert.ok(pushed < 31, `pushed well past: still stopped (${pushed.toFixed(1)}°)`);
    assert.equal(await page.evaluate(() => window.mrHouse.companions.selected.limitState('lShin')), 'limit');
    await button('right', 'squeeze', 0); await wait(400);
    console.log('  ✓ joint limits: the hip stops at its limit (red dot, tag), also when pushed well past');

    await page.evaluate(() => window.mrHouse.companions.selected.setPose('stand', true));
    await wait(300);
    await aimAtButton('hud', 'menu:poses'); await tap('right', 'trigger');
    await aimAtButton('menu', 'tab:bones'); await tap('right', 'trigger');
    await aimAtButton('menu', 'limits'); await tap('right', 'trigger');
    assert.equal(await page.evaluate(() => window.mrHouse.interaction.limits), false, 'Bones tab: Limits off');
    await aimAtButton('menu', 'close'); await tap('right', 'trigger');
    const k1 = await jointPos('lShin');
    const g1 = await gripAt(k1);
    await button('right', 'squeeze', 1); await wait(250);
    const t1 = await kneeBack(55);
    await moveTo(g1.map((v, i) => v + t1[i] - k1[i]));
    const loose = await thighBack();
    await button('right', 'squeeze', 0); await wait(300);
    assert.ok(loose > 48, `Limits off: the hip goes past 30° freely (${loose.toFixed(1)}°)`);
    await page.evaluate(() => window.mrHouse.interaction.setLimits(true));
    console.log('  ✓ joint limits: Bones tab Limits off lets joints go anywhere');

    // Animations: a blend whose short way leaves the limits goes the long way round.
    const blend = await page.evaluate(() => {
      const { companions, interaction } = window.mrHouse;
      const c = companions.selected;
      const frames = [{ joints: { lUpperArm: [-160, 0, 0] }, blend: 1, hold: 0 }, { joints: { lUpperArm: [50, 0, 0] }, blend: 1, hold: 0 }];
      const report = c.limitReport({ frames });
      const mid = on => {
        interaction.setLimits(on);
        c.previewPose({ frames });
        const out = Object.fromEntries(Object.keys(c._target).map(k => [k, c._target[k].clone()]));
        c._poseTargets(out, c._poseStart + 1.5); // half way through the move into keyframe 2
        return c.root.position.clone().set(0, -1, 0).applyQuaternion(out.lUpperArm).toArray();
      };
      const limited = mid(true), loose = mid(false);
      interaction.setLimits(true);
      interaction.anim.frames = frames;
      const note = interaction.animLimitNote();
      interaction.anim.frames = [];
      c.previewPose(null);
      return { report, limited, loose, note };
    });
    assert.ok(blend.report.some(r => r.joint === 'lUpperArm' && r.path === 'long'), 'limit report: shoulder goes the long way');
    assert.ok(blend.limited[1] < 0 && blend.limited[2] > 0.5, `limits on: half way the arm is forward and down (${blend.limited.map(v => v.toFixed(2))})`);
    assert.ok(blend.loose[1] > 0, `limits off: the short way swings it up behind the back (${blend.loose.map(v => v.toFixed(2))})`);
    assert.match(blend.note, /left shoulder goes the long way/);
    await page.evaluate(key => window.mrHouse.companions.selected.setPose(key, true), before);
    await wait(300);
    console.log('  ✓ joint limits: animation blends go the long way round when the short way leaves the limits');
  }
  await page.evaluate(() => { const { companions } = window.mrHouse; companions.select(companions.items.find(c => c !== companions.selected)); });
  const styled = await page.evaluate(() => window.mrHouse.companions.items.indexOf(window.mrHouse.companions.selected));
  const selectedIndex = () => page.evaluate(() => window.mrHouse.companions.items.indexOf(window.mrHouse.companions.selected));

  // Wrist picker: which companion the controls act on, with a ▼ tag over it.
  await step('wrist ▶ picks the next companion', async () => { await aimAtButton('hud', 'pick:1'); await tap('right', 'trigger'); },
    async s => { assert.match(s.status, /Selected 1\./); assert.equal(await selectedIndex(), 0); });
  assert.equal(await page.evaluate(() => [...window.mrHouse.tags.sprites.keys()].length), 2, 'number tags over both companions');
  await step('wrist ◀ goes back', async () => { await aimAtButton('hud', 'pick:-1'); await tap('right', 'trigger'); },
    async () => assert.equal(await selectedIndex(), styled));

  // Grab the hips: the whole body shifts from its anchor.
  {
    const hips = await jointPos('hips');
    const anchor = (await state()).position;
    const g2 = await gripAt(hips);
    await step('grip on the hips shifts the whole body', async () => {
      await button('right', 'squeeze', 1); await wait(250);
      await moveTo(g2.map((v, i) => v + [0.2, -0.1, 0][i]));
      await button('right', 'squeeze', 0); await wait(300);
    }, async s => {
      assert.match(s.status, /whole body/);
      assert.deepEqual(s.position, anchor, 'the anchor stays');
      const moved = await jointPos('hips');
      assert.ok(Math.abs(moved[0] - hips[0] - 0.2) < 0.03 && Math.abs(moved[1] - hips[1] + 0.1) < 0.03, `hips moved (${sub(moved, hips).map(v => v.toFixed(2))})`);
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('mr-house:layout')));
      assert.ok(saved.companions[saved.selected].offset, 'body shift saved in the layout');
    });
  }

  // Two controllers: a hand each, at the same time.
  {
    const gripAtWith = async (which, point) => {
      await page.evaluate(({ which, p }) => xrDevice.controllers[which].position.set(...p), { which, p: point });
      await wait(250);
      const o = await page.evaluate(w => window.mrHouse.input.hands.find(h => h.handedness === w).origin.toArray(), which);
      const g = point.map((v, i) => 2 * v - o[i]);
      await page.evaluate(({ which, p }) => xrDevice.controllers[which].position.set(...p), { which, p: g });
      await wait(250);
      return g;
    };
    const leftHome = await page.evaluate(() => { const p = xrDevice.controllers.left.position; return [p.x, p.y, p.z]; });
    await page.evaluate(() => window.mrHouse.interaction.setPose('stand'));
    await wait(800);
    const l0 = await jointPos('lHand'), r0 = await jointPos('rHand');
    const gl = await gripAtWith('left', l0);
    const gr = await gripAtWith('right', r0);
    await step('grip a hand with each controller', async () => {
      await button('left', 'squeeze', 1); await wait(200);
      await button('right', 'squeeze', 1); await wait(200);
      await page.evaluate(({ gl, gr }) => {
        xrDevice.controllers.left.position.set(gl[0] - 0.05, gl[1] + 0.12, gl[2] + 0.1);
        xrDevice.controllers.right.position.set(gr[0] + 0.05, gr[1] + 0.12, gr[2] + 0.1);
      }, { gl, gr });
      await wait(500);
    }, async () => {
      assert.deepEqual(await page.evaluate(() => window.mrHouse.companions.selected.dragging.sort()), ['lHand', 'rHand'], 'both hands held');
      const l1 = await jointPos('lHand'), r1 = await jointPos('rHand');
      assert.ok(dist(l1, [l0[0] - 0.05, l0[1] + 0.12, l0[2] + 0.1]) < 0.05, `left hand followed (${dist(l1, [l0[0] - 0.05, l0[1] + 0.12, l0[2] + 0.1]).toFixed(3)})`);
      assert.ok(dist(r1, [r0[0] + 0.05, r0[1] + 0.12, r0[2] + 0.1]) < 0.05, `right hand followed (${dist(r1, [r0[0] + 0.05, r0[1] + 0.12, r0[2] + 0.1]).toFixed(3)})`);
    });
    await button('left', 'squeeze', 0); await button('right', 'squeeze', 0); await wait(300);
    // Headset feedback: the second grip took the joint the first controller already held
    // (it was the nearest) and dropped it. Held joints are skipped now.
    await page.evaluate(() => window.mrHouse.interaction.setPose('stand'));
    await wait(800);
    const l2 = await jointPos('lHand');
    const gl2 = await gripAtWith('left', l2);
    await button('left', 'squeeze', 1); await wait(200);
    await gripAtWith('right', l2); // right controller right onto the held hand
    await step('a second grip next to a held joint leaves the first one held', async () => { await button('right', 'squeeze', 1); await wait(300); }, async () => {
      const state = await page.evaluate(() => {
        const { interaction, input } = window.mrHouse;
        const by = side => interaction.grabs.get(input.hands.find(h => h.handedness === side));
        return { left: by('left')?.joint, right: by('right')?.joint ?? null, carrying: !!by('right') && !by('right').joint };
      });
      assert.equal(state.left, 'lHand', 'left controller still holds the hand');
      assert.notEqual(state.right, 'lHand', 'right took another joint (or none)');
      assert.equal(state.carrying, false, 'right did not pick up the whole companion');
    });
    await button('left', 'squeeze', 0); await button('right', 'squeeze', 0); await wait(300);
    // Anchors: grip a joint + trigger toggles it. An anchored foot stays put while the hips move;
    // with the hips un-anchored, dragging the other foot far pulls the body after it.
    {
      const offset = () => page.evaluate(() => window.mrHouse.companions.selected._offset.toArray());
      const anchored = j => page.evaluate(j => window.mrHouse.companions.selected.isAnchored(j), j);
      await page.evaluate(() => window.mrHouse.interaction.setPose('stand'));
      await wait(800);
      const foot = await jointPos('lFoot');
      await gripAtWith('left', foot);
      await step('grip the left foot + trigger anchors it (blue ring)', async () => {
        await button('left', 'squeeze', 1); await wait(200);
        await tap('left', 'trigger');
        await button('left', 'squeeze', 0); await wait(300);
      }, async s => {
        assert.match(s.status, /left foot stays there and is anchored/);
        assert.equal(await anchored('lFoot'), true);
        assert.ok(await page.evaluate(() => window.mrHouse.interaction._halos.some(h => h.visible)), 'blue ring drawn');
      });
      const hips = await jointPos('hips');
      const gh = await gripAtWith('right', hips);
      const rFoot0 = await jointPos('rFoot');
      await step('moving the hips leaves the anchored foot where it was', async () => {
        await button('right', 'squeeze', 1); await wait(200);
        await page.evaluate(g => xrDevice.controllers.right.position.set(g[0], g[1] - 0.05, g[2] + 0.12), gh);
        await wait(500);
      }, async () => {
        assert.ok(dist(await jointPos('lFoot'), foot) < 0.03, `anchored foot stayed (${dist(await jointPos('lFoot'), foot).toFixed(3)})`);
        assert.ok(dist(await jointPos('rFoot'), rFoot0) > 0.08, 'free foot came with the body');
      });
      await step('trigger while gripping the hips un-anchors them', async () => { await tap('right', 'trigger'); },
        async s => { assert.match(s.status, /hips free/); assert.equal(await anchored('hips'), false); });
      await button('right', 'squeeze', 0); await wait(300);
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('mr-house:layout')));
      assert.deepEqual(saved.companions[saved.selected].anchors.sort(), ['lFoot'], 'anchors saved in the layout');
      const footNow = await jointPos('lFoot');
      const before = await offset();
      const rf = await jointPos('rFoot');
      const gf = await gripAtWith('right', rf);
      await step('hips free: dragging the other foot far forward pulls the body, the anchored foot stays', async () => {
        await button('right', 'squeeze', 1); await wait(200);
        await page.evaluate(g => xrDevice.controllers.right.position.set(g[0], g[1] + 0.1, g[2] + 0.6), gf);
        await wait(700);
      }, async () => {
        const after = await offset();
        assert.ok(Math.hypot(after[0] - before[0], after[2] - before[2]) > 0.02, `body pulled (${JSON.stringify(before)} → ${JSON.stringify(after)})`);
        assert.ok(dist(await jointPos('lFoot'), footNow) < 0.03, `anchored foot stayed (${dist(await jointPos('lFoot'), footNow).toFixed(3)})`);
      });
      await button('right', 'squeeze', 0); await wait(300);
      await page.evaluate(() => window.mrHouse.companions.selected.setAnchors(['hips']));
      await page.evaluate(() => window.mrHouse.interaction.setPose('stand'));
    }
    await page.evaluate(p => { xrDevice.controllers.left.position.set(...p); xrDevice.controllers.right.position.set(0.25, 1.2, -0.2); }, leftHome);
    await wait(300);
  }

  // Hide / show all from the wrist panel.
  {
    const before = await selectedIndex();
    await step('wrist "Hide" hides the selected companion', async () => { await aimAtButton('hud', 'hide'); await tap('right', 'trigger'); }, async s => {
      assert.match(s.status, /hidden/);
      const hidden = await page.evaluate(i => { const c = window.mrHouse.companions.items[i]; return [c.hidden, c.root.visible, window.mrHouse.companions.hitTargets().includes(c.hitProxy)]; }, before);
      assert.deepEqual(hidden, [true, false, false], 'hidden, invisible, not aimable');
      assert.notEqual(await selectedIndex(), before, 'selection moved to a visible one');
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('mr-house:layout')));
      assert.equal(saved.companions[before].hidden, true, 'hidden saved in the layout');
    });
    await step('wrist "Show all" brings them back', async () => { await aimAtButton('hud', 'showall'); await tap('right', 'trigger'); },
      async () => assert.equal(await page.evaluate(() => window.mrHouse.companions.items.some(c => c.hidden || !c.root.visible)), false));
    await page.evaluate(i => window.mrHouse.companions.select(window.mrHouse.companions.items[i]), before);
  }

  // Hand gestures off: tracked hands can't place or select, only click menus. Quest Browser
  // (and IWER) give a tracked hand a gamepad with the pinch on button 0, so a hand must be
  // told apart by its XRHand, not by "has no gamepad".
  await step('wrist "Hands: off"', async () => { await aimAtButton('hud', 'hands'); await tap('right', 'trigger'); }, async s => {
    assert.match(s.status, /Hand gestures off/);
    assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('mr-house:settings'))).hands, false, 'saved');
  });
  {
    const handState = () => page.evaluate(() => {
      const hand = window.mrHouse.input.hands.find(h => h.handedness === 'right');
      return { isHand: hand.isHand, hasGamepad: hand.hasGamepad, accepts: window.mrHouse.input.acceptsWorld(hand), surface: !!hand.surface };
    });
    const where = () => page.evaluate(() => window.mrHouse.companions.selected.root.position.toArray());
    const pinch = async () => {
      await page.evaluate(() => xrDevice.hands.right.updatePinchValue(1)); await wait(250);
      await page.evaluate(() => xrDevice.hands.right.updatePinchValue(0)); await wait(300);
    };
    await page.evaluate(() => { xrDevice.primaryInputMode = 'hand'; });
    await wait(500);
    assert.equal(await page.evaluate(() => window.mrHouse.hud.mesh.visible), false, 'controllers put down: no wrist panel floating in front');
    await page.evaluate(() => xrDevice.hands.right.position.set(0.2, 1.3, -0.3));
    await wait(300);
    const before = await where();
    await step('hands off: a real tracked hand (with its Quest gamepad) can\'t place', pinch, async () => {
      const state = await handState();
      assert.equal(state.isHand, true, 'seen as a hand');
      assert.equal(state.accepts, false, 'hand ignored by the room');
      assert.deepEqual(await where(), before, 'companion not moved by the pinch');
      assert.equal(await page.evaluate(() => window.mrHouse.interaction.grabs.size), 0);
    });
    await page.evaluate(() => { window.mrHouse.interaction.toggleHandGestures(); });
    await step('hands on: the same hand acts on the room again', async () => wait(300), async () => {
      const state = await handState();
      assert.equal(state.accepts, true);
    });
    await page.evaluate(() => { window.mrHouse.interaction.toggleHandGestures(); xrDevice.primaryInputMode = 'controller'; });
    await wait(500);
    assert.equal(await page.evaluate(() => window.mrHouse.input.hands.filter(h => h.isController).length), 2, 'controllers back');
    assert.equal(await page.evaluate(() => window.mrHouse.hud.mesh.visible), true, 'wrist panel back with the controllers');
  }
  await aimAtButton('hud', 'hands'); await tap('right', 'trigger');
  assert.equal(await page.evaluate(() => window.mrHouse.input.handGestures), true);

  // Joint dots on / off.
  await page.evaluate(p => xrDevice.controllers.right.position.set(...p), await jointPos('lHand'));
  await wait(250);
  assert.ok(await markers() > 0);
  await step('wrist "Joints": on → fine → all → off', async () => {
    await aimAtButton('hud', 'joints'); await tap('right', 'trigger');
    assert.equal(await page.evaluate(() => window.mrHouse.interaction.jointsMode), 'fine');
    await aimAtButton('hud', 'joints'); await tap('right', 'trigger');
    assert.equal(await page.evaluate(() => window.mrHouse.interaction.jointsMode), 'all');
    await aimAtButton('hud', 'joints'); await tap('right', 'trigger');
  }, async () => { assert.equal(await page.evaluate(() => window.mrHouse.interaction.jointsMode), 'off'); assert.equal(await page.evaluate(() => window.mrHouse.interaction.showJoints), false); });
  await page.evaluate(p => xrDevice.controllers.right.position.set(...p), await jointPos('lHand'));
  await wait(250);
  assert.equal(await markers(), 0, 'no dots');
  await aimAtButton('hud', 'joints'); await tap('right', 'trigger');
  assert.equal(await page.evaluate(() => window.mrHouse.interaction.showJoints), true);

  // Room tab: pick, add a chosen character, remove.
  const count = async () => (await state()).count;
  await step('menu: Room tab, pick companion 1', async () => {
    await aimAtButton('hud', 'menu:room'); await tap('right', 'trigger');
    await aimAtButton('menu', 'select:0'); await tap('right', 'trigger');
  }, async () => assert.equal(await selectedIndex(), 0));
  await step('menu: add Wire Scout to the room', async () => { await aimAtButton('menu', 'addpkg:wire-scout'); await tap('right', 'trigger'); },
    async s => { assert.equal(s.count, 3); assert.equal(s.packageId, 'wire-scout'); });
  await step('menu: remove it from the room', async () => { await aimAtButton('menu', 'removecompanion'); await tap('right', 'trigger'); },
    async s => { assert.equal(s.count, 2); assert.match(s.status, /Removed Wire Scout/); });

  // Animate tab: two keyframes, a transition time, play, save for everyone.
  await page.evaluate(i => window.mrHouse.companions.select(window.mrHouse.companions.items[i]), styled);
  await page.evaluate(() => window.mrHouse.interaction.setPose('stand'));
  await step('menu: Animate tab, keyframe 1', async () => {
    await aimAtButton('menu', 'tab:animate'); await tap('right', 'trigger');
    await aimAtButton('menu', 'anim:add'); await tap('right', 'trigger');
  }, s => assert.match(s.status, /Keyframe 1 added/));
  await page.evaluate(() => window.mrHouse.interaction.setPose('point'));
  await wait(300);
  await step('keyframe 2, longer move-in', async () => {
    await aimAtButton('menu', 'anim:add'); await tap('right', 'trigger');
    await aimAtButton('menu', 'anim:blend:1'); await tap('right', 'trigger');
  }, async () => {
    const anim = await page.evaluate(() => window.mrHouse.interaction.anim);
    assert.equal(anim.frames.length, 2);
    assert.equal(anim.frames[1].blend, 1.1);
  });
  {
    // Every press is exactly 0.1 s; old off-grid times go to the next tenth; move-in stops at 0.1 s, hold at 0.
    const steps = await page.evaluate(() => {
      const { interaction } = window.mrHouse;
      const f = interaction.anim.frames[1];
      const out = [];
      for (let i = 0; i < 5; i++) { interaction.animation('blend', 1); out.push(f.blend); }
      f.blend = 0.65; interaction.animation('blend', 1); out.push(f.blend);
      f.blend = 0.65; interaction.animation('blend', -1); out.push(f.blend);
      for (let i = 0; i < 20; i++) interaction.animation('blend', -1);
      out.push(f.blend);
      const hold = f.hold; for (let i = 0; i < 10; i++) interaction.animation('hold', -1);
      out.push(f.hold);
      f.blend = 1.1; f.hold = hold;
      return out;
    });
    assert.deepEqual(steps, [1.2, 1.3, 1.4, 1.5, 1.6, 0.7, 0.6, 0.1, 0], `0.1 s steps (${steps})`);
    console.log('  ✓ keyframe times step a fixed 0.1 s');
  }
  {
    // Copy → next / end, move earlier / later: menu buttons; a copy has the times and sound and is its own keyframe.
    const shot = () => page.evaluate(() => { const { anim } = window.mrHouse.interaction; return { index: anim.index, ids: anim.frames.map(f => f.hold), n: anim.frames.length }; });
    await page.evaluate(() => { const { interaction } = window.mrHouse; window.keepFrames = interaction.anim.frames; interaction.anim.frames = [1, 2, 3].map(hold => ({ joints: { lUpperArm: [-10 * hold, 0, 0] }, blend: 1, hold, sound: `s${hold}` })); interaction.animation('sel', 1); window.mrHouse.menu.redraw(); });
    await aimAtButton('menu', 'anim:copy:end'); await tap('right', 'trigger');
    assert.deepEqual(await shot(), { index: 3, ids: [1, 2, 3, 2], n: 4 }, 'keyframe 4 is a copy of 2, and picked');
    assert.ok(await page.evaluate(() => { const [, a, , b] = window.mrHouse.interaction.anim.frames; return a !== b && a.joints !== b.joints && b.sound === 's2' && b.joints.lUpperArm[0] === -20; }), 'its own copy, sound too');
    await page.evaluate(() => { window.mrHouse.interaction.animation('sel', 0); window.mrHouse.menu.redraw(); });
    await aimAtButton('menu', 'anim:copy:next'); await tap('right', 'trigger');
    assert.deepEqual(await shot(), { index: 1, ids: [1, 1, 2, 3, 2], n: 5 }, 'copied right after it');
    await aimAtButton('menu', 'anim:move:1'); await tap('right', 'trigger');
    assert.deepEqual(await shot(), { index: 2, ids: [1, 2, 1, 3, 2], n: 5 }, 'moved later, still picked');
    await aimAtButton('menu', 'anim:move:-1'); await tap('right', 'trigger');
    assert.deepEqual(await shot(), { index: 1, ids: [1, 1, 2, 3, 2], n: 5 }, 'moved earlier');
    // No buttons on top of each other, with 1, 2 and 2 tight rows of keyframes.
    for (const n of [8, 16, 24]) {
      const clash = await page.evaluate(n => {
        const { interaction, menu } = window.mrHouse;
        interaction.anim.frames = Array.from({ length: n }, () => ({ joints: {}, blend: 1, hold: 1 }));
        interaction.anim.index = 0;
        menu.redraw();
        const b = menu.buttons, out = [];
        for (let i = 0; i < b.length; i++) for (let j = i + 1; j < b.length; j++) if (b[i].x < b[j].x + b[j].w && b[j].x < b[i].x + b[i].w && b[i].y < b[j].y + b[j].h && b[j].y < b[i].y + b[i].h) out.push(`${b[i].id}/${b[j].id}`);
        return { out, n: b.length };
      }, n);
      assert.ok(clash.n > 20 && !clash.out.length, `${n} keyframes: no overlapping buttons (${clash.out})`);
    }
    await page.evaluate(() => { const { interaction, menu } = window.mrHouse; interaction.anim.frames = window.keepFrames; interaction.animation('sel', 1); interaction.anim.adding = true; menu.redraw(); });
    console.log('  ✓ keyframes: copy to next / end, move earlier / later');
  }
  await step('ghost of the keyframe just added while posing the next', async () => { await wait(200); }, async () => {
    const g = await page.evaluate(() => {
      const { interaction, companions } = window.mrHouse;
      const c = companions.selected;
      const before = c.grabJointWorld('rHand').toArray();
      const points = c.sampleJoints(interaction._framePose(interaction.anim.frames[0]));
      const after = c.grabJointWorld('rHand').toArray();
      return { shown: interaction._ghosts.shown, frames: interaction.ghostFrames().map(f => f.kind), before, after, sampled: points.rHand.toArray() };
    });
    assert.deepEqual(g.shown, ['prev']);
    assert.deepEqual(g.frames, ['prev']);
    assert.ok(g.before.every((v, i) => Math.abs(v - g.after[i]) < 1e-6), 'sampling a keyframe leaves the shown pose alone');
  });
  await step('pick keyframe 1: ghost of keyframe 2 (after)', async () => { await aimAtButton('menu', 'anim:sel:0'); await tap('right', 'trigger'); await wait(600); }, async () => {
    const g = await page.evaluate(() => {
      const { interaction, companions } = window.mrHouse;
      const c = companions.selected;
      const ghost = interaction._ghostCache.get(interaction.anim.frames[1]).points.rHand.clone();
      return { shown: interaction._ghosts.shown, apart: c.root.localToWorld(ghost).distanceTo(c.grabJointWorld('rHand')), counts: interaction._ghosts.counts };
    });
    assert.deepEqual(g.shown, ['next']);
    assert.equal(g.counts.next.pointers, 5, 'pointers: head, hands, feet');
    assert.ok(g.apart > 0.15, `the pointing hand ghost is away from the standing hand (${g.apart.toFixed(2)} m)`);
  });
  await step('Ghosts button cycles before-only / off / both', async () => {
    for (let i = 0; i < 2; i++) { await aimAtButton('menu', 'anim:ghosts'); await tap('right', 'trigger'); }
  }, async s => {
    assert.match(s.status, /Ghosts off/);
    assert.deepEqual(await page.evaluate(() => window.mrHouse.interaction._ghosts.shown), []);
    await aimAtButton('menu', 'anim:ghosts'); await tap('right', 'trigger');
    assert.equal(await page.evaluate(() => window.mrHouse.interaction.ghosts), 'both');
  });
  await step('Animate: Bones filter opens in the tab and goes back to the keyframes', async () => {
    await aimAtButton('menu', 'animbones:open'); await tap('right', 'trigger');
  }, async () => {
    assert.deepEqual(await page.evaluate(() => [window.mrHouse.menu.tab, window.mrHouse.menu.animBones, window.mrHouse.interaction.editing]), ['animate', true, true]);
    await aimAtButton('menu', 'animbones:close'); await tap('right', 'trigger');
    assert.equal(await page.evaluate(() => window.mrHouse.menu.animBones), false);
  });
  const arm = () => page.evaluate(() => window.mrHouse.companions.selected.joints.rUpperArm.quaternion.toArray());
  await step('▶ Play loops between the keyframes', async () => { await aimAtButton('menu', 'anim:play'); await tap('right', 'trigger'); }, async () => {
    const samples = [];
    for (let i = 0; i < 14; i++) { samples.push(await arm()); await wait(300); } // ~4 s: a whole loop even on a slow run
    const spread = Math.max(...samples.map(q => 2 * Math.acos(Math.min(1, Math.abs(q.reduce((t, v, j) => t + v * samples[0][j], 0))))));
    assert.ok(spread > 0.8, `the arm moves (${spread.toFixed(2)} rad)`);
  });
  await step('Save animation', async () => { await aimAtButton('menu', 'anim:save'); await tap('right', 'trigger'); },
    s => { assert.match(s.status, /Saved "My animation 1"/); assert.match(s.pose, /^my-/); });
  const animKey = (await state()).pose;
  assert.ok(await page.evaluate(k => window.mrHouse.companions.items.every(c => c.poses[k]?.frames?.length === 2), animKey), 'every companion has the animation');
  await page.evaluate(() => window.mrHouse.interaction.setPose('stand'));
  const layout = await page.evaluate(() => JSON.parse(localStorage.getItem('mr-house:layout')));
  assert.equal(layout.companions.length, 2, 'layout saved');
  assert.equal(layout.companions[layout.selected].style.outfit.skirt, '#e11d48', 'outfit saved');
  console.log('  ✓ layout saved to localStorage');

  // Clothes: a VRoid-style model with separate Tops / Bottoms / Shoes meshes (made in memory).
  const glb = [...await clothedModel()];
  await page.evaluate(async bytes => {
    const { library, companions } = window.mrHouse;
    await library.addLocal({ id: 'clothes-test', name: 'Clothes test', model: new Blob([new Uint8Array(bytes)]) });
    companions.add('local-clothes-test', { position: [0.5, 0, -1.4] });
  }, glb);
  const clothes = () => page.evaluate(() => {
    const c = window.mrHouse.companions.selected;
    return { ids: c.garments.map(g => g.id), worn: Object.fromEntries(c.garments.map(g => [g.id, c.isWorn(g.id)])), style: c.style.garments,
      topsVisible: c.model.getObjectByName('N00_002_01_Tops_01_CLOTH').visible };
  });
  assert.deepEqual((await clothes()).ids, ['tops', 'bottoms', 'shoes'], 'VRoid garment meshes found, body skipped');

  // Saved poses reach models loaded later; joints grab on the model's own bones.
  assert.ok(await page.evaluate(k => window.mrHouse.companions.selected.poseOrder.includes(k), key), 'saved pose offered on a rigged model loaded later');
  await page.evaluate(k => window.mrHouse.interaction.setPose(k), key);
  await wait(1500); // let the pose blend finish, even on a slow run
  assert.equal((await state()).pose, key);
  {
    const elbow = await jointPos('lForearm');
    const shoulder = await jointPos('lUpperArm');
    const g = await gripAt(elbow);
    const target = [elbow[0] - 0.1, elbow[1] + 0.12, elbow[2] + 0.12];
    await step('grip on a rigged model\'s elbow', async () => {
      await button('right', 'squeeze', 1); await wait(250);
      await moveTo(g.map((v, i) => v + target[i] - elbow[i]));
      await wait(300);
      await button('right', 'squeeze', 0); await wait(300);
    }, async s => {
      assert.match(s.status, /left elbow/);
      const off = angle(sub(await jointPos('lForearm'), shoulder), sub(target, shoulder));
      assert.ok(off < 0.1, `model elbow points at the controller (${off.toFixed(3)} rad off)`);
    });
  }
  // Edit the saved animation: open it, change keyframe 1's move-in, save changes (same key, same name).
  await step('menu: Poses → pick the animation → Edit ▶', async () => {
    await aimAtButton('menu', 'tab:poses'); await tap('right', 'trigger');
    await aimAtButton('menu', `pose:${animKey}`); await tap('right', 'trigger');
    await aimAtButton('menu', 'editanim'); await tap('right', 'trigger');
  }, async s => {
    assert.match(s.status, /Editing "My animation 1"/);
    const anim = await page.evaluate(() => window.mrHouse.interaction.anim);
    assert.equal(anim.frames.length, 2); assert.equal(anim.editing, animKey);
    assert.equal(await page.evaluate(() => window.mrHouse.menu.tab), 'animate');
  });
  await step('change a time, Save changes', async () => {
    await aimAtButton('menu', 'anim:hold:1'); await tap('right', 'trigger');
    await aimAtButton('menu', 'anim:save'); await tap('right', 'trigger');
  }, async s => {
    assert.equal(s.pose, animKey, 'same animation, not a new one');
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('mr-house:poses')));
    assert.equal(saved.poses[animKey].frames[0].hold, 0.5, 'keyframe 1 hold changed');
    assert.equal(saved.poses[animKey].label, 'My animation 1');
    assert.equal(saved.order.filter(k => saved.poses[k].frames).length, 1, 'still one animation');
  });
  // Rename it on the menu's keyboard.
  await step('menu: Rename → type "Hi" → OK', async () => {
    await aimAtButton('menu', 'tab:poses'); await tap('right', 'trigger');
    await aimAtButton('menu', 'renamepose'); await tap('right', 'trigger');
    for (const id of ['clear', 'H', 'I', 'ok']) { await aimAtButton('menu', `key:${id}`); await tap('right', 'trigger'); }
  }, async s => {
    assert.match(s.status, /Renamed to "Hi"/);
    assert.equal(await page.evaluate(k => window.mrHouse.companions.items.every(c => c.poses[k].label === 'Hi'), animKey), true, 'every companion sees the name');
  });
  await step('menu: Poses tab', async () => { await aimAtButton('menu', `pose:${key}`); await tap('right', 'trigger'); }, () => {});
  await step('menu: delete the saved pose', async () => { await aimAtButton('menu', 'deletepose'); await tap('right', 'trigger'); },
    async s => {
      assert.match(s.status, /Deleted/);
      assert.ok(await page.evaluate(k => window.mrHouse.companions.items.every(c => !c.poseOrder.includes(k) && c.poseKey !== k), key), 'gone from every companion');
      assert.ok(!(await page.evaluate(() => JSON.parse(localStorage.getItem('mr-house:poses')))).order.includes(key), 'removed from storage');
    });
  await step('menu: Clothes tab, take the top off', async () => {
    await aimAtButton('menu', 'tab:clothes'); await tap('right', 'trigger');
    await aimAtButton('menu', 'garment:tops'); await tap('right', 'trigger');
  }, s => assert.match(s.status, /Tops off/));
  let worn = await clothes();
  assert.equal(worn.topsVisible, false, 'top mesh hidden');
  assert.deepEqual(worn.style, { tops: false });
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('mr-house:layout')));
  assert.equal(saved.companions[saved.selected].style.garments.tops, false, 'clothes saved in the layout');
  await step('menu: All on', async () => { await aimAtButton('menu', 'garment:all'); await tap('right', 'trigger'); }, () => {});
  worn = await clothes();
  assert.equal(worn.topsVisible, true);
  assert.deepEqual(worn.style, {});
  await step('menu: close', async () => { await aimAtButton('menu', 'close'); await tap('right', 'trigger'); }, () => {});
  // Fine bones on the rigged model: fingers, mouth (Fcl_MTH_A morph), eyes.
  {
    const fine = () => page.evaluate(() => window.mrHouse.companions.selected.fineValues());
    const points = await page.evaluate(() => window.mrHouse.companions.selected.fineGrabJoints);
    assert.deepEqual(points.sort(), ['eyes', 'lIndex', 'lLittle', 'lMiddle', 'lRing', 'lThumb', 'mouth', 'rIndex', 'rLittle', 'rMiddle', 'rRing', 'rThumb'], 'fingers, mouth and eyes found');
    await page.evaluate(() => window.mrHouse.interaction.setPose('stand'));
    await wait(800);
    const handTo = j => page.evaluate(j => { const c = window.mrHouse.companions.selected; return c.grabJointWorld(j).distanceTo(c.bones.lHand.getWorldPosition(c.grabJointWorld(j).clone())); }, j);
    const straight = await handTo('lIndex');
    // In "stand" the arms hang down with the palms facing the body: a curled finger moves in towards it (−x for the left hand).
    const tipX = () => page.evaluate(() => { const c = window.mrHouse.companions.selected; return c.root.worldToLocal(c.grabJointWorld('lIndex')).x - c.root.worldToLocal(c.bones.lHand.getWorldPosition(c.grabJointWorld('lIndex').clone())).x; });
    const straightX = await tipX();
    await step('menu: Hands tab → Left → Fist', async () => {
      await aimAtButton('hud', 'menu:poses'); await tap('right', 'trigger');
      await aimAtButton('menu', 'tab:hands'); await tap('right', 'trigger');
      await aimAtButton('menu', 'handside:l'); await tap('right', 'trigger');
      await aimAtButton('menu', 'shape:fist'); await tap('right', 'trigger');
    }, async () => {
      const v = await fine();
      assert.deepEqual([v.lIndex, v.rIndex], [[1, 0], undefined], 'left fist only');
      const curled = await handTo('lIndex');
      assert.ok(curled < straight - 0.03, `fingertip curled in towards the hand (${straight.toFixed(3)} → ${curled.toFixed(3)} m)`);
      const curledX = await tipX();
      assert.ok(curledX < straightX - 0.02, `curled towards the palm, not backwards (${straightX.toFixed(3)} → ${curledX.toFixed(3)})`);
    });
    const fistTip = await jointPos('lIndex');
    await step('menu: Straight, Fine joints on', async () => {
      await aimAtButton('menu', 'shape:straight'); await tap('right', 'trigger');
      await aimAtButton('menu', 'finemode'); await tap('right', 'trigger');
    }, async s => { assert.match(s.status, /Fine joints: small dots/); assert.equal(await page.evaluate(() => window.mrHouse.interaction.jointsMode), 'fine'); });
    await step('menu: close', async () => { await aimAtButton('menu', 'close'); await tap('right', 'trigger'); }, () => {});
    assert.equal(await markers(), 12, 'a small dot per fingertip, chin and eyes');
    {
      // Just past the index tip, away from the middle one (they're ~2 cm apart and breathing moves them: nearest must be the index).
      const index = await jointPos('lIndex'), middle = await jointPos('lMiddle');
      const g = await gripAt(index.map((v, i) => v + (v - middle[i]) * 0.4));
      const tip = await jointPos('lIndex');
      await step('fine: grip the left index fingertip, curl it in', async () => {
        await button('right', 'squeeze', 1); await wait(250);
        await moveTo(g.map((v, i) => v + fistTip[i] - tip[i]));
        await button('right', 'squeeze', 0); await wait(300);
      }, async s => {
        assert.match(s.status, /left index finger/);
        const v = await fine();
        assert.ok(v.lIndex[0] > 0.6, `finger curled (${v.lIndex})`);
        assert.equal(v.lMiddle[0], 0, 'only that finger');
      });
    }
    {
      const chin = await jointPos('mouth');
      const g = await gripAt(chin);
      await step('fine: pull the chin down → mouth opens', async () => {
        await button('right', 'squeeze', 1); await wait(250);
        await moveTo(g.map((v, i) => v + [0, -0.04, 0][i]));
        await button('right', 'squeeze', 0); await wait(300);
      }, async s => {
        assert.match(s.status, /chin/);
        const v = await fine();
        assert.ok(v.mouth[0] > 0.5, `mouth open (${v.mouth})`);
        const morph = await page.evaluate(() => window.mrHouse.companions.selected.model.getObjectByName('N00_000_00_Face_00_SKIN').morphTargetInfluences[1]);
        assert.ok(morph > 0.5, `Fcl_MTH_A morph on (${morph})`);
      });
    }
    {
      const eyes = await jointPos('eyes');
      const g = await gripAt(eyes);
      const eyeQ = () => page.evaluate(() => window.mrHouse.companions.selected.model.getObjectByName('J_Adj_L_FaceEye').quaternion.toArray());
      const q0 = await eyeQ();
      await step('fine: move the eye dot sideways → eyes turn', async () => {
        await button('right', 'squeeze', 1); await wait(250);
        await moveTo(g.map((v, i) => v + [0.04, 0.02, 0][i]));
        await button('right', 'squeeze', 0); await wait(300);
      }, async s => {
        assert.match(s.status, /eye direction/);
        const v = await fine();
        assert.ok(Math.abs(v.eyes[0]) > 10 && v.eyes[1] > 5, `eyes turned (${v.eyes})`);
        const q1 = await eyeQ();
        assert.ok(Math.abs(q0.reduce((t, x, i) => t + x * q1[i], 0)) < 0.995, 'eye bone turned');
      });
    }
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('mr-house:layout')));
    assert.ok(saved.companions[saved.selected].fine?.mouth, 'fine values saved with the room');
    const captured = await page.evaluate(() => window.mrHouse.companions.selected.capturePose().fine);
    assert.ok(captured.lIndex[0] > 0.6 && captured.mouth[0] > 0.5 && captured.eyes, 'a saved pose keeps fingers, mouth and eyes');
    await page.evaluate(() => window.mrHouse.interaction.setPose('stand'));
    assert.deepEqual(await fine(), {}, 'a pose change resets them');
    // "All": every bone nothing else drives (the fixture's ponytail) gets a purple dot to swing.
    await step('wrist "Joints": fine → all', async () => { await aimAtButton('hud', 'joints'); await tap('right', 'trigger'); }, async s => {
      assert.match(s.status, /All joints: 3 purple \+ \d+ pink bones/);
      assert.deepEqual(await page.evaluate(() => window.mrHouse.companions.selected.extraGrabJoints.sort()), ['x:J_Sec_Hair1_01', 'x:J_Sec_Hair2_01', 'x:J_Sec_Skirt1_01'],
        'the ponytail and skirt bones only: not the body, fingers or eyes');
    });
    {
      // Bottoms off: the skirt bones' dots (purple and pink) go; on again: back.
      const skirtDots = () => page.evaluate(() => { const c = window.mrHouse.companions.selected; return [...c.extraGrabJoints, ...c.skippedGrabJoints].filter(k => /Skirt/.test(k)).sort(); });
      assert.deepEqual(await skirtDots(), ['x:J_Sec_Skirt1_01', 'x:J_Sec_Skirt2_01'], 'skirt dots while worn');
      await page.evaluate(() => window.mrHouse.interaction.toggleGarment('bottoms'));
      assert.deepEqual(await skirtDots(), [], 'bottoms off: their bones have no dots');
      assert.equal(await page.evaluate(() => window.mrHouse.companions.selected.nearbyExtraJoints(window.mrHouse.companions.selected.grabJointWorld('x:J_Sec_Skirt1_01'), 0.02).length), 0, 'and can\'t be gripped');
      assert.ok(await page.evaluate(() => window.mrHouse.companions.selected.extraGrabJoints.includes('x:J_Sec_Hair1_01')), 'hair dots stay');
      await page.evaluate(() => window.mrHouse.interaction.toggleGarment('bottoms'));
      assert.deepEqual(await skirtDots(), ['x:J_Sec_Skirt1_01', 'x:J_Sec_Skirt2_01'], 'bottoms on: dots back');
      console.log('  ✓ bones of clothes taken off lose their dots');
    }
    {
      // Bone groups (Bones tab): dots grouped by bone name, nearest the controllers first; hide one group.
      const groups = () => page.evaluate(() => window.mrHouse.interaction.boneGroupList());
      const hair = await jointPos('x:J_Sec_Hair1_01');
      await moveTo(hair);
      let list = await groups();
      const names = list.map(g => g.name);
      for (const n of ['Hair', 'Skirt', 'Fingers', 'Face']) assert.ok(names.includes(n), `group ${n} in ${names}`);
      assert.ok(list.slice(0, 2).some(g => g.name === 'Hair'), `hair is among the nearest: ${JSON.stringify(list.slice(0, 3))}`);
      assert.ok(list.every((g, i) => !i || Math.round(list[i - 1].heat) >= Math.round(g.heat)), 'most near first');
      console.log('    groups:', list.map(g => `${g.name} ${g.near}/${g.total}`).join(', '));
      assert.ok(list.find(g => g.name === 'Hair').near >= 2, 'its dots count as near');
      await page.evaluate(() => window.mrHouse.menu.open('bones', window.mrHouse.runtime.getViewerPosition().clone(), window.mrHouse.runtime.getViewerForward()));
      await wait(400);
      await step('menu: Bones tab, hide Hair', async () => { await aimAtButton('menu', 'bonegroup:Hair'); await tap('right', 'trigger'); },
        async s => assert.match(s.status, /Hair bones hidden/));
      const extra = () => page.evaluate(() => [...window.mrHouse.companions.selected.extraGrabJoints, ...window.mrHouse.companions.selected.skippedGrabJoints]);
      assert.ok(!(await extra()).some(k => /Hair/.test(k)), 'no hair dots');
      assert.ok((await extra()).some(k => /Skirt/.test(k)), 'skirt dots stay');
      assert.equal(await page.evaluate(() => { const c = window.mrHouse.companions.selected; return c.nearbyExtraJoints(c.grabJointWorld('x:J_Sec_Hair1_01'), 0.05).filter(n => /Hair/.test(n.joint)).length; }), 0, 'hair can\'t be gripped');
      list = await groups();
      assert.equal(list.find(g => g.name === 'Hair').hidden, true, 'listed as hidden (so it can be shown again)');
      let saved = await page.evaluate(() => JSON.parse(localStorage.getItem('mr-house:layout')));
      assert.deepEqual(saved.companions[saved.selected].boneGroupsOff, ['Hair'], 'saved in the layout');
      await page.evaluate(() => window.mrHouse.interaction.toggleBoneGroup('Face'));
      assert.ok(!(await page.evaluate(() => window.mrHouse.companions.selected.shownFineJoints)).some(k => k === 'mouth' || k === 'eyes'), 'Face hides the chin / eye dots');
      await step('menu: Show all', async () => { await aimAtButton('menu', 'bonegroup:all'); await tap('right', 'trigger'); },
        async s => assert.match(s.status, /every bone group shown/));
      assert.ok((await extra()).some(k => /Hair/.test(k)), 'hair dots back');
      saved = await page.evaluate(() => JSON.parse(localStorage.getItem('mr-house:layout')));
      assert.equal(saved.companions[saved.selected].boneGroupsOff, undefined, 'nothing hidden in the layout');
      await page.evaluate(() => window.mrHouse.menu.close());
      console.log('  ✓ bone groups hide / show, nearest first');
      // Item track on a rigged model: hair (purple dot) and mouth (chin dot) linked to the item follow it.
      const tl = await page.evaluate(async () => {
        const { interaction, menu, companions, runtime } = window.mrHouse;
        const c = companions.selected;
        const sleep = ms => new Promise(res => setTimeout(res, ms));
        interaction.setPose('stand');
        await sleep(400);
        menu.open('animate', runtime.getViewerPosition().clone(), runtime.getViewerForward());
        menu._handle('animtrack:open');
        menu._handle('trackitem:book');
        const at = v => c.setTrackWorld(c.root.matrixWorld.clone().makeTranslation(v.x, v.y, v.z));
        const hair = 'x:J_Sec_Hair1_01';
        const dot0 = c.grabJointWorld(hair), chin0 = c.grabJointWorld('mouth');
        const local = () => c.bones.head.worldToLocal(c.grabJointWorld(hair)); // the head may turn to look at you
        const local0 = local();
        at(dot0);
        await sleep(200);
        interaction.toggleTrackLink(c, hair);
        const linked = !!interaction.anim.track.links[hair];
        const side = c.grabJointWorld(hair).set(0.06, 0, 0);
        const target = dot0.clone().add(side);
        at(target);
        await sleep(500);
        const hairMoved = c.grabJointWorld(hair).distanceTo(dot0), hairGap = c.grabJointWorld(hair).distanceTo(target);
        interaction.toggleTrackLink(c, hair);
        at(chin0);
        await sleep(200);
        interaction.toggleTrackLink(c, 'mouth');
        at(chin0.clone().add(side.set(0, -0.03, 0)));
        await sleep(500);
        const mouth = c.fineValues().mouth?.[0] ?? 0, kept = c._heldFine.mouth;
        const torso = c.canLink('spine'), finger = c.canLink('lIndex');
        interaction.animation('clear');
        menu._handle('animtrack:close');
        menu.close();
        await sleep(400);
        return { linked, hairMoved, hairGap, mouth, kept: kept ?? null, after: c.fineValues().mouth?.[0] ?? 0, back: local().distanceTo(local0) * c.bones.head.getWorldScale(dot0).x, torso, finger };
      });
      console.log('    track bones:', JSON.stringify(tl, (k, v) => typeof v === 'number' ? +v.toFixed(3) : v));
      assert.ok(tl.linked && tl.finger && !tl.torso, 'purple bone dots, fingertips and face dots can be linked (not unknown names)');
      assert.ok(tl.hairMoved > 0.02 && tl.hairGap < 0.04, `the linked hair follows the item (moved ${tl.hairMoved.toFixed(3)}, ${tl.hairGap.toFixed(3)} m off)`);
      assert.ok(tl.mouth > 0.3 && tl.kept === null, `the linked chin opens the mouth as the item goes down (${tl.mouth.toFixed(2)}), not kept by hand`);
      assert.ok(tl.after < 0.05 && tl.back < 0.01, 'track gone: mouth and hair back');
      console.log('  ✓ item track 2 on a rigged model: hair bone and mouth linked to the item');
      // Keyframe ghosts of a rigged model: moved fingers / hair show as thin sticks, pointers for head, hands, feet, eyes.
      const gb = await page.evaluate(() => {
        const { companions, interaction } = window.mrHouse;
        const c = companions.selected;
        c.setPose('stand', true);
        const finger = c.fineRig.fingers.lIndex.bones[0];
        const before = finger.quaternion.clone();
        const points = c.sampleJoints({ ...c.poses.stand, fine: { lIndex: [1, 0] }, extra: {}, label: 'Keyframe' });
        const moved = points.bones.moved;
        const list = c.ghostBoneList(moved);
        interaction.toggleBoneGroup('Fingers');
        const hidden = c.ghostBoneList(moved).filter(g => g.group === 'Fingers').length;
        interaction.toggleBoneGroup('Fingers');
        const segs = interaction._ghostSegments(points.bones, list);
        return {
          finger: moved.has(finger), list: list.length, fingers: list.filter(g => g.group === 'Fingers').length, hidden,
          segments: segs.segments.length, put: before.angleTo(finger.quaternion),
          pointers: points.pointers.map(p => p.key + (p.palm ? '+palm' : '')),
          dirs: Object.fromEntries(points.pointers.map(p => [p.key, p.to.clone().sub(p.from).normalize().toArray()]))
        };
      });
      assert.ok(gb.finger, 'the curled finger counts as moved');
      assert.ok(gb.fingers >= 2 && gb.segments >= gb.fingers, `finger bones drawn (${gb.fingers} bones, ${gb.segments} sticks)`);
      assert.equal(gb.hidden, 0, 'hidden Fingers group leaves the ghost too');
      assert.ok(gb.put < 1e-6, 'finger put back after sampling');
      for (const k of ['head', 'lHand+palm', 'rHand+palm', 'lFoot', 'rFoot', 'eyes']) assert.ok(gb.pointers.includes(k), `pointer ${k} in ${gb.pointers}`);
      // Standing: head, feet and eyes point forward (+Z), hands down.
      for (const k of ['head', 'lFoot', 'rFoot', 'eyes']) assert.ok(gb.dirs[k][2] > 0.6, `${k} points forward: ${gb.dirs[k].map(v => v.toFixed(2))}`);
      for (const k of ['lHand', 'rHand']) assert.ok(gb.dirs[k][1] < -0.5, `${k} points down: ${gb.dirs[k].map(v => v.toFixed(2))}`);
      console.log('  ✓ ghosts show moved fingers and which way head / hands / feet / eyes point');
      // Rig view on a rigged model: its own copy of the model, dots on the model's bones, arcs, Try bends that copy only.
      const rig = await page.evaluate(() => {
        const { rigView, companions } = window.mrHouse;
        rigView.show('local-clothes-test');
        rigView.select('lUpperArm');
        const input = document.querySelector('.rig-axis[data-axis=z] input[data-kind=try]');
        input.value = 80; input.dispatchEvent(new Event('input'));
        const copy = rigView.companion, room = companions.items.find(c => c.packageId === 'local-clothes-test');
        copy.root.updateMatrixWorld(true);
        const hand = copy.bones.lHand.getWorldPosition(copy.root.position.clone()), shoulder = copy.bones.lUpperArm.getWorldPosition(copy.root.position.clone());
        const result = { arcs: rigView.arcs.children[0]?.children.length ?? 0, raised: hand.y - shoulder.y, roomHeld: room.heldJoints.includes('lUpperArm') };
        rigView.close();
        return result;
      });
      assert.ok(rig.arcs >= 7, `arcs + needle drawn (${rig.arcs})`);
      assert.ok(rig.raised > -0.25, `Try raised the model's arm (${rig.raised.toFixed(2)} m below the shoulder)`);
      assert.ok(!rig.roomHeld, 'the companion in the room is untouched');
      console.log('  ✓ Rig view on a rigged model');
      // Every bone in the Rig view: minor bones (hair, fingers…) with their own limits; branches open in the tree.
      await page.evaluate(() => window.mrHouse.rigView.show('local-clothes-test'));
      const shown = () => page.evaluate(() => [...document.querySelectorAll('#rig-tree .rig-node')].map(b => b.dataset.joint));
      let rows = await shown();
      assert.ok(rows.includes('x:J_Sec_Hair1_01') && !rows.includes('x:J_Sec_Hair2_01'), 'hair branch closed at first');
      assert.ok(rows.includes('lHand') && rows.includes('x:J_Bip_L_Index1'), 'body joints open, first finger bones listed');
      await page.evaluate(() => document.querySelector('.rig-toggle[data-toggle="x:J_Sec_Hair1_01"]').click()); // in MR: the XR canvas covers the page
      assert.ok((await shown()).includes('x:J_Sec_Hair2_01'), '▸ opens the branch');
      await page.evaluate(() => document.querySelector('.rig-node[data-joint="x:J_Sec_Hair2_01"]').click());
      const minor = await page.evaluate(() => {
        const { rigView, jointLimits } = window.mrHouse;
        const input = document.querySelector('.rig-axis[data-axis=x] input[data-kind=try]');
        input.value = 50; input.dispatchEvent(new Event('input'));
        const bone = rigView.companion.model.getObjectByName('J_Sec_Hair2_01');
        const turned = rigView.companion.minorAngles('x:J_Sec_Hair2_01').x;
        const max = document.querySelector('.rig-axis[data-axis=x] input[data-kind=max]');
        max.value = 20; max.dispatchEvent(new Event('input'));
        rigView.select('x:J_Bip_L_Index2');
        const mirror = document.querySelector('#rig-mirror')?.textContent;
        return {
          selected: rigView.selected, arcs: rigView.arcs.children[0]?.children.length ?? 0, turned, bone: !!bone,
          limit: jointLimits.of(rigView.pkg, 'x:J_Sec_Hair2_01').x, title: !!document.querySelector('.rig-joint-title'), mirror,
          entries: rigView.entries.length, minorCount: rigView.entries.filter(e => e.minor).length
        };
      });
      assert.ok(minor.minorCount > 20, `minor bones listed (${minor.minorCount} of ${minor.entries})`);
      assert.ok(Math.abs(minor.turned - 50) < 1, `Try turns the hair bone (${minor.turned.toFixed(1)}°)`);
      assert.deepEqual(minor.limit, [-90, 20], 'hair limit changed');
      assert.equal(minor.selected, 'x:J_Bip_L_Index2');
      assert.ok(minor.arcs >= 7, 'arcs on a minor bone');
      assert.equal(minor.mirror, 'Copy to J_Bip_R_Index2', 'other side found by name');
      // Copy to the other side takes the bone's location and unlocked moves too, mirrored (x = the character's left).
      const copied = await page.evaluate(() => {
        const { rigView, jointLimits } = window.mrHouse;
        const pkg = rigView.pkg;
        jointLimits.setOffset(pkg.id, 'J_Bip_L_Index2', [4, -2, 3]);
        jointLimits.setMoveAxis(pkg, 'J_Bip_L_Index2', 'x', [-10, 30]);
        jointLimits.setMoveAxis(pkg, 'J_Bip_L_Index2', 'z', [-5, 0]);
        jointLimits.setMoveAxis(pkg, 'J_Bip_R_Index2', 'y', [-8, 8]); // the other side's own unlock goes (it copies)
        rigView.select('x:J_Bip_L_Index2');
        document.querySelector('#rig-mirror').click();
        return { offset: jointLimits.offset(pkg, 'J_Bip_R_Index2'), moves: jointLimits.moveOf(pkg, 'J_Bip_R_Index2') };
      });
      assert.deepEqual(copied.offset, [-4, -2, 3], 'location mirrored');
      assert.deepEqual(copied.moves, { x: [-30, 10], z: [-5, 0] }, 'moves mirrored');
      await page.evaluate(() => { const { rigView, jointLimits } = window.mrHouse; jointLimits.reset(rigView.pkg.id); jointLimits.resetOffsets(rigView.pkg.id); jointLimits.resetMoves(rigView.pkg.id); rigView.close(); });
      console.log('  ✓ Rig view lists every bone; minor bones have limits, Try, arcs, copy to the other side');
      // Clothes filter in the Rig view: taking the bottoms off hides the skirt flap's bones (this view only).
      const clothes = await page.evaluate(() => {
        const { rigView, companions } = window.mrHouse;
        rigView.show('local-clothes-test');
        const skirt = () => rigView.entries.filter(e => e.key.startsWith('x:J_Sec_Skirt'));
        const shownSkirt = () => skirt().filter(e => rigView._clothesShown(e.key)).length;
        const chips = [...document.querySelectorAll('#rig-clothes .rig-garment')].map(b => b.dataset.garment).filter(Boolean);
        const bottoms = rigView.companion.garments.find(g => /bottom/i.test(g.label));
        const before = shownSkirt();
        rigView.select('x:J_Sec_Skirt1_01');
        document.querySelector(`.rig-garment[data-garment="${bottoms.id}"]`).click();
        const after = shownSkirt();
        const rows = [...document.querySelectorAll('#rig-tree .rig-node')].map(b => b.dataset.joint);
        const room = companions.items.find(c => c.packageId === 'local-clothes-test');
        const result = {
          chips: chips.length, total: skirt().length, before, after, selected: rigView.selected,
          rowsWithSkirt: rows.filter(r => r.startsWith('x:J_Sec_Skirt')).length, hair: rigView._clothesShown('x:J_Sec_Hair1_01'),
          off: !document.querySelector(`.rig-garment[data-garment="${bottoms.id}"]`).classList.contains('on'),
          note: document.querySelector('#rig-clothes-note')?.textContent ?? '', roomWorn: room.isWorn(bottoms.id)
        };
        document.querySelector('#rig-clothes-all').click();
        result.restored = shownSkirt();
        rigView.close();
        return result;
      });
      assert.ok(clothes.chips >= 3, `a button per garment (${clothes.chips})`);
      assert.ok(clothes.total >= 2 && clothes.before === clothes.total, `skirt bones listed with the bottoms on (${clothes.before}/${clothes.total})`);
      assert.equal(clothes.after, 0, 'bottoms off hides the skirt bones');
      assert.equal(clothes.rowsWithSkirt, 0, 'skirt bones gone from the tree');
      assert.ok(clothes.selected && !clothes.selected.startsWith('x:J_Sec_Skirt'), `picked bone moves off the hidden skirt (${clothes.selected})`);
      assert.ok(clothes.hair, 'hair bones stay');
      assert.ok(clothes.off && /hidden/.test(clothes.note), `button off and note: ${clothes.note}`);
      assert.ok(clothes.roomWorn, 'the companion in the room keeps its clothes');
      assert.equal(clothes.restored, clothes.total, 'All on brings the skirt bones back');
      console.log('  ✓ Rig view clothes filter hides bones of clothes taken off');
      // Limits button: on = Try stops at the range; off = free. Chin / eye controls listed and tried.
      const lim = await page.evaluate(() => {
        const { rigView, jointLimits } = window.mrHouse;
        rigView.show('local-clothes-test');
        const on = rigView.limitsOn();
        if (!on) document.querySelector('#rig-limits').click();
        rigView.select('lShin');
        const max = jointLimits.of(rigView.pkg, 'lShin').x[1];
        const tryX = v => { const i = document.querySelector('.rig-axis[data-axis=x] input[data-kind=try]'); i.value = v; i.dispatchEvent(new Event('input')); return rigView.tries.lShin.x; };
        const limited = tryX(Math.min(180, max + 60));
        document.querySelector('#rig-limits').click(); // off
        const free = tryX(Math.min(180, max + 60));
        document.querySelector('#rig-limits').click(); // on again: clamps the Try back
        const reclamped = rigView.tries.lShin.x;
        const rows = [...document.querySelectorAll('#rig-tree .rig-node')].map(b => b.dataset.joint);
        rigView.select('f:mouth');
        const m = document.querySelector('#rig-joint input[data-control="0"]');
        m.value = 80; m.dispatchEvent(new Event('input'));
        const mouth = rigView.companion.fineValues().mouth?.[0];
        rigView.select('f:eyes');
        const e = document.querySelector('#rig-joint input[data-control="0"]');
        e.value = 20; e.dispatchEvent(new Event('input'));
        const eyes = rigView.companion.fineValues().eyes?.[0];
        const hips = rows.includes('lThigh');
        if (!on) document.querySelector('#rig-limits').click();
        rigView.close();
        return { max, limited, free, reclamped, mouthRow: rows.includes('f:mouth'), eyesRow: rows.includes('f:eyes'), mouth, eyes, hips };
      });
      assert.ok(Math.abs(lim.limited - lim.max) < 1, `limits on: Try stops at the knee's range (${lim.limited} vs ${lim.max})`);
      assert.ok(lim.free > lim.max + 20, `limits off: Try goes past (${lim.free})`);
      assert.ok(Math.abs(lim.reclamped - lim.max) < 1, 'limits back on pulls the Try inside');
      assert.ok(lim.mouthRow && lim.eyesRow, 'chin and eye controls listed under the head');
      assert.ok(Math.abs(lim.mouth - 0.8) < 0.01, `chin control opens the mouth (${lim.mouth})`);
      assert.ok(Math.abs(lim.eyes - 20) < 0.5, `eye control turns the eyes (${lim.eyes})`);
      assert.ok(lim.hips, 'leg joints listed');
      console.log('  ✓ Rig view: Limits button limits Try; chin / eye controls');
      // Dots hide while a slider is held (skin visible), and the Dots button turns them off.
      const dots = await page.evaluate(() => {
        const { rigView } = window.mrHouse;
        rigView.show('local-clothes-test');
        rigView.select('lUpperArm');
        const shown = () => { rigView.render(); return rigView.dots.filter(d => d.visible).length; };
        const before = shown();
        const input = document.querySelector('.rig-axis[data-axis=z] input[data-kind=try]');
        input.dispatchEvent(new Event('pointerdown'));
        input.value = 40; input.dispatchEvent(new Event('input'));
        const sliding = shown(), arcsSliding = rigView.arcs.visible;
        input.dispatchEvent(new Event('change'));
        const after = shown(), arcsAfter = rigView.arcs.visible;
        document.querySelector('#rig-dots').click();
        const off = shown(), label = document.querySelector('#rig-dots').textContent;
        rigView.select('lShin'); // the tree still picks joints
        const picked = rigView.selected, offPicked = shown();
        document.querySelector('#rig-dots').click();
        const on = shown();
        rigView.close();
        return { before, sliding, arcsSliding, after, arcsAfter, off, label, picked, offPicked, on };
      });
      assert.ok(dots.before > 10, `dots shown (${dots.before})`);
      assert.ok(dots.sliding === 0 && !dots.arcsSliding, 'holding a slider hides dots and arcs');
      assert.ok(dots.after === dots.before && dots.arcsAfter, 'letting go brings them back');
      assert.ok(dots.off === 0 && dots.label === 'Dots: off', `Dots: off hides them (${dots.off} left)`);
      assert.ok(dots.picked === 'lShin' && dots.offPicked === 0, 'tree picks a joint with dots off');
      assert.equal(dots.on, dots.before, 'Dots: on brings them back');
      console.log('  ✓ Rig view: dots hide while sliding; Dots on/off');
      // Location: move a bone up to ±40 mm; saved for the character, so the companion in the room moves too.
      const loc = await page.evaluate(() => {
        const { rigView, jointLimits, companions } = window.mrHouse;
        rigView.show('local-clothes-test');
        const c = rigView.companion, room = companions.items.find(x => x.packageId === 'local-clothes-test');
        const inRoot = (comp, bone) => { comp.root.updateMatrixWorld(true); return comp.root.worldToLocal(bone.getWorldPosition(new comp.root.position.constructor())); };
        rigView.select('lUpperArm');
        const bone = c.bones.lUpperArm, roomBone = room.bones.lUpperArm;
        room.update(0);
        rigView._pose();
        const before = inRoot(c, bone), roomBefore = inRoot(room, roomBone);
        const slide = (i, v) => { const el = document.querySelector(`.rig-location input[data-offset="${i}"]`); el.value = v; el.dispatchEvent(new Event('input')); el.dispatchEvent(new Event('change')); };
        slide(1, 40);
        slide(0, 50); // past the limit: stays at 40
        const after = inRoot(c, bone);
        room.update(0);
        const roomAfter = inRoot(room, roomBone);
        const saved = jointLimits.offset(rigView.pkg, bone.name);
        const marked = document.querySelector('.rig-node[data-joint="lUpperArm"]').classList.contains('changed');
        const exported = jointLimits.export(rigView.pkg).boneOffsets?.[bone.name];
        document.querySelector('#rig-offset-reset').click();
        const back = inRoot(c, bone);
        rigView.close();
        return { dy: after.y - before.y, dx: after.x - before.x, roomDy: roomAfter.y - roomBefore.y, saved, marked, exported, back: back.distanceTo(before) };
      });
      assert.ok(Math.abs(loc.dy - 0.04) < 0.004, `bone 40 mm up (${(loc.dy * 1000).toFixed(1)} mm)`);
      assert.ok(Math.abs(loc.dx - 0.04) < 0.004, `bone 40 mm to its left, capped (${(loc.dx * 1000).toFixed(1)} mm)`);
      assert.ok(Math.abs(loc.roomDy - 0.04) < 0.004, `the companion in the room moves too (${(loc.roomDy * 1000).toFixed(1)} mm)`);
      assert.deepEqual(loc.saved, [40, 40, 0], 'saved per character');
      assert.ok(loc.marked && loc.exported, 'marked in the tree and in the export');
      assert.ok(loc.back < 0.001, `Back to where the model has it (${loc.back})`);
      console.log('  ✓ Rig view: bone location moves up to 40 mm, saved for the character');
      // Animate moves: locked by default; unlock back / front in the Rig view, a line shows its range.
      const mv = await page.evaluate(() => {
        const { rigView, jointLimits } = window.mrHouse;
        rigView.show('local-clothes-test');
        rigView.select('x:J_Sec_Hair2_01');
        const lockedAtStart = Object.keys(jointLimits.moveOf(rigView.pkg, 'J_Sec_Hair2_01')).length;
        document.querySelector('#rig-move-z').click();
        const unlocked = jointLimits.moveOf(rigView.pkg, 'J_Sec_Hair2_01');
        const lines = rigView.arcs.children.filter(c => c.userData.moveAxis).map(c => c.userData.moveAxis);
        const slider = document.querySelector('input[data-move="z1"]');
        slider.value = 50; slider.dispatchEvent(new Event('input')); slider.dispatchEvent(new Event('change'));
        const widened = jointLimits.moveOf(rigView.pkg, 'J_Sec_Hair2_01').z;
        const exported = jointLimits.export(rigView.pkg).boneMoves?.J_Sec_Hair2_01;
        const label = document.querySelector('#rig-move-z').textContent;
        // Dots keep their size on screen: zoom in and they get smaller in the world.
        rigView.render();
        const dot = rigView.dots.find(d => d.visible);
        const far = dot.scale.x;
        rigView.camera.position.lerp(rigView.controls.target, 0.6);
        rigView.render();
        const near = dot.scale.x;
        rigView.close();
        return { lockedAtStart, unlocked, lines, widened, exported, label, far, near };
      });
      assert.equal(mv.lockedAtStart, 0, 'bone moves locked by default');
      assert.deepEqual(mv.unlocked, { z: [-40, 40] }, 'unlocking back / front gives ±40 mm');
      assert.deepEqual(mv.lines, ['z'], 'one line drawn along the unlocked axis');
      assert.deepEqual(mv.widened, [-40, 50], 'front range widened');
      assert.ok(mv.exported?.z && mv.label.includes('🔓'), 'in the export; shown unlocked');
      assert.ok(mv.near < mv.far * 0.6, `Rig view dots shrink in the world as you zoom in (${mv.far.toFixed(4)} → ${mv.near.toFixed(4)})`);
      console.log('  ✓ Rig view: unlock a bone move per axis with a range; dots keep their screen size');
    }
    {
      const hairQ = () => page.evaluate(() => window.mrHouse.companions.selected.model.getObjectByName('J_Sec_Hair2_01').quaternion.toArray());
      const q0 = await hairQ();
      const dot = await jointPos('x:J_Sec_Hair2_01'); // on the tip (Hair3), swings Hair2
      const g = await gripAt(dot);
      await step('all: grip the ponytail tip, swing it sideways', async () => {
        assert.ok(await page.evaluate(() => { const i = window.mrHouse.interaction; return i._dots.some(d => d.visible && (d.material === i._extraMaterial || d.material === i._hotMaterial) && d.scale.x < 1); }), 'small purple / yellow dot shown');
        await button('right', 'squeeze', 1); await wait(250);
        await moveTo(g.map((v, i) => v + [0.07, 0.03, 0][i]));
        await wait(300);
        await button('right', 'squeeze', 0); await wait(300);
      }, async s => {
        assert.match(s.status, /"J_Sec_Hair2_01" bone/);
        const q1 = await hairQ();
        assert.ok(Math.abs(q0.reduce((t, x, i) => t + x * q1[i], 0)) < 0.99, 'hair bone swung');
        const tip = await jointPos('x:J_Sec_Hair2_01');
        assert.ok(tip[0] - dot[0] > 0.03, `tip followed (${(tip[0] - dot[0]).toFixed(3)} m)`);
      });
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('mr-house:layout')));
      assert.ok(saved.companions[saved.selected].extra?.J_Sec_Hair2_01, 'extra bone saved with the room');
      assert.ok(await page.evaluate(() => window.mrHouse.companions.selected.capturePose().extra?.J_Sec_Hair2_01), 'a saved pose keeps it');
      await page.evaluate(() => window.mrHouse.interaction.setPose('stand'));
      await wait(200);
      const q2 = await hairQ();
      assert.ok(Math.abs(q0.reduce((t, x, i) => t + x * q2[i], 0)) > 0.9999, 'a pose change puts it back');
      console.log('  ✓ all joints: ponytail dots, swing, saved, reset');
      // A minor bone's limits hold its swing .
      await page.evaluate(() => { const { jointLimits, companions } = window.mrHouse; for (const a of ['x', 'z', 'y']) jointLimits.set(companions.selected.packageId, 'x:J_Sec_Hair2_01', a, [-5, 5]); });
      const dot2 = await jointPos('x:J_Sec_Hair2_01');
      const g2 = await gripAt(dot2);
      await step('all: ponytail held by its limits', async () => {
        await button('right', 'squeeze', 1); await wait(250);
        await moveTo(g2.map((v, i) => v + [0.03, 0, 0][i])); // ~17° asked: past the limit
        await wait(300);
      }, async () => {
        const st = await page.evaluate(() => { const c = window.mrHouse.companions.selected; const a = c.minorAngles('x:J_Sec_Hair2_01'); return { swing: Math.hypot(a.x, a.z), state: c.limitState('x:J_Sec_Hair2_01') }; });
        assert.ok(st.swing < 5.1, `swing kept to 5° (${st.swing.toFixed(1)}°)`);
        assert.equal(st.state, 'limit');
      });
      await button('right', 'squeeze', 0); await wait(300);
      await page.evaluate(() => { const { jointLimits, companions, interaction } = window.mrHouse; jointLimits.reset(companions.selected.packageId); interaction.setPose('stand'); });
      await wait(200);

      // Limits are hard (Daren: inverted joints now and then): whatever moves her, every body joint as shown on the
      // model's own bones stays in range, in every frame. Built-in poses, blends, wild drags, anchors, old past-limit data.
      const hard = await page.evaluate(() => {
        const { companions, interaction, jointLimits } = window.mrHouse;
        const c = companions.selected, limits = c.limits, joints = Object.keys(limits);
        const vec = (x, y, z) => c.root.position.clone().set(x, y, z);
        const viewer = c.root.localToWorld(vec(2, 1.7, 0.5)); // off to the side: the head has to turn
        let seed = 7, frames = 0;
        const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
        const worst = { over: 0 }, loose = { over: 0 };
        const run = (s, what, each, into = worst) => {
          for (let i = 0; i < s * 72; i++) {
            each?.(i); c.update(1 / 72, viewer); frames++;
            for (const j of joints) { const a = c.shownAngles(j); for (const k of ['x', 'z', 'y']) { const over = Math.max(limits[j][k][0] - a[k], a[k] - limits[j][k][1]); if (over > into.over) Object.assign(into, { over, j, k, what }); } }
          }
        };
        const P = j => c.grabJointWorld(j, vec(0, 0, 0));
        const apart = {};
        for (const k of ['arms-crossed', 'think']) { // elbows these poses bent sideways: same look, bent as a hinge
          c.setPose(k, true); run(0.5, k);
          const hands = ['lHand', 'rHand'].map(P);
          interaction.setLimits(false); c.setPose(k, true); run(0.5, k, null, loose);
          apart[k] = Math.max(...['lHand', 'rHand'].map((j, i) => P(j).distanceTo(hands[i])));
          interaction.setLimits(true);
        }
        for (const k of c.poseOrder) { c.setPose(k); run(0.5, `into ${k}`); }
        const ends = ['lHand', 'rHand', 'lFoot', 'rFoot', 'lForearm', 'rForearm', 'lShin', 'rShin', 'head', 'chest', 'hips'];
        for (let n = 0; n < 24; n++) {
          if (n % 8 === 0) { c.setAnchors(null); c.setPose(['stand', 'sit', 'think'][n / 8], true); run(1, 'pose'); }
          if (n % 8 === 4) c.setAnchors(['hips', 'lFoot', 'rHand']);
          const j = ends[Math.floor(rnd() * ends.length)], from = P(j), by = vec(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1);
          const q = c.root.quaternion.clone(), turned = q.clone().setFromAxisAngle(vec(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize(), 3);
          c.startLimbDrag(j, q);
          run(0.6, `drag ${j}`, i => c.dragLimb(from.clone().addScaledVector(by, i / 43), q.clone().slerp(turned, i / 43), j));
          c.endLimbDrag();
        }
        c.setAnchors(null);
        const wild = () => Object.fromEntries(joints.map(j => [j, [rnd() * 300 - 150, rnd() * 300 - 150, rnd() * 300 - 150]]));
        c.previewPose({ frames: [0, 1, 2].map(() => ({ joints: wild(), blend: 0.4, hold: 0.1 })) }); run(2, 'keyframes past limits');
        c.previewPose(null); c.setPose('stand', true);
        c.setHeld({ lShin: [-0.6, 0, 0, 0.8], rForearm: [0.6, 0, 0, 0.8] }); run(0.5, 'old room layout');
        // Fingers: a range set for her holds for hand shapes too; the default guesses don't hold them back.
        const finger = 'x:J_Bip_L_Index2';
        c.setPose('stand', true); c.setHandShape('l', 'fist'); run(0.1, 'fist');
        const f = { free: Math.abs(c.minorAngles(finger).z) };
        for (const a of ['x', 'z', 'y']) jointLimits.set(c.packageId, finger, a, [-20, 20]);
        run(0.1, 'fist'); f.held = Math.abs(c.minorAngles(finger).z);
        jointLimits.reset(c.packageId); interaction.setPose('stand');
        return { frames, worst, loose, apart, f };
      });
      assert.ok(hard.worst.over < 0.1, `no joint outside its range in ${hard.frames} frames (${JSON.stringify(hard.worst)})`);
      assert.ok(hard.loose.over > 40, 'the check sees joints out of range with Limits off');
      assert.ok(Object.values(hard.apart).every(v => v < 0.03), `arms-crossed and think look the same (${JSON.stringify(hard.apart)})`);
      assert.ok(hard.f.free > 60 && hard.f.held < 20.1, `finger range holds in a fist (${JSON.stringify(hard.f)})`);
      console.log(`  ✓ limits are hard: ${hard.frames} frames of poses, drags, anchors, keyframes: no joint outside its range`);
      await wait(300);

      // Animate → Move bones: only the unlocked bone shows, with its line; grip slides it along back / front only.
      const menuToggle = await page.evaluate(() => {
        const { interaction } = window.mrHouse, menu = interaction.menu;
        menu.tab = 'animate';
        menu.redraw();
        const listed = menu.buttons.some(b => b.id === 'movebones');
        menu._handle('movebones');
        const on = interaction.moveBones;
        menu._handle('tab:poses');
        const offOnTab = !interaction.moveBones;
        return { listed, on, offOnTab };
      });
      assert.ok(menuToggle.listed && menuToggle.on && menuToggle.offOnTab, `Animate → Move bones toggles; leaving the tab turns it off (${JSON.stringify(menuToggle)})`);
      await page.evaluate(() => window.mrHouse.interaction.setMoveBones(true));
      await wait(200);
      const mvInfo = await page.evaluate(() => {
        const { interaction, companions } = window.mrHouse;
        const c = companions.selected;
        const list = c.movableBones().map(m => m.name);
        const shown = interaction._dots.filter(d => d.visible);
        const viewer = interaction.runtime.getViewerPosition();
        const d = shown[0];
        return { list, dots: shown.length, lines: interaction.moveLineCount, point: c.model.getObjectByName('J_Sec_Hair2_01').getWorldPosition(new d.position.constructor()).toArray(), sizeRatio: d.scale.x / (0.7 * d.position.distanceTo(viewer)) };
      });
      assert.deepEqual(mvInfo.list, ['J_Sec_Hair2_01'], 'only the unlocked bone can move');
      assert.equal(mvInfo.dots, 1, 'one dot in Move bones mode');
      assert.equal(mvInfo.lines, 1, 'one line (back / front)');
      assert.ok(Math.abs(mvInfo.sizeRatio - 1) < 0.05, `dot sized by distance to the eyes (${mvInfo.sizeRatio.toFixed(3)})`);
      const gm = await gripAt(mvInfo.point);
      await step('Move bones: grip the ponytail dot, pull it sideways and forward', async () => {
        await button('right', 'squeeze', 1); await wait(250);
        // 30 mm along the bone's own back / front line, plus 4 cm across it (should be ignored).
        const line = await page.evaluate(() => { const f = window.mrHouse.companions.selected.moveFrame('J_Sec_Hair2_01'); const u = f.axes.z.unit.clone().normalize(); return [u.toArray(), u.clone().cross(new u.constructor(0, 1, 0)).normalize().toArray()]; });
        await moveTo(gm.map((v, i) => v + line[0][i] * 0.03 + line[1][i] * 0.04));
        await wait(300);
        await button('right', 'squeeze', 0); await wait(300);
      }, async s => {
        assert.match(s.status, /J_Sec_Hair2_01 stays there/);
        const mm = await page.evaluate(() => window.mrHouse.companions.selected.moveValues().J_Sec_Hair2_01);
        assert.ok(mm && mm[0] === 0 && mm[1] === 0 && mm[2] > 5 && mm[2] <= 50, `moved forward along back / front only, in range (${mm})`);
        const pose = await page.evaluate(() => window.mrHouse.companions.selected.capturePose());
        assert.ok(pose.move?.J_Sec_Hair2_01, 'captured in the pose / keyframe');
      });
      await step('Move bones: X undoes the move', async () => {
        await page.evaluate(() => { const { interaction } = window.mrHouse; interaction.undo(); });
        await wait(200);
      }, async () => {
        assert.ok(!(await page.evaluate(() => window.mrHouse.companions.selected.moveValues().J_Sec_Hair2_01)), 'move undone');
      });
      {
        // Keyframes blend the move.
        const blended = await page.evaluate(() => {
          const c = window.mrHouse.companions.selected;
          c.previewPose({ frames: [{ joints: {}, move: { J_Sec_Hair2_01: [0, 0, 0] }, blend: 1, hold: 0 }, { joints: {}, move: { J_Sec_Hair2_01: [0, 0, 30] }, blend: 1, hold: 0 }] });
          const out = [];
          for (let i = 0; i < 12; i++) { c.update(0.1); out.push(c.moveValues().J_Sec_Hair2_01?.[2] ?? 0); }
          c.previewPose(null);
          return out;
        });
        assert.ok(blended.some(v => v > 3 && v < 27), `keyframes blend the move (${blended.map(v => v.toFixed(0))})`);
      }
      await page.evaluate(() => { const { interaction, jointLimits, companions } = window.mrHouse; interaction.setMoveBones(false); jointLimits.resetMoves(companions.selected.packageId); interaction.setPose('stand'); });
      await wait(200);
      console.log('  ✓ Move bones: unlocked bone only, slides along its line, undo, keyframe blend');

      // Pink dots: every bone the auto-detection skipped (finger segments, the ponytail tip, the root…), not the body bones.
      const pink = await page.evaluate(() => {
        const c = window.mrHouse.companions.selected;
        const body = new Set(Object.values(c.bones).map(b => `x:${b.name}`));
        return { keys: c.skippedGrabJoints, clash: c.skippedGrabJoints.filter(k => body.has(k) || c.extraGrabJoints.includes(k)) };
      });
      assert.ok(pink.keys.includes('x:J_Sec_Hair3_01'), 'the ponytail tip (no child) gets a pink dot');
      assert.ok(pink.keys.length > 10, `finger segments etc. too (${pink.keys.length})`);
      assert.deepEqual(pink.clash, [], 'no pink dot on a body or purple bone');

      // Several dots close together: stick down / up steps which one a grip takes.
      const tipDot = await jointPos('x:J_Sec_Hair2_01');
      await gripAt(tipDot);
      const cluster = await page.evaluate(() => { const i = window.mrHouse.interaction; const h = i.input.hands.find(x => x.handedness === 'right'); return i.findGrabJoint(h).cluster.map(c => c.joint); });
      assert.ok(cluster.length >= 2 && cluster[0] === 'x:J_Sec_Hair2_01', `cluster at the ponytail tip: ${cluster}`);
      await step('stick down picks the next dot in a cluster', async () => {
        await page.evaluate(() => xrDevice.controllers.right.updateAxes('thumbstick', 0, 0.9)); await wait(200);
        await page.evaluate(() => xrDevice.controllers.right.updateAxes('thumbstick', 0, 0)); await wait(200);
      }, async s => {
        assert.match(s.status, new RegExp(`^2/${cluster.length}: `));
        const picked = await page.evaluate(() => { const i = window.mrHouse.interaction; const h = i.input.hands.find(x => x.handedness === 'right'); return i.findGrabJoint(h).joint; });
        assert.equal(picked, cluster[1], 'grip now takes the second dot');
      });
      await step('stick up goes back', async () => {
        await page.evaluate(() => xrDevice.controllers.right.updateAxes('thumbstick', 0, -0.9)); await wait(200);
        await page.evaluate(() => xrDevice.controllers.right.updateAxes('thumbstick', 0, 0)); await wait(200);
      }, s => assert.match(s.status, new RegExp(`^1/${cluster.length}: `)));

      // A pose / animation that moves the model's own bones is kept for this character only; "For" shares it.
      const mine = await page.evaluate(async () => {
        const { interaction, companions, customPoses } = window.mrHouse;
        const c = companions.selected;
        c.setHeld(null, null, null, { J_Sec_Hair2_01: [0, 0, 0.3826834, 0.9238795] });
        const key = interaction.savePose();
        const pose = customPoses.poses[key];
        const others = companions.items.filter(o => o !== c).map(o => !!o.poses[key]);
        await new Promise(r => setTimeout(r, 300));
        const hair = c.model.getObjectByName('J_Sec_Hair2_01').quaternion.z;
        interaction.togglePoseOwner(key);
        const shared = companions.items.every(o => !!o.poses[key]);
        interaction.togglePoseOwner(key);
        // Animation: keyframes keep the extra bones.
        interaction.animation('add');
        c.setHeld(null, null, null, { J_Sec_Hair1_01: [0, 0, 0.2588190, 0.9659258] });
        interaction.animation('add');
        interaction.animation('save');
        const anim = customPoses.poses[c.poseKey];
        interaction.deletePose(c.poseKey);
        interaction.deletePose(key); // keep the later "My poses" checks as they were
        return { only: pose.only, pkg: c.packageId, extra: !!pose.extra, others, hair, shared, animOnly: anim.only, animExtra: anim.frames.map(f => !!f.extra?.J_Sec_Hair1_01) };
      });
      assert.ok(mine.extra && mine.only === mine.pkg, 'saved pose with hair moved is for this character only');
      assert.ok(mine.others.length && mine.others.every(x => !x), 'other companions do not get it');
      assert.ok(Math.abs(mine.hair - 0.383) < 0.01, 'the saved pose shows the moved hair');
      assert.ok(mine.shared, '"For" shares it with everyone');
      assert.equal(mine.animOnly, mine.pkg, 'animation with hair keyframes is for this character');
      assert.deepEqual(mine.animExtra, [false, true], 'animation keyframes keep the extra bones');
      await page.evaluate(() => window.mrHouse.interaction.setPose('stand'));
      console.log('  ✓ pink dots, stick steps through a cluster, character-only poses + animations');
    }
    await aimAtButton('hud', 'joints'); await tap('right', 'trigger'); // all → off
    await aimAtButton('hud', 'joints'); await tap('right', 'trigger'); // → on
    assert.equal(await page.evaluate(() => window.mrHouse.interaction.jointsMode), 'on');
    console.log('  ✓ fine bones: hand shapes, fingertip curl, chin → mouth, eye dot, saved');
  }

  // Blinking (the fixture face has a VRoid Fcl_EYE_Close morph) and breathing.
  const life = await page.evaluate(() => {
    const c = window.mrHouse.companions.selected;
    c._applyBlink(1);
    const face = c.model.getObjectByName('N00_000_00_Face_00_SKIN');
    const shut = face?.morphTargetInfluences?.[0];
    c._applyBlink(0);
    return { canBlink: c.canBlink, shut, chest: c._chest?.name };
  });
  assert.ok(life.canBlink, 'blink morph found');
  assert.equal(life.shut, 1, 'blink closes the eyes');
  assert.equal(life.chest, 'Chest', 'breathing moves the chest bone');
  console.log('  ✓ blinking and breathing set up on a rigged model');
  // The saved animation also plays on the rigged model.
  await page.evaluate(k => window.mrHouse.interaction.setPose(k), animKey);
  await wait(400);
  assert.equal((await state()).pose, animKey);

  // My models not loaded yet: listed by name (greyed card + Room tab), load when picked, time remembered.
  await page.evaluate(async bytes => {
    const { library } = window.mrHouse;
    library.addPending({ id: 'lazy-test', name: 'Lazy test', model: new Blob([new Uint8Array(bytes)]) });
    window.mrHouse.renderRoster();
  }, glb);
  assert.equal(await page.locator('.card.unloaded[data-id="local-lazy-test"]').count(), 1, 'unloaded card shown');
  await page.evaluate(() => window.mrHouse.menu.open('room', window.mrHouse.runtime.getViewerPosition().clone(), window.mrHouse.runtime.getViewerForward()));
  await wait(200);
  await step('menu: Room tab → + Lazy test (load) loads it, then adds it', async () => {
    await aimAtButton('menu', 'addpkg:local-lazy-test'); await tap('right', 'trigger');
    await page.waitForFunction(() => window.mrHouse.companions.items.some(c => c.packageId === 'local-lazy-test'), null, { timeout: 15000 });
  }, async () => {
    const r = await page.evaluate(() => ({ ms: window.mrHouse.library.get('local-lazy-test')?.loadMs, pending: window.mrHouse.library.pending.has('local-lazy-test'), saved: JSON.parse(localStorage.getItem('mr-house:loadTimes'))?.['local-lazy-test'] }));
    assert.ok(r.ms > 0 && !r.pending && r.saved === r.ms, `loaded and timed (${JSON.stringify(r)})`);
  });
  assert.equal(await page.locator('.card[data-id="local-lazy-test"] .load-time').count(), 1, 'card shows the load time');
  await page.evaluate(() => { const { menu, companions } = window.mrHouse; menu.close(); for (const c of companions.items.filter(c => c.packageId === 'local-lazy-test')) companions.remove(c); });
  console.log('  ✓ lazy My models: listed, loaded on demand, load time kept');

  await step('wrist "Exit MR" leaves mixed reality', async () => { await aimAtButton('hud', 'exit'); await tap('right', 'trigger'); await wait(500); }, () => {});
  assert.equal(await page.evaluate(() => window.mrHouse.runtime.presenting), false, 'session ended');

  // A sound on the animation, added on the 2D page: plays when it starts and again each loop.
  {
    const wav = (() => {
      const rate = 8000, n = 800, buf = Buffer.alloc(44 + n * 2);
      buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16);
      buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28);
      buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
      for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin(i / 4) * 8000), 44 + i * 2);
      return buf;
    })();
    await page.evaluate(() => { document.querySelector('#my-poses-section').open = true; });
    assert.equal(await page.locator('#my-poses .my-pose').count(), 1, 'My poses lists the animation');
    const chooser = page.waitForEvent('filechooser');
    await page.click(`#my-poses .my-pose[data-key="${animKey}"] .pose-sound`);
    await (await chooser).setFiles({ name: 'beep.wav', mimeType: 'audio/wav', buffer: wav });
    await page.waitForFunction(k => window.mrHouse.customPoses.poses[k].sound === 'beep.wav', animKey);
    assert.ok(await page.locator('#my-poses .sound-name').count(), 'sound shown');
    // .mp3 works too (the picker lists every file); a file that isn't sound is refused and the old one kept.
    {
      assert.equal(await page.getAttribute('#sound-file', 'accept'), null, 'sound picker lists every file (no audio/* filter)');
      const mp3 = Buffer.from('SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjYwLjE2LjEwMAAAAAAAAAAAAAAA//NwwAAAAAAAAAAAAEluZm8AAAAPAAAADgAABm0ALCwsLCwsLDw8PDw8PDxNTU1NTU1NXV1dXV1dXW1tbW1tbW19fX19fX19jo6Ojo6Ojp6enp6enp6erq6urq6urr6+vr6+vr7Pz8/Pz8/P39/f39/f3+/v7+/v7+//////////AAAAAExhdmM2MC4zMQAAAAAAAAAAAAAAACQDaQAAAAAAAAZt6CqpzgAAAAAAAAAAAAAAAAD/80DEABOIqmwVWTAAJWsF3rvWHVOqdd7E2duWzhYRFRAIg4uiGQqKarJ4XHZIbiRkAIoMQch3IcCwcBgMBgMmTuIgghAIS4Ph/hiUd38p5/o9/oyAP8CO7//0KkBwAIIIMMIAAAA4S//zQsQMF4nSnZeaoAO7//2VPr9X1ppomQBwUBLTSDKjANEDE6i5QCmY7mAGhGcUkILCFvyGjmjKk1/kWIsYl0mf/JoixFjEukyZf/5eLyJdLqSSS///y6XUi8XopIKi1f///sFPfNSIkP/zQMQJFlh6HAHfYAAAwMAPhEAPGAJgNZgWwCCBQT0weYqQNxKJ2TFow0Qw8UD+MCRAQjAVAJcwHIA9MAgAAzAAQBgHAD09CCJqe/9v/7qL6uz/2K//9bP/t+3P/QqMAAASOMurP/f6//NCxAoSmHo2XM+4gP5alr6syVRKoRImK9GAYFuYW6/hwJq4mPGyeTPhmQVmJwYAgyXSVy61Fcq5blLV3Tmz31I6Ov9/9u7//u//+/01oAAA9RpfRl//+q8Qp4cUHLIGNFmgPHFhmEwE//NAxBsTSHYyPNe4gPGQCeif3qAx+YImeFIDRuQBBF1R5ssESu3ef274tT3TDHK1d3dr/6Oj72t9FBOr//o0qtiAAFtdZbdRkq3mwQlwNSqBAzLPWtiwCBCCtZ+ZdZDi2cALKFtt217/80LEKA7QYnJeCzZGl+3/q/d/Z//9n23JoYY3VEmW+ur//9ZxBw4YaeCgAxMNMoIDSz84Z0MEXA9TDhBSg22gWxPRRwMaU/BI9BQNxCCwoAqZTRYAnJPe/7Jr/q/19n/t3//63f//fs//80DESBIoeiAA3/qAVYYAAABvvrdZhZOfO2ZTBjd1kDoAigLDIvmCOlHQeEmIsJ5ZEZMAhgcmq05+Z68K+2vPSivJN93p3f1ehFf7f+z//6NOxf///UTdCA20BwGYgEGTjZpBocKwmP/zQsRaESBuSv4PdiwigGIYcaHRm3/iMB54VJhCqBhEQZgSHQABsKgQiCvqA5+TX3f7ptn//1WW7/7Ffr/99n//+hX//9cl72MmSOIQsKDxgpyYozGU5JggD7GAPy+bSmrxiUDvGdMGCf/zQMRxEpB6IADf+oCH6CcYOgEp8nG4CGJJAtvE4lSv16Pd/1J6bpd3//u9fV9jtPq9nv2U9Cr///3EHTgxzwwAMRAzJBI0UpOATDBEQI8w4oHQNxMC3zy02DKpXTEEijBgQTAcHAIB//NCxIETyHocAN+yhGgKXjBFFIr3f9dP//ejbq0fo///6P2/6Nf///wnVh0ewMAQYBQCg4A2YFIHZg7hFkAeBjNE+GpR4sY4mTJmdEIGWKKaYi4kZhlgbgAAIwEAJgcBwzt+wceCO/2X//NAxI0SeH4gAN/6gH//6v/9n+//v//+3dRqTUbAAAtkslE0lAgDAAzuBhIOWrbWomiJEmg7BVmCBXJZQqDlVBdZWYG/DrIoYtDGY5BEABEAF7ADQQI3KSzInDQBiICjgt5BsyXkziT/80LEnhRAeiABXjAA5oVE0AvkH9DkRCAMv/NF63cQHDBAX3DpgxiJyDFSNa693345I+hyiHjkFwiZECI///+bGpdMjpiYGaZobpHf/8DCwqcNGSoqUn3/AjNqJUsCp0Gh50FSwNCUGvL/80DEqSU6IqpfmZgCM70flXCKdqPFcRfIlnlZ4Rf/rd6jxX//I0xBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQsRvCzgd1B/DEABVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVQ==', 'base64');
      let pick = page.waitForEvent('filechooser');
      await page.click(`#my-poses .my-pose[data-key="${animKey}"] .pose-sound`);
      await (await pick).setFiles({ name: 'beep.mp3', mimeType: 'audio/mpeg', buffer: mp3 });
      await page.waitForFunction(k => window.mrHouse.customPoses.poses[k].sound === 'beep.mp3', animKey);
      assert.ok(await page.evaluate(async k => (await window.mrHouse.sounds._buffer(k)).duration > 0.2, animKey), '.mp3 decoded');
      pick = page.waitForEvent('filechooser');
      await page.click(`#my-poses .my-pose[data-key="${animKey}"] .pose-sound`);
      await (await pick).setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a sound') });
      await page.waitForFunction(() => /isn't a sound/.test(document.querySelector('#status')?.textContent ?? window.mrHouse.hud?.message ?? ''), null, { timeout: 5000 }).catch(() => {});
      assert.match(await page.evaluate(() => document.querySelector('#status')?.textContent ?? ''), /notes\.txt" isn't a sound/, 'a non-sound file is refused with a message');
      assert.equal(await page.evaluate(k => window.mrHouse.customPoses.poses[k].sound, animKey), 'beep.mp3', 'the pose keeps its sound');
      console.log('  ✓ pose sounds: .mp3 accepted (every file listed), a non-sound file refused');
    }
    // Short loop so the test is quick: 0.5 + 0.5 s.
    await page.evaluate(k => {
      const { customPoses, interaction } = window.mrHouse;
      const pose = customPoses.poses[k];
      customPoses.update(k, { ...pose, frames: pose.frames.map(f => ({ ...f, blend: 0.3, hold: 0.2 })) });
      window.mrHouse.sounds.plays = 0;
      interaction.setPose(k);
    }, animKey);
    await wait(1300);
    assert.equal(await page.evaluate(() => window.mrHouse.sounds.plays), 0, 'pose sounds stay quiet outside MR');
    console.log('  ✓ pose sounds muted on the 2D page (not in MR)');
    await page.click('#enter-ar');
    await page.waitForFunction(() => window.mrHouse.runtime.presenting);
    await page.evaluate(k => { const { interaction, sounds } = window.mrHouse; interaction.setPose('stand'); sounds.plays = 0; interaction.setPose(k); }, animKey);
    await wait(2300);
    const plays = await page.evaluate(() => window.mrHouse.sounds.plays);
    assert.ok(plays >= 2 && plays <= 4, `sound played at the start and each loop (${plays}×)`);
    console.log(`  ✓ pose sound plays once per loop (${plays}× in 2.3 s of a 1 s loop)`);
    await page.evaluate(() => window.mrHouse.runtime.exitAR());
    await page.waitForFunction(() => !window.mrHouse.runtime.presenting);
    await page.click(`#my-poses .my-pose[data-key="${animKey}"] .pose-sound-off`);
    await page.waitForFunction(k => !window.mrHouse.customPoses.poses[k].sound, animKey);
    // Rename on the 2D page.
    await page.fill(`#my-poses .my-pose[data-key="${animKey}"] .pose-name`, 'Wave loop');
    await page.press(`#my-poses .my-pose[data-key="${animKey}"] .pose-name`, 'Enter');
    await page.waitForFunction(k => window.mrHouse.customPoses.poses[k].label === 'Wave loop', animKey);
    console.log('  ✓ My poses: sound added / removed, renamed');
  }

  // Sound library: add / refuse / test / rename / delete on the 2D page; keyframe sounds picked in the Animate tab play when reached.
  {
    const tone = (n = 800) => {
      const buf = Buffer.alloc(44 + n * 2);
      buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16);
      buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(8000, 24); buf.writeUInt32LE(16000, 28);
      buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
      for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin(i / 3) * 8000), 44 + i * 2);
      return buf;
    };
    const names = () => page.evaluate(() => window.mrHouse.sounds.library().map(sound => sound.name));
    await page.evaluate(() => { document.querySelector('#sound-library-section').open = true; });
    assert.ok((await names()).includes('beep.wav'), 'sounds added to poses are in the library');
    const chooser = page.waitForEvent('filechooser');
    await page.click('#add-sounds');
    await (await chooser).setFiles([
      { name: 'ding.wav', mimeType: 'audio/wav', buffer: tone() },
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a sound') }
    ]);
    await page.waitForFunction(() => window.mrHouse.sounds.lib.has('ding.wav'), null, { timeout: 5000 });
    const listed = await names();
    assert.ok(listed.includes('ding.wav') && !listed.includes('notes.txt'), `ding.wav added, notes.txt refused (${listed})`);
    await page.waitForSelector('#sound-library .sound-row[data-name="ding.wav"]', { timeout: 5000 });
    assert.equal(await page.locator('#sound-library .sound-row[data-name="ding.wav"]').count(), 1, 'listed on the page');
    await page.click('#sound-library .sound-row[data-name="ding.wav"] .sound-test');
    await page.waitForFunction(() => window.mrHouse.sounds.tests >= 1, null, { timeout: 5000 });
    console.log('  ✓ sound library: files added (non-sound refused), ▶ test plays');

    // Animate tab: ♪ Sound… on the picked keyframe, ▶ tests, a name picks.
    const key = animKey;
    const frames = await page.evaluate(({ key }) => {
      const { interaction, menu, runtime, sounds } = window.mrHouse;
      interaction.animation('edit', key);
      menu.open('animate', runtime.getViewerPosition().clone(), runtime.getViewerForward());
      menu._handle('framesound:open');
      const ids = menu.buttons.map(b => b.id);
      const before = sounds.tests;
      menu._handle('soundtest:beep.wav');
      return { ids, tested: sounds.tests - before, picker: menu.frameSound };
    }, { key });
    assert.ok(frames.picker && frames.ids.includes('sound:ding.wav') && frames.ids.includes('soundtest:ding.wav') && frames.ids.includes('sound:-'), `picker lists library sounds with ▶ (${frames.ids.filter(i => i.startsWith('sound')).join(' ')})`);
    await page.waitForFunction(() => window.mrHouse.sounds.tests >= 2, null, { timeout: 5000 });
    const picked = await page.evaluate(({ key }) => {
      const { interaction, menu, customPoses } = window.mrHouse;
      menu._handle('sound:beep.wav');
      const onFrame = interaction.anim.frames[0].sound;
      interaction.animation('save');
      menu.close();
      return { onFrame, saved: customPoses.poses[key].frames.map(f => f.sound ?? null) };
    }, { key });
    assert.equal(picked.onFrame, 'beep.wav', 'the keyframe takes the sound');
    assert.deepEqual(picked.saved.slice(0, 2), ['beep.wav', null], `saved with the animation (${picked.saved})`);
    assert.match(await page.textContent(`#my-poses .my-pose[data-key="${key}"]`), /1 keyframe with a sound/, 'My poses mentions it');
    console.log('  ✓ Animate → ♪ Sound… on a keyframe: library list with ▶, saved with the animation');

    // It plays when the animation reaches that keyframe (and not the other one).
    const plays = await page.evaluate(async ({ key }) => {
      const { interaction, sounds } = window.mrHouse;
      const active = sounds.active;
      sounds.active = () => true;
      interaction.setPose('stand');
      await new Promise(r => setTimeout(r, 200));
      sounds.plays = 0;
      interaction.setPose(key);
      await new Promise(r => setTimeout(r, 2600));
      const n = sounds.plays;
      sounds.active = active;
      interaction.setPose('stand');
      return n;
    }, { key });
    assert.ok(plays >= 1 && plays <= 4, `keyframe sound plays on arrival, once per loop (${plays}×)`);
    console.log(`  ✓ keyframe sound plays each time the animation reaches it (${plays}× in 2.6 s)`);

    // From the library on the My poses row.
    await page.selectOption(`#my-poses .my-pose[data-key="${key}"] .pose-sound-pick`, 'ding.wav');
    await page.waitForFunction(k => window.mrHouse.customPoses.poses[k].sound === 'ding.wav', key);

    // Rename: poses and keyframes follow.
    await page.fill('#sound-library .sound-row[data-name="beep.wav"] .sound-name-input', 'Beep');
    await page.press('#sound-library .sound-row[data-name="beep.wav"] .sound-name-input', 'Enter');
    await page.waitForFunction(k => window.mrHouse.customPoses.poses[k].frames[0].sound === 'Beep', key, { timeout: 5000 });
    assert.ok((await names()).includes('Beep') && !(await names()).includes('beep.wav'), 'renamed in the library');
    assert.match(await page.textContent('#sound-library .sound-row[data-name="Beep"]'), /1 keyframe/, 'shows where it is used');
    console.log('  ✓ sound library: pick on a pose, rename (poses and keyframes follow)');

    // Delete: nothing plays it any more.
    page.once('dialog', dialog => dialog.accept());
    await page.click('#sound-library .sound-row[data-name="Beep"] .sound-delete');
    await page.waitForFunction(k => window.mrHouse.customPoses.poses[k].frames[0].sound === undefined, key, { timeout: 5000 });
    assert.ok(!(await names()).includes('Beep'), 'deleted');
    await page.click(`#my-poses .my-pose[data-key="${key}"] .pose-sound-off`);
    await page.waitForFunction(k => !window.mrHouse.customPoses.poses[k].sound, key);
    page.once('dialog', dialog => dialog.accept());
    await page.click('#sound-library .sound-row[data-name="ding.wav"] .sound-delete');
    await page.waitForFunction(() => !window.mrHouse.sounds.lib.has('ding.wav'));
    console.log('  ✓ sound library: delete clears it from poses and keyframes');
  }

  // Items: on hands and any other bone; nudge by grip; let go by a bone to move it; saved per pose and in keyframes.
  {
    if (!await page.evaluate(() => window.mrHouse.runtime.presenting)) await page.click('#enter-ar');
    await page.waitForFunction(() => window.mrHouse.runtime.presenting);
    await wait(500);
    await page.evaluate(() => {
      const { companions, interaction } = window.mrHouse;
      companions.select(companions.items.find(c => c.packageId === 'local-clothes-test'));
      interaction.setAllMode?.(false); interaction.setFineMode?.(false);
      interaction.setPose('stand');
    });
    const items = () => page.evaluate(() => structuredClone(window.mrHouse.companions.selected.currentItems()));
    const itemWorld = spot => page.evaluate(sp => {
      const g = window.mrHouse.companions.selected.itemRig.objectAt(sp);
      return g ? g.getWorldPosition(g.position.clone()).toArray() : null;
    }, spot);
    const loaded = spot => page.waitForFunction(sp => window.mrHouse.companions.selected.itemRig.objectAt(sp), spot, { timeout: 10000 });
    const boneWorld = name => page.evaluate(n => window.mrHouse.companions.selected.model.getObjectByName(n).getWorldPosition(new (window.mrHouse.runtime.scene.position.constructor)()).toArray(), name);

    await step('Items tab: mug in the right hand', async () => {
      await page.evaluate(() => { const { menu } = window.mrHouse; menu.open('items', window.mrHouse.runtime.getViewerPosition().clone(), window.mrHouse.runtime.getViewerForward()); menu._handle('spot:rHand'); menu._handle('item:mug'); });
      await loaded('rHand');
    }, async s => {
      assert.match(s.status, /Mug on the right hand/);
      assert.deepEqual(await items(), { rHand: { id: 'mug' } });
      const hand = await page.evaluate(() => window.mrHouse.companions.selected.bones.rHand.getWorldPosition(window.mrHouse.runtime.scene.position.clone()).toArray());
      const at = await itemWorld('rHand');
      assert.ok(dist(at, hand) < 0.15, `mug in the hand (${dist(at, hand).toFixed(3)} m from the wrist)`);
      const fine = await page.evaluate(() => window.mrHouse.companions.selected.fineValues());
      assert.ok(!Object.keys(fine).some(k => /^[lr](Thumb|Index|Middle|Ring|Little)$/.test(k)), 'holding it leaves the fingers open');
    });
    await step('Items tab: coffee cup on the head (any body spot)', async () => {
      await page.evaluate(() => { const { menu } = window.mrHouse; menu._handle('spot:head'); menu._handle('item:cup'); });
      await loaded('head');
    }, async () => {
      const head = await jointPos('head');
      assert.ok(dist(await itemWorld('head'), head) < 0.2, 'cup sits on the head');
    });

    // Nudge: grip the mug and move it a little; it stays in the hand, shifted.
    const mugCentre = () => page.evaluate(() => {
      const g = window.mrHouse.companions.selected.itemRig.objectAt('rHand');
      const box = new (window.mrHouse.runtime.scene.position.constructor)();
      g.updateWorldMatrix(true, true);
      return g.children[0].getWorldPosition(box).toArray();
    });
    {
      const before = await itemWorld('rHand');
      const g = await gripAt(await mugCentre());
      await step('grip the mug and nudge it 4 cm', async () => {
        await button('right', 'squeeze', 1); await wait(250);
        assert.match((await state()).status, /Moving .*Mug/);
        await moveTo(g.map((v, i) => v + [0, 0.04, 0][i]));
        await button('right', 'squeeze', 0); await wait(300);
      }, async s => {
        assert.match(s.status, /Mug stays there/);
        const now = await items();
        assert.ok(now.rHand?.at, 'nudge kept as "at"');
        const after = await itemWorld('rHand');
        assert.ok(Math.abs(after[1] - before[1] - 0.04) < 0.015, `moved up with the controller (${(after[1] - before[1]).toFixed(3)} m)`);
      });
    }
    // Let go next to a hair bone: it moves there (any bone).
    {
      const origin = await itemWorld('rHand');
      const hair = await boneWorld('J_Sec_Hair1_01');
      const g = await gripAt(await mugCentre());
      await step('carry the mug to the ponytail and let go: it hangs on that bone', async () => {
        await button('right', 'squeeze', 1); await wait(250);
        await moveTo(g.map((v, i) => v + hair[i] - origin[i]));
        await button('right', 'squeeze', 0); await wait(300);
      }, async s => {
        assert.match(s.status, /Mug now on "J_Sec_Hair1_01" bone/);
        const now = await items();
        assert.ok(!now.rHand && now['x:J_Sec_Hair1_01']?.id === 'mug', `moved: ${JSON.stringify(now)}`);
        assert.ok(dist(await itemWorld('x:J_Sec_Hair1_01'), hair) < 0.05, 'it stayed where it was let go');
      });
      const fine = await page.evaluate(() => window.mrHouse.companions.selected.fineValues());
      assert.ok(!fine.rIndex, 'fingers still left alone');
    }
    // Saved per pose; poses without items keep what is held; a pose with an own-bone item is this character's only.
    const key = await page.evaluate(() => window.mrHouse.interaction.savePose());
    const pose = await page.evaluate(k => window.mrHouse.customPoses.poses[k], key);
    assert.deepEqual(Object.keys(pose.items).sort(), ['head', 'x:J_Sec_Hair1_01'], 'pose keeps its items and where');
    assert.ok(pose.items['x:J_Sec_Hair1_01'].at, 'and the nudge (per pose)');
    assert.equal(pose.only, 'local-clothes-test', 'an item on the model\'s own bone keeps the pose for this character');
    await page.evaluate(() => { window.mrHouse.interaction.clearItems(); window.mrHouse.interaction.setPose('stand'); });
    assert.deepEqual(await items(), {}, 'put all down; a pose without items keeps empty hands');
    await page.evaluate(k => window.mrHouse.interaction.setPose(k), key);
    assert.deepEqual(Object.keys(await items()).sort(), ['head', 'x:J_Sec_Hair1_01'], 'the saved pose brings its items back');
    let layout = await page.evaluate(() => JSON.parse(localStorage.getItem('mr-house:layout')));
    assert.ok(layout.companions[layout.selected].items?.head, 'items saved with the room');
    console.log('  ✓ items saved per pose (with the nudge), own-bone pose for this character only, saved with the room');

    // Link by stick: holding an item, stick down picks another bone nearby (orange line + tag); let go = linked there, where it was.
    {
      const handle = await page.evaluate(() => window.mrHouse.companions.selected.itemRig.handleWorld('x:J_Sec_Hair1_01').toArray());
      const g = await gripAt(handle);
      await button('right', 'squeeze', 1); await wait(250);
      assert.match((await state()).status, /Moving .*Mug/);
      const tag = await page.evaluate(() => window.mrHouse.interaction.linkLabels);
      assert.ok(tag.length === 1 && /→ .*J_Sec_Hair1_01.*stick/.test(tag[0]), `link tag shows the bone it is on (${tag})`);
      await page.evaluate(() => xrDevice.controllers.right.updateAxes('thumbstick', 0, 0.9)); await wait(200);
      await page.evaluate(() => xrDevice.controllers.right.updateAxes('thumbstick', 0, 0)); await wait(200);
      const pick = await page.evaluate(() => [...window.mrHouse.interaction.grabs.values()][0].pick?.spot);
      assert.ok(pick && pick !== 'x:J_Sec_Hair1_01', `stick picked another bone (${pick})`);
      const picked = await page.evaluate(() => window.mrHouse.interaction.linkLabels[0]);
      assert.ok(!/stick/.test(picked), `tag names the picked bone (${picked})`);
      const before = await itemWorld('x:J_Sec_Hair1_01');
      await button('right', 'squeeze', 0); await wait(300);
      assert.match((await state()).status, /follows that bone/);
      const now = await items();
      assert.equal(now[pick]?.id, 'mug', `linked to ${pick}: ${JSON.stringify(now)}`);
      assert.ok(dist(await itemWorld(pick), before) < 0.01, 'stayed where it was let go');
      assert.deepEqual(await page.evaluate(() => window.mrHouse.interaction.linkLabels), [], 'link tag gone');
      await moveTo(g.map((v, i) => v + [0, 0, 0.6][i]));
      console.log('  ✓ stick links a held item to any bone nearby, kept where it was let go');
    }

    // Animations: items belong to the whole animation; one added later (Animate → Items) rides in every keyframe.
    await page.evaluate(() => {
      const { interaction, menu } = window.mrHouse;
      interaction.clearItems();
      interaction.setPose('stand');
      interaction.animation('add');
      interaction.setPose('point');
      interaction.animation('add');
      menu.open('animate', window.mrHouse.runtime.getViewerPosition().clone(), window.mrHouse.runtime.getViewerForward());
      menu._handle('animitems:open');
      menu._handle('spot:rHand');
      menu._handle('item:phone');
    });
    assert.ok(await page.evaluate(() => window.mrHouse.menu.animItems), 'Animate tab shows the items');
    await page.evaluate(() => window.mrHouse.menu._handle('animitems:close'));
    await page.evaluate(() => window.mrHouse.interaction.animation('sel', 0));
    assert.deepEqual(await items(), { rHand: { id: 'phone' } }, 'keyframe 1 (made before the phone) holds it too');
    await page.evaluate(() => window.mrHouse.interaction.animation('save'));
    const anim = await page.evaluate(() => { const c = window.mrHouse.companions.selected; return { key: c.poseKey, items: c.pose.items, frames: c.pose.frames.map(f => f.items ?? null) }; });
    assert.deepEqual(anim.items, { rHand: { id: 'phone' } }, 'the animation keeps its items once');
    assert.deepEqual(anim.frames, [null, null], 'not per keyframe');
    await page.evaluate(k => {
      const { customPoses, interaction } = window.mrHouse;
      const p = customPoses.poses[k];
      customPoses.update(k, { ...p, frames: p.frames.map(f => ({ ...f, blend: 0.3, hold: 0.2 })) });
      interaction.setPose(k);
    }, anim.key);
    await loaded('rHand');
    const seen = new Set(), gaps = [];
    for (let i = 0; i < 12; i++) {
      seen.add(Object.keys(await items()).join());
      const d = await page.evaluate(() => { const c = window.mrHouse.companions.selected; return c.itemRig.handleWorld('rHand')?.distanceTo(c.bones.rHand.getWorldPosition(c.root.position.clone())) ?? -1; });
      gaps.push(d);
      await wait(90);
    }
    assert.deepEqual([...seen], ['rHand'], `the phone never leaves the hand (${[...seen]})`);
    assert.ok(Math.max(...gaps) - Math.min(...gaps) < 0.005 && Math.min(...gaps) >= 0, `it follows the hand bone (${gaps.map(g => g.toFixed(3))})`);
    // An older animation with items per keyframe: editing gives each item one place for the whole animation.
    const legacy = await page.evaluate(() => {
      const { customPoses, interaction, companions } = window.mrHouse;
      const p = customPoses.poses[companions.selected.poseKey];
      const key = customPoses.add({ ...p, label: 'Old', items: undefined, frames: [{ ...p.frames[0], items: { rHand: { id: 'phone' } } }, { ...p.frames[1], items: { lHand: { id: 'phone' }, head: { id: 'cup' } } }] });
      interaction.animation('edit', key);
      return interaction.anim.items;
    });
    assert.deepEqual(legacy, { rHand: { id: 'phone' }, head: { id: 'cup' } }, 'old per-keyframe items become whole-animation items');
    await page.evaluate(() => { const { interaction, menu } = window.mrHouse; interaction.animation('clear'); menu.close(); });
    console.log('  ✓ animation items: added later, held in every keyframe, follow the bone while playing');

    // Item track: an item keyframed on its own; linked joints follow it (Animate → Item track).
    {
      const trackHandle = () => page.evaluate(() => window.mrHouse.companions.selected.itemRig.handleWorld('track')?.toArray() ?? null);
      const jointAt = joint => page.evaluate(j => window.mrHouse.companions.selected.grabJointWorld(j).toArray(), joint);
      await page.evaluate(() => {
        const { interaction, menu } = window.mrHouse;
        interaction.clearItems();
        interaction.setPose('stand');
        interaction.setItem('rHand', 'mug');
      });
      await loaded('rHand');
      await wait(600);
      const held = await itemWorld('rHand');
      await page.evaluate(() => {
        const { menu } = window.mrHouse;
        menu.open('animate', window.mrHouse.runtime.getViewerPosition().clone(), window.mrHouse.runtime.getViewerForward());
        menu._handle('animtrack:open');
        menu._handle('trackitem:mug');
      });
      assert.ok(await page.evaluate(() => window.mrHouse.menu.buttons.some(b => b.id === 'tracklink')), 'Item track panel: Link joints');
      const made = await page.evaluate(() => { const { interaction, companions } = window.mrHouse; return { track: structuredClone(interaction.anim.track), items: structuredClone(companions.selected.currentItems()) }; });
      assert.equal(made.track.id, 'mug', 'the mug is the item track');
      assert.deepEqual(Object.keys(made.track.links), ['rHand'], 'the hand that held it is linked');
      assert.deepEqual(made.items, {}, 'it came off the hand');
      await page.waitForFunction(() => window.mrHouse.companions.selected.itemRig.handleWorld('track'), null, { timeout: 10000 });
      assert.ok(dist(await trackHandle(), held) < 0.02, 'it stays where it was held');
      await page.evaluate(() => window.mrHouse.interaction.animation('add'));
      const gap0 = dist(await trackHandle(), await jointAt('rHand'));
      // Grip the mug's dot and lift it 20 cm, 10 cm forward: the linked hand comes with it.
      const start = await trackHandle();
      const g = await gripAt(start);
      await button('right', 'squeeze', 1); await wait(250);
      assert.match((await state()).status, /Moving the Mug: linked joints follow/);
      await moveTo(g.map((v, i) => v + [0, 0.2, 0.1][i]));
      await wait(700);
      const lifted = await trackHandle();
      assert.ok(dist(lifted, start) > 0.15, `the mug moved (${dist(lifted, start).toFixed(2)} m)`);
      const gap1 = dist(lifted, await jointAt('rHand'));
      assert.ok(Math.abs(gap1 - gap0) < 0.03, `the hand follows it (${gap0.toFixed(3)} → ${gap1.toFixed(3)} m)`);
      await button('right', 'squeeze', 0); await wait(300);
      assert.match((await state()).status, /The item stays there/);
      await page.evaluate(() => window.mrHouse.interaction.animation('add'));
      const frames = await page.evaluate(() => window.mrHouse.interaction.anim.frames.map(f => f.item));
      assert.ok(frames.every(Boolean) && dist(frames[0].p, frames[1].p) > 0.1, 'each keyframe keeps where the mug is');
      // Link joints: the trigger on a joint dot links / unlinks it.
      await page.evaluate(() => window.mrHouse.menu._handle('tracklink'));
      assert.ok(await page.evaluate(() => window.mrHouse.interaction.trackLinking), 'Link joints mode on');
      await gripAt(await jointAt('lForearm'));
      await tap('right', 'trigger');
      assert.ok(await page.evaluate(() => !!window.mrHouse.interaction.anim.track.links.lForearm), 'trigger on the left elbow links it');
      assert.match((await state()).status, /left elbow linked/);
      await tap('right', 'trigger');
      assert.ok(await page.evaluate(() => !window.mrHouse.interaction.anim.track.links.lForearm), 'again: unlinked');
      assert.equal(await page.evaluate(() => window.mrHouse.interaction.trackLinkLines), 1, 'an orange line to the linked hand');
      await page.evaluate(() => window.mrHouse.menu._handle('tracklink'));
      await moveTo([g[0], g[1], g[2] + 0.6]);
      // Ghost of keyframe 1 (from keyframe 2): the item pointer, and the hand next to it there.
      const ghost = await page.evaluate(() => {
        const { interaction, companions } = window.mrHouse;
        const c = companions.selected;
        interaction.animation('sel', 1);
        const pts = c.sampleJoints(interaction._framePose(interaction.anim.frames[0]));
        const item = pts.pointers.find(p => p.key === 'item');
        return item && { from: c.root.localToWorld(item.from.clone()).toArray(), hand: c.root.localToWorld(pts.rHand.clone()).toArray() };
      });
      assert.ok(ghost, 'ghosts show the item');
      assert.ok(dist(ghost.from, start) < 0.03, 'at keyframe 1\'s place');
      assert.ok(Math.abs(dist(ghost.from, ghost.hand) - gap0) < 0.03, 'with the linked hand next to it');
      // Save, then play fast: the hand stays with the mug as it goes up and down.
      const key = await page.evaluate(() => {
        const { interaction, companions, customPoses } = window.mrHouse;
        interaction.animation('save');
        const c = companions.selected;
        const k = c.poseKey, p = customPoses.poses[k];
        customPoses.update(k, { ...p, frames: p.frames.map(f => ({ ...f, blend: 0.5, hold: 0.2 })) });
        interaction.setPose(k);
        return k;
      });
      const saved = await page.evaluate(k => structuredClone(window.mrHouse.customPoses.poses[k]), key);
      assert.equal(saved.track?.id, 'mug', 'saved with its track');
      assert.ok(saved.frames.every(f => f.item), 'and the mug\'s place per keyframe');
      assert.ok(!(await page.evaluate(() => window.mrHouse.companions.selected._trackEdit)), 'editing over');
      const ys = [], gaps = [];
      for (let i = 0; i < 14; i++) {
        await wait(110);
        const m = await trackHandle();
        if (!m) continue;
        ys.push(m[1]);
        gaps.push(dist(m, await jointAt('rHand')));
      }
      assert.ok(ys.length > 10 && Math.max(...ys) - Math.min(...ys) > 0.1, `the mug goes up and down while playing (${(Math.max(...ys) - Math.min(...ys)).toFixed(2)} m)`);
      assert.ok(Math.max(...gaps.map(v => Math.abs(v - gap0))) < 0.05, `the hand stays with it (${gaps.map(v => v.toFixed(3))})`);
      // Edit brings the track back; Clear ends it.
      const editing = await page.evaluate(k => { const { interaction, companions } = window.mrHouse; interaction.animation('edit', k); return { track: interaction.anim.track?.id, edit: !!companions.selected._trackEdit, items: interaction.anim.frames.every(f => f.item) }; }, key);
      assert.deepEqual(editing, { track: 'mug', edit: true, items: true }, 'Edit ▶ brings the track back');
      await page.evaluate(() => { const { interaction, menu } = window.mrHouse; interaction.animation('clear'); menu.close(); interaction.setPose('stand'); });
      assert.equal(await trackHandle(), null, 'no item track after clearing');
      console.log('  ✓ item track: comes off the hand, keyframed by grip, linked hand follows (also playing), link by trigger, ghosts, save / edit');
    }

    // Item track, update 2: a linked hand that can't reach bends the spine (hips anchored), then pulls the body
    // (hips free, a foot anchored stays); linked hips carry the body; anchors saved with the animation.
    {
      const r = await page.evaluate(async () => {
        const { interaction, menu, companions, runtime } = window.mrHouse;
        const c = companions.selected;
        const sleep = ms => new Promise(res => setTimeout(res, ms));
        interaction.clearItems();
        interaction.setPose('stand');
        c.setAnchors(null);
        await sleep(500);
        menu.open('animate', runtime.getViewerPosition().clone(), runtime.getViewerForward());
        menu._handle('animtrack:open');
        menu._handle('trackitem:mug');
        const out = { anchors0: [...interaction.anim.track.anchors] };
        const hand = c.grabJointWorld('rHand');
        const at = v => c.setTrackWorld(c.root.matrixWorld.clone().makeTranslation(v.x, v.y, v.z));
        const mug = hand.clone().add(c.grabJointWorld('rHand').set(0.05, 0, 0));
        at(mug);
        await sleep(200);
        interaction.toggleTrackLink(c, 'rHand');
        interaction.animation('add');
        const hips0 = c.grabJointWorld('hips'), foot0 = c.grabJointWorld('lFoot'), spine0 = c.joints.spine.quaternion.clone();
        const fwd = c.root.getWorldDirection(hand.clone());
        const far = mug.clone().addScaledVector(fwd, 1.2);
        at(far);
        await sleep(600);
        out.bend = spine0.angleTo(c.joints.spine.quaternion) / Math.PI * 180;
        out.hipsStill = c.grabJointWorld('hips').distanceTo(hips0);
        out.gapAnchored = c.grabJointWorld('rHand').distanceTo(far);
        interaction.toggleAnchor(c, 'hips');
        interaction.toggleAnchor(c, 'lFoot');
        out.anchors1 = [...interaction.anim.track.anchors];
        await sleep(600);
        out.hipsMoved = c.grabJointWorld('hips').distanceTo(hips0);
        out.footStays = c.grabJointWorld('lFoot').distanceTo(foot0);
        out.gapFree = c.grabJointWorld('rHand').distanceTo(far);
        interaction.animation('add');
        // Linked hips: the body rides the item.
        interaction.toggleTrackLink(c, 'hips');
        const hipsAt = c.grabJointWorld('hips');
        at(far.clone().add(c.grabJointWorld('hips').set(0, 0.15, 0)));
        await sleep(600);
        out.hipsUp = c.grabJointWorld('hips').y - hipsAt.y;
        out.footPlanted = c.grabJointWorld('lFoot').distanceTo(foot0);
        // The planted foot holds the body down; freed, the linked hips ride the item up.
        interaction.toggleAnchor(c, 'lFoot');
        await sleep(600);
        out.hipsUpFree = c.grabJointWorld('hips').y - hipsAt.y;
        interaction.toggleAnchor(c, 'lFoot');
        interaction.animation('add');
        interaction.animation('save');
        const key = c.poseKey;
        const saved = structuredClone(window.mrHouse.customPoses.poses[key]);
        out.saved = { anchors: saved.track.anchors, links: Object.keys(saved.track.links).sort() };
        c.setAnchors(null);
        interaction.animation('edit', key);
        out.editAnchors = [...c.anchors].sort();
        // Not sticky: once the track is gone the body is back where the pose has it.
        interaction.animation('clear');
        menu._handle('animtrack:close');
        menu.close();
        interaction.setPose('stand');
        c.setAnchors(null);
        await sleep(900);
        out.back = c.grabJointWorld('hips').distanceTo(hips0);
        return out;
      });
      console.log('    track chain:', JSON.stringify(r, (k, v) => typeof v === 'number' ? +v.toFixed(3) : v));
      assert.deepEqual(r.anchors0, ['hips'], 'a new track starts with the companion\'s anchors');
      assert.ok(r.bend > 5 && r.gapAnchored > 0.2, `out of reach: the spine bends towards the item (${r.bend.toFixed(1)}°)`);
      assert.ok(r.hipsStill < 0.01, 'anchored hips stay');
      assert.deepEqual(r.anchors1, ['lFoot'], 'anchor changes go into the track');
      assert.ok(r.hipsMoved > 0.05, `hips free: the body follows (${r.hipsMoved.toFixed(2)} m)`);
      assert.ok(r.footStays < 0.03, `the anchored foot stays (${r.footStays.toFixed(3)} m)`);
      assert.ok(r.gapFree < r.gapAnchored - 0.05 && r.gapFree < 0.12, `the hand gets to the item (${r.gapAnchored.toFixed(2)} → ${r.gapFree.toFixed(2)} m)`);
      assert.ok(r.hipsUp < 0.1 && r.footPlanted < 0.03, `an anchored foot holds the linked hips down (${r.hipsUp.toFixed(3)} m up, foot ${r.footPlanted.toFixed(3)} m)`);
      assert.ok(Math.abs(r.hipsUpFree - 0.15) < 0.03, `foot freed: linked hips ride the item up (${r.hipsUpFree.toFixed(3)} m)`);
      assert.deepEqual(r.saved, { anchors: ['lFoot'], links: ['hips', 'rHand'] }, 'anchors and links saved with the animation');
      assert.deepEqual(r.editAnchors, ['lFoot'], 'Edit puts the animation\'s anchors back');
      assert.ok(r.back < 0.01, `nothing sticks after the track (${r.back.toFixed(3)} m)`);
      console.log('  ✓ item track 2: spine bends, body follows up to anchors (saved), linked hips ride the item');
    }

    // Item track with anchored feet (Daren's report: feet flew over the head, and jumped back there when let go).
    // Keyframes for a turning item, feet anchored in keyframe 1, hands + knees + hips linked: the feet stay on
    // their spots in every keyframe, ghost and while playing, legs never fold over, a foot dragged and let go stays.
    for (const kind of ['rigged', 'wireframe']) {
      const r = await page.evaluate(async kind => {
        const { interaction, menu, companions, runtime } = window.mrHouse;
        const before = companions.selected;
        const c = kind === 'rigged' ? before : companions.items.find(item => !item.model && !item.hidden);
        if (!c) return null;
        companions.select(c);
        const sleep = ms => new Promise(res => setTimeout(res, ms));
        const V = () => c.grabJointWorld('hips').set(0, 0, 0);
        interaction.clearItems();
        interaction.setPose('stand');
        c.setAnchors(null);
        await sleep(500);
        menu.open('animate', runtime.getViewerPosition().clone(), runtime.getViewerForward());
        menu._handle('animtrack:open');
        menu._handle('trackitem:mug');
        const fwd = c.root.getWorldDirection(V());
        const at = (v, ax) => {
          const m = c.root.matrixWorld.clone().setPosition(0, 0, 0).multiply(c.root.matrixWorld.clone().makeRotationX(ax));
          c.setTrackWorld(m.setPosition(v));
        };
        const A = c.grabJointWorld('chest').addScaledVector(fwd, 0.3);
        at(A, 0); await sleep(150);
        interaction.animation('add');
        at(A.clone().addScaledVector(fwd, 0.12).add(V().set(0, 0.12, 0)), 0.5); await sleep(150);
        interaction.animation('add');
        at(A.clone().addScaledVector(fwd, 0.05).add(V().set(0, 0.6, 0)), 1.6); await sleep(150);
        interaction.animation('add');
        interaction.animation('sel', 0);
        await sleep(500);
        interaction.toggleAnchor(c, 'lFoot');
        interaction.toggleAnchor(c, 'rFoot');
        const spot = { lFoot: c.grabJointWorld('lFoot'), rFoot: c.grabJointWorld('rFoot') };
        for (const joint of ['rHand', 'lHand', 'lShin', 'rShin', 'hips']) interaction.toggleTrackLink(c, joint);
        const out = { kind, spots: Object.keys(interaction.anim.track.spots ?? {}).sort(), frames: [], play: [] };
        const up = V();
        const check = () => {
          const err = Math.max(...['lFoot', 'rFoot'].map(j => c.grabJointWorld(j).distanceTo(spot[j])));
          const hips = c.grabJointWorld('hips').y;
          // Knee between foot and hips (height), hips upright: the legs are not folded over or twisted up.
          const fold = Math.max(...['l', 'r'].map(s => {
            const knee = c.grabJointWorld(`${s}Shin`).y, foot = c.grabJointWorld(`${s}Foot`).y;
            return Math.max(foot - knee, knee - hips);
          }));
          const upright = up.set(0, 1, 0).applyQuaternion(c.joints.hips.getWorldQuaternion(c.root.quaternion.clone())).y;
          return { err, fold, upright, footY: Math.max(c.grabJointWorld('lFoot').y, c.grabJointWorld('rFoot').y) - c.root.getWorldPosition(V()).y, head: c.grabJointWorld('head').y };
        };
        for (const i of [1, 2, 0]) {
          interaction.animation('sel', i);
          await sleep(450);
          out.frames.push(check());
        }
        // Ghost of keyframe 3 (the turned item), from keyframe 2.
        interaction.animation('sel', 1);
        await sleep(300);
        const g = c.sampleJoints(interaction._framePose(interaction.anim.frames[2]));
        out.ghostErr = Math.max(...['lFoot', 'rFoot'].map(j => c.root.localToWorld(g[j].clone()).distanceTo(spot[j])));
        // Keyframe 2: drag the left foot out a little and let go: it stays there (its new spot) from then on.
        const want = spot.lFoot.clone().add(V().set(0.05, 0, 0.06).applyQuaternion(c.root.quaternion));
        const hand = {};
        const dragFoot = async () => {
          interaction._remember(); // as a grip on a joint does
          c.startLimbDrag('lFoot', null);
          c.dragLimb(want, null, 'lFoot');
          await sleep(450);
          const held = c.grabJointWorld('lFoot');
          interaction.grabs.set(hand, { companion: c, joint: 'lFoot' });
          interaction.endGrab(hand);
          await sleep(400);
          return held;
        };
        let held = await dragFoot();
        out.letGo = c.grabJointWorld('lFoot').distanceTo(held);
        // Undo puts the old spot back (and the foot on it).
        interaction.undo();
        await sleep(400);
        const back = interaction.anim.track.spots.lFoot;
        out.undoSpot = c.root.localToWorld(V().fromArray(back.p).multiplyScalar(c.scale)).distanceTo(spot.lFoot);
        out.undoFoot = c.grabJointWorld('lFoot').distanceTo(spot.lFoot);
        held = await dragFoot();
        spot.lFoot = held;
        interaction.animation('sel', 2);
        await sleep(400);
        out.newSpot = check().err;
        interaction.animation('play');
        for (let i = 0; i < 10; i++) { await sleep(250); out.play.push(check()); }
        interaction.animation('save');
        const saved = structuredClone(window.mrHouse.customPoses.poses[c.poseKey]);
        out.savedSpots = Object.keys(saved.track.spots ?? {}).sort();
        await sleep(600);
        out.savedPlay = check();
        interaction.animation('clear');
        menu._handle('animtrack:close');
        menu.close();
        interaction.setPose('stand');
        c.setAnchors(null);
        companions.select(before);
        await sleep(300);
        return out;
      }, kind);
      if (!r) continue;
      const fx = (k, v) => typeof v === 'number' ? +v.toFixed(3) : v;
      console.log(`    track anchors (${kind}):`, JSON.stringify({ ...r, play: undefined, playErr: Math.max(...r.play.map(p => p.err)), playFold: Math.max(...r.play.map(p => p.fold)) }, fx));
      assert.deepEqual(r.spots, ['lFoot', 'rFoot'], 'anchoring a foot while making a track keeps its spot');
      for (const [i, f] of r.frames.entries()) {
        assert.ok(f.err < 0.02, `${kind}: anchored feet stay on their spots in keyframe ${[2, 3, 1][i]} (${f.err.toFixed(3)} m)`);
        assert.ok(f.fold < 0, `${kind}: knees between feet and hips, keyframe ${[2, 3, 1][i]} (${f.fold.toFixed(3)})`);
        assert.ok(f.upright > 0.9 && f.footY < 0.15, `${kind}: body upright, feet on the floor (${f.upright.toFixed(2)}, ${f.footY.toFixed(2)} m)`);
      }
      assert.ok(r.ghostErr < 0.02, `${kind}: ghost keeps the feet planted (${r.ghostErr.toFixed(3)} m)`);
      assert.ok(r.letGo < 0.01, `${kind}: a dragged anchored foot stays where it was let go (${r.letGo.toFixed(3)} m)`);
      assert.ok(r.newSpot < 0.02, `${kind}: its new spot holds in the other keyframes (${r.newSpot.toFixed(3)} m)`);
      assert.ok(r.undoSpot < 0.005 && r.undoFoot < 0.02, `${kind}: undo puts the old spot back (${r.undoSpot.toFixed(3)} / ${r.undoFoot.toFixed(3)} m)`);
      for (const p of r.play) assert.ok(p.err < 0.02 && p.fold < 0 && p.footY < 0.15, `${kind}: planted while playing (${JSON.stringify(p, fx)})`);
      assert.deepEqual(r.savedSpots, ['lFoot', 'rFoot'], 'spots saved with the animation');
      assert.ok(r.savedPlay.err < 0.02 && r.savedPlay.fold < 0, `${kind}: saved animation keeps them planted (${r.savedPlay.err.toFixed(3)} m)`);
      console.log(`  ✓ item track (${kind}): anchored feet stay planted in every keyframe, ghost and playback; let go stays`);
    }

    // Item track with anchored feet (Daren's report): feet anchored in keyframe 1, hands + hips + chest linked, the item
    // moves and turns. The feet stay where they were anchored in every keyframe and while playing, knees stay below the
    // hips (no legs flung over the head), and a foot dragged and let go stays where it was let go.
    {
      const r = await page.evaluate(async () => {
        const { interaction, menu, companions, runtime } = window.mrHouse;
        const c = companions.selected;
        const V3 = c.root.position.constructor;
        const sleep = ms => new Promise(res => setTimeout(res, ms));
        interaction.clearItems();
        interaction.setPose('stand');
        c.setAnchors(null);
        await sleep(600);
        menu.open('animate', runtime.getViewerPosition().clone(), runtime.getViewerForward());
        menu._handle('animtrack:open');
        menu._handle('trackitem:mug');
        const fwd = new V3(0, 0, 1).applyQuaternion(c.root.quaternion);
        const mug = c.grabJointWorld('chest').clone().addScaledVector(fwd, 0.3);
        mug.y -= 0.1;
        const m0 = c.root.matrixWorld.clone().setPosition(mug);
        c.setTrackWorld(m0);
        await sleep(200);
        interaction.animation('add');
        const m1 = m0.clone().multiply(new m0.constructor().makeRotationZ(120 * Math.PI / 180));
        m1.setPosition(mug.clone().add(new V3(0, 0.05, 0.05).applyQuaternion(c.root.quaternion)));
        c.setTrackWorld(m1);
        await sleep(200);
        interaction.animation('add');
        interaction.animation('sel', 0);
        await sleep(500);
        // Keyframe 1: feet anchored, joints near the item linked.
        interaction.toggleAnchor(c, 'lFoot');
        interaction.toggleAnchor(c, 'rFoot');
        for (const joint of ['lHand', 'rHand', 'hips', 'chest']) interaction.toggleTrackLink(c, joint);
        await sleep(400);
        const feet = { lFoot: c.grabJointWorld('lFoot').clone(), rFoot: c.grabJointWorld('rFoot').clone() };
        const out = { pins: Object.keys(interaction.anim.track.spots ?? {}).sort(), worst: 0, kneesBelow: true, samples: 0 };
        const check = () => {
          for (const f of ['lFoot', 'rFoot']) out.worst = Math.max(out.worst, c.grabJointWorld(f).distanceTo(feet[f]));
          const hipsY = c.grabJointWorld('hips').y;
          if (['lShin', 'rShin'].some(k => c.grabJointWorld(k).y > hipsY - 0.1)) out.kneesBelow = false;
          out.samples++;
        };
        interaction.animation('sel', 1);
        await sleep(600);
        check();
        out.kf2 = out.worst;
        out.headY = c.grabJointWorld('head').y;
        // Drag the left foot a little and let go (as Interaction.endGrab does): it stays there.
        c.startLimbDrag('lFoot', null);
        c.dragLimb(feet.lFoot.clone().add(new V3(0.06, 0, 0.04).applyQuaternion(c.root.quaternion)), null, 'lFoot');
        await sleep(300);
        const letGo = c.grabJointWorld('lFoot').clone();
        c.endLimbDrag('lFoot');
        interaction._respot(c, 'lFoot');
        await sleep(500);
        out.letGo = c.grabJointWorld('lFoot').distanceTo(letGo);
        feet.lFoot.copy(letGo);
        interaction.animation('sel', 0);
        await sleep(500);
        out.worst = 0;
        check();
        out.kf1 = out.worst;
        // Save and play: the saved spots hold too.
        interaction.animation('save');
        const key = c.poseKey;
        out.savedPins = Object.keys(window.mrHouse.customPoses.poses[key].track?.spots ?? {}).sort();
        const end = performance.now() + 2500;
        while (performance.now() < end) { await sleep(100); check(); }
        out.play = out.worst;
        interaction.animation('clear');
        menu._handle('animtrack:close');
        menu.close();
        interaction.setPose('stand');
        c.setAnchors(null);
        await sleep(300);
        return out;
      });
      console.log('    track anchored feet:', JSON.stringify(r, (k, v) => typeof v === 'number' ? +v.toFixed(3) : v));
      assert.deepEqual(r.pins, ['lFoot', 'rFoot'], 'anchored feet keep their spot in the track');
      assert.ok(r.kf2 < 0.03, `keyframe 2: feet stay where they were anchored (${r.kf2.toFixed(3)} m)`);
      assert.ok(r.letGo < 0.02, `a dragged anchored foot stays where it was let go (${r.letGo.toFixed(3)} m)`);
      assert.ok(r.kf1 < 0.03, `back in keyframe 1 the feet are at the same spots (${r.kf1.toFixed(3)} m)`);
      assert.deepEqual(r.savedPins, ['lFoot', 'rFoot'], 'spots saved with the animation');
      assert.ok(r.samples > 10 && r.play < 0.03, `playing: feet stay planted (worst ${r.play.toFixed(3)} m)`);
      assert.ok(r.kneesBelow, 'knees stay below the hips throughout');
      console.log('  ✓ item track: anchored feet stay planted across keyframes, after a drag and while playing');
    }

    // Keyframe ghosts on a rigged model: sampled from the model's own bones, nothing moved.
    const ghost = await page.evaluate(() => {
      const { companions } = window.mrHouse;
      const c = companions.selected;
      c.setPose('stand', true);
      const bone = c.bones.rUpperArm.quaternion.clone();
      const hand = c.grabJointWorld('rHand');
      const points = c.sampleJoints({ ...c.poses.point, label: 'Keyframe' });
      return { glb: !!c.model, moved: bone.angleTo(c.bones.rUpperArm.quaternion), apart: c.root.localToWorld(points.rHand.clone()).distanceTo(hand) };
    });
    assert.ok(ghost.glb, 'rigged companion selected');
    assert.ok(ghost.moved < 1e-6, 'model bones put back after sampling');
    assert.ok(ghost.apart > 0.15, `the ghost's pointing hand is away from the standing one (${ghost.apart.toFixed(2)} m)`);
    console.log('  ✓ keyframe ghosts sample a rigged model without moving it');

    // Room items: put down in the room (Items → Room), moved by the dot in the middle, given to a hand, put down again.
    {
      const { roomCount, roomHandle } = {
        roomCount: () => page.evaluate(() => window.mrHouse.roomItems.length),
        roomHandle: i => page.evaluate(i => window.mrHouse.roomItems.handleWorld(i)?.toArray(), i)
      };
      await page.evaluate(() => { const { menu, interaction } = window.mrHouse; interaction.clearItems(); interaction.setPose('stand'); menu.open('items', window.mrHouse.runtime.getViewerPosition().clone(), window.mrHouse.runtime.getViewerForward()); menu._handle('spot:room'); menu._handle('item:book'); });
      await page.waitForFunction(() => window.mrHouse.roomItems.handleWorld(0), null, { timeout: 10000 });
      assert.equal(await roomCount(), 1, 'Items → Room → Book puts a book in the room');
      assert.ok(await page.evaluate(() => JSON.parse(localStorage.getItem('mr-house:roomItems'))?.[0]?.id === 'book'), 'room items saved');
      const start = await roomHandle(0);
      // Away from the companion, so no bone is near.
      let g = await gripAt(start);
      await step('grip the book\'s dot and move it 20 cm: it stays in the room there', async () => {
        await button('right', 'squeeze', 1); await wait(250);
        assert.match((await state()).status, /Moving the Book/);
        await moveTo(g.map((v, i) => v + [0.2, 0, 0][i]));
        await button('right', 'squeeze', 0); await wait(300);
      }, async s => {
        assert.match(s.status, /Book left there/);
        assert.ok(Math.abs((await roomHandle(0))[0] - start[0] - 0.2) < 0.03, 'moved with the controller');
      });
      const hand = await page.evaluate(() => window.mrHouse.companions.selected.itemRig.spotWorld('lHand').toArray());
      g = await gripAt(await roomHandle(0));
      const from = await roomHandle(0);
      await step('carry it to the left hand: she holds it', async () => {
        await button('right', 'squeeze', 1); await wait(250);
        await moveTo(g.map((v, i) => v + hand[i] - from[i]));
        await button('right', 'squeeze', 0); await wait(300);
      }, async s => {
        assert.match(s.status, /Book now on .*left hand/);
        assert.equal(await roomCount(), 0);
        assert.equal((await items()).lHand?.id, 'book');
      });
      await loaded('lHand');
      const held = await page.evaluate(() => window.mrHouse.companions.selected.itemRig.handleWorld('lHand').toArray());
      g = await gripAt(held);
      await step('carry it away from everyone: it goes down in the room', async () => {
        await button('right', 'squeeze', 1); await wait(250);
        await moveTo(g.map((v, i) => v + [0, 0.1, 0.8][i]));
        await button('right', 'squeeze', 0); await wait(300);
      }, async s => {
        assert.match(s.status, /put down in the room/);
        assert.equal(await roomCount(), 1);
        assert.ok(!(await items()).lHand, 'out of the hand');
      });
      // Edit mode (menu on Items): X undoes the last move.
      await step('edit mode: X undoes it (back in her hand)', () => tap('left', 'x-button'), async s => {
        assert.match(s.status, /Undone/);
        assert.equal(await roomCount(), 0);
        assert.equal((await items()).lHand?.id, 'book');
      });
      await page.evaluate(() => { window.mrHouse.interaction.clearItems(); window.mrHouse.menu.close(); });
      console.log('  ✓ room items: put down, moved by the dot, given to a hand, put down again, undo');
    }

    // Edit mode buttons: menu on Poses → left Y cycles joint dots, left trigger anchors the last moved joint, X undoes.
    {
      await page.evaluate(() => { const { menu, interaction } = window.mrHouse; interaction.setPose('stand'); interaction.setAllMode(false); interaction.setFineMode(false); menu.open('poses', window.mrHouse.runtime.getViewerPosition().clone(), window.mrHouse.runtime.getViewerForward()); });
      await page.evaluate(() => { const c = xrDevice.controllers.left; c.position.set(-0.3, 0.9, 0.3); c.quaternion.set(-0.7071, 0, 0, 0.7071); }); // left ray at the floor, off the menu
      await wait(300);
      assert.equal(await page.evaluate(() => window.mrHouse.interaction.editing), true, 'menu on Poses = edit mode');
      const sel = () => page.evaluate(() => window.mrHouse.companions.items.indexOf(window.mrHouse.companions.selected));
      const selBefore = await sel();
      const mode = await page.evaluate(() => window.mrHouse.interaction.jointsMode);
      await step('edit mode: Y cycles joint dots (not companions)', () => tap('left', 'y-button'), async () => {
        assert.notEqual(await page.evaluate(() => window.mrHouse.interaction.jointsMode), mode);
        assert.equal(await sel(), selBefore, 'selection unchanged');
      });
      while (await page.evaluate(() => window.mrHouse.interaction.jointsMode) !== 'on') await tap('left', 'y-button');
      const foot = await jointPos('rFoot');
      g = await gripAt(foot);
      await button('right', 'squeeze', 1); await wait(250);
      await moveTo(g.map((v, i) => v + [0.12, 0.15, 0.1][i]));
      await button('right', 'squeeze', 0); await wait(300);
      const moved = await jointPos('rFoot');
      assert.ok(dist(moved, foot) > 0.08, 'foot moved');
      const anchored = () => page.evaluate(() => window.mrHouse.companions.selected.isAnchored('rFoot'));
      await step('edit mode: left trigger anchors the last moved joint (no grip)', () => tap('left', 'trigger'), async s => {
        assert.match(s.status, /right foot anchored/);
        assert.equal(await anchored(), true);
        assert.ok(dist(await jointPos('rFoot'), moved) < 0.01, 'nothing moved');
      });
      await step('X undoes the anchor', () => tap('left', 'x-button'), async () => assert.equal(await anchored(), false));
      await step('X again undoes the foot move', () => tap('left', 'x-button'), async () => {
        await wait(400);
        assert.ok(dist(await jointPos('rFoot'), foot) < 0.03, `foot back (${dist(await jointPos('rFoot'), foot).toFixed(3)})`);
      });
      await page.evaluate(() => window.mrHouse.menu.close());
      await step('menu closed: X selects companions again', () => tap('left', 'x-button'), async () => assert.notEqual(await sel(), selBefore));
      await page.evaluate(i => window.mrHouse.companions.select(window.mrHouse.companions.items[i]), selBefore);
      console.log('  ✓ edit mode: Y joint dots, left trigger anchor, X undo');
    }

    // Left trigger anchors the highlighted joint (menu closed too); an anchored hand stays while its elbow is moved.
    {
      await page.evaluate(() => { const { interaction } = window.mrHouse; interaction.setPose('stand'); interaction.setAllMode(false); interaction.setFineMode(false); interaction.showJoints = true; window.mrHouse.menu.close(); });
      await page.evaluate(() => { const c = xrDevice.controllers.left; c.position.set(-0.3, 0.9, 0.3); c.quaternion.set(-0.7071, 0, 0, 0.7071); });
      await wait(900);
      // Arm bent first: a straight arm held by its hand has no elbow room.
      await page.evaluate(async () => {
        const c = window.mrHouse.companions.selected, from = c.grabJointWorld('rHand');
        c.startLimbDrag('rHand', null);
        c.dragLimb(from.clone().add({ x: 0, y: 0.2, z: 0.2 }), null, 'rHand');
        await new Promise(r => setTimeout(r, 300));
        c.endLimbDrag();
      });
      const hand = await jointPos('rHand');
      await gripAt(hand); // right controller next to the hand: its dot is yellow (not gripped)
      const highlighted = await page.evaluate(() => window.mrHouse.interaction._highlighted()?.joint);
      assert.equal(highlighted, 'rHand', 'right controller highlights the right hand');
      const placeBefore = (await state()).position;
      await step('left trigger (menu closed) anchors the highlighted right hand', () => tap('left', 'trigger'), async s => {
        assert.match(s.status, /right hand anchored/);
        assert.equal(await page.evaluate(() => window.mrHouse.companions.selected.isAnchored('rHand')), true);
        assert.deepEqual(s.position, placeBefore, 'the companion was not placed somewhere else');
      });
      const elbow = await jointPos('rForearm');
      g = await gripAt(elbow);
      await step('move the elbow of the anchored hand: the hand stays, the elbow swings', async () => {
        await button('right', 'squeeze', 1); await wait(250);
        await moveTo(g.map((v, i) => v + [-0.08, 0.06, 0.08][i]));
        await button('right', 'squeeze', 0); await wait(300);
      }, async () => {
        assert.ok(dist(await jointPos('rHand'), hand) < 0.03, `anchored hand stayed (${dist(await jointPos('rHand'), hand).toFixed(3)})`);
        assert.ok(dist(await jointPos('rForearm'), elbow) > 0.03, `elbow moved (${dist(await jointPos('rForearm'), elbow).toFixed(3)})`);
      });
      await page.evaluate(() => { const c = window.mrHouse.companions.selected; c.toggleAnchor('rHand'); window.mrHouse.interaction.setPose('stand'); });
      await page.evaluate(() => xrDevice.controllers.right.position.set(0.3, 0.9, 0.3));
      await wait(300);
      console.log('  ✓ left trigger anchors the highlighted joint; anchored hand holds while its elbow moves');

      // Any body joint anchors (knee here); the yellow dot gets a name tag.
      const knee = await jointPos('rShin');
      await gripAt(knee);
      assert.equal(await page.evaluate(() => window.mrHouse.interaction._highlighted()?.joint), 'rShin', 'right controller highlights the right knee');
      assert.ok((await page.evaluate(() => window.mrHouse.interaction.jointLabels)).some(t => /right knee/.test(t)), 'name tag over the highlighted knee');
      await step('left trigger anchors the highlighted knee', () => tap('left', 'trigger'), async s => {
        assert.match(s.status, /right knee anchored/);
        assert.match((await page.evaluate(() => window.mrHouse.interaction.jointLabels)).join(), /right knee.*\(anchored\)/);
      });
      await page.evaluate(() => xrDevice.controllers.right.position.set(0.3, 0.9, 0.3));
      await page.evaluate(() => { window.mrHouse.interaction.showJoints = false; });
      await wait(200);
      assert.deepEqual(await page.evaluate(() => window.mrHouse.interaction.jointLabels), [], 'no name tags with joints hidden');
      await page.evaluate(() => { window.mrHouse.interaction.showJoints = true; });
      const r = await page.evaluate(async () => {
        const c = window.mrHouse.companions.selected, w = ms => new Promise(r => setTimeout(r, ms)), out = {};
        // Anchored knee + head stay while the hips move; the foot swings round the anchored knee.
        c.setAnchors(['hips', 'rShin', 'head']);
        const k = c.grabJointWorld('rShin').clone(), h = c.grabJointWorld('head').clone(), hip = c.grabJointWorld('hips').clone();
        c.startLimbDrag('hips', null);
        for (let i = 0; i < 30; i++) { c.dragLimb(hip.clone().add({ x: 0.06, y: -0.05, z: 0.04 }), null, 'hips'); await w(16); }
        out.knee = k.distanceTo(c.grabJointWorld('rShin')); out.head = h.distanceTo(c.grabJointWorld('head'));
        out.hips = hip.distanceTo(c.grabJointWorld('hips'));
        c.endLimbDrag();
        const k2 = c.grabJointWorld('rShin').clone(), f = c.grabJointWorld('rFoot').clone();
        c.startLimbDrag('rFoot', null);
        for (let i = 0; i < 30; i++) { c.dragLimb(f.clone().add({ x: 0, y: 0.15, z: -0.15 }), null, 'rFoot'); await w(16); }
        out.kneeWhileFoot = k2.distanceTo(c.grabJointWorld('rShin')); out.foot = f.distanceTo(c.grabJointWorld('rFoot'));
        c.endLimbDrag();
        // Anchored feet: a knee moved while the other controller holds a hand keeps its bend after release.
        window.mrHouse.interaction.setPose('stand'); await w(700);
        c.setAnchors(['hips', 'lFoot', 'rFoot']);
        // (Hips a little lower first: a straight leg between two anchors has no knee room.)
        const low = c.grabJointWorld('hips').clone().add({ x: 0, y: -0.08, z: 0 });
        c.startLimbDrag('hips', null); c.dragLimb(low, null, 'hips'); await w(400); c.endLimbDrag(); await w(100);
        const hand = c.grabJointWorld('rHand').clone(), knee0 = c.grabJointWorld('lShin').clone();
        c.startLimbDrag('rHand', null); c.startLimbDrag('lShin', null);
        for (let i = 0; i < 20; i++) { c.dragLimb(knee0.clone().add({ x: 0.15, y: 0, z: 0.1 }), null, 'lShin'); c.dragLimb(hand, null, 'rHand'); await w(16); }
        const kneeMoved = c.grabJointWorld('lShin').clone();
        c.endLimbDrag('lShin'); await w(400);
        out.kneeBent = knee0.distanceTo(kneeMoved); out.kneeBack = kneeMoved.distanceTo(c.grabJointWorld('lShin'));
        c.endLimbDrag();
        // Hips free: dragging the knee of an anchored foot down kneels (the body follows).
        window.mrHouse.interaction.setPose('stand'); await w(700);
        c.setAnchors(['lFoot']);
        const kn = c.grabJointWorld('lShin').clone(), ft = c.grabJointWorld('lFoot').clone(), hp = c.grabJointWorld('hips').clone();
        c.startLimbDrag('lShin', null);
        for (let i = 0; i < 40; i++) { c.dragLimb(kn.clone().add({ x: 0, y: -0.25, z: 0.15 }), null, 'lShin'); await w(16); }
        out.hipsDrop = hp.y - c.grabJointWorld('hips').y; out.plantedFoot = ft.distanceTo(c.grabJointWorld('lFoot'));
        c.endLimbDrag();
        c.setAnchors(['hips']); window.mrHouse.interaction.setPose('stand');
        return out;
      });
      assert.ok(r.hips > 0.01, `hips moved (head and knee both hold them) (${r.hips.toFixed(3)})`);
      assert.ok(r.knee < 0.006 && r.head < 0.006, `anchored knee / head held (${r.knee.toFixed(3)}, ${r.head.toFixed(3)}; free they move ${r.hips.toFixed(3)})`);
      assert.ok(r.foot > 0.1 && r.kneeWhileFoot < 0.005, `foot swings round the anchored knee (${r.foot.toFixed(3)}, knee ${r.kneeWhileFoot.toFixed(3)})`);
      assert.ok(r.kneeBent > 0.01 && r.kneeBack < 0.005, `knee keeps its bend after release (${r.kneeBent.toFixed(3)} moved, ${r.kneeBack.toFixed(3)} back)`);
      assert.ok(r.hipsDrop > 0.05 && r.plantedFoot < 0.01, `hips free: knee drag kneels over the planted foot (hips ${r.hipsDrop.toFixed(3)} lower, foot ${r.plantedFoot.toFixed(3)})`);
      await wait(400);
      console.log('  ✓ any joint anchors (knee, head); name tags; knees keep their bend; knee drag kneels with hips free');
    }

    // Anchors hold all the time and stop the body (Daren's report): breathing, hips pulled against hands + feet,
    // chest against a hand, fingertips, keyframes playing, the item track; on both kinds of companion.
    for (const kind of ['wireframe', 'rigged']) {
      const r = await page.evaluate(kind => {
        const { companions, interaction } = window.mrHouse;
        const c = companions.items.find(item => !!item.model === (kind === 'rigged') && !item.hidden);
        companions.select(c);
        const vec = (x, y, z) => c.root.position.clone().set(x, y, z);
        const P = j => c.grabJointWorld(j, vec(0, 0, 0));
        const viewer = vec(0, 1.6, 0);
        const local = (x, y, z) => vec(x, y, z).applyQuaternion(c.root.quaternion); // +z: the way they face
        const run = (s, each) => { for (let i = 0; i < s * 72; i++) { each?.(i); c.update(1 / 72, viewer); } };
        const drag = (j, by, s = 1) => {
          const from = P(j);
          c.startLimbDrag(j, null);
          run(s, i => c.dragLimb(from.clone().addScaledVector(by, Math.min(1, i / (s * 50))), null, j));
        };
        const spots = () => [...c._spots].map(([joint, spot]) => [joint, c._spotWorld(spot).point]);
        const off = list => Math.max(...list.map(([j, p]) => P(j).distanceTo(p)));
        const reachOut = () => {
          c.endLimbDrag(); c.setAnchors(null); c.setPose('stand', true); run(1.2);
          for (const j of ['lHand', 'rHand']) { drag(j, local(0, 0.45, 0.3)); c.endLimbDrag(); }
        };
        const out = { kind };
        interaction.clearItems();
        // Breathing.
        reachOut();
        { const at = P('rHand'); out.breathFree = 0; run(5, () => { out.breathFree = Math.max(out.breathFree, P('rHand').distanceTo(at)); }); }
        const tips = kind === 'rigged' ? ['rIndex', 'rThumb'] : [];
        c.setAnchors(['hips', 'lHand', 'rHand', ...tips]);
        run(0.1);
        let held = spots();
        out.pinned = held.length;
        out.breath = 0; run(5, () => { out.breath = Math.max(out.breath, off(held)); });
        // Chest pushed away from anchored hands, hips anchored: stops.
        { const chest = P('chest'); drag('chest', local(0, 0, -0.6), 1.5); out.chest = off(held); out.chestMoved = P('chest').distanceTo(chest); out.chestState = c.limitState('chest'); c.endLimbDrag(); }
        // Hips pulled 1 m every way against hands + feet.
        out.pulls = [];
        for (const way of [[0, 0.8, 0], [0, 0, -1], [1, 0, 0], [0, 0.3, 0.9]]) {
          reachOut();
          c.setAnchors(['lHand', 'rHand', 'lFoot', 'rFoot']);
          run(0.1);
          held = spots();
          const hips = P('hips');
          let worst = 0;
          c.startLimbDrag('hips', null);
          run(2, i => { c.dragLimb(hips.clone().addScaledVector(local(...way), Math.min(1, i / 100)), null, 'hips'); worst = Math.max(worst, off(held)); });
          const stopped = P('hips'), state = c.limitState('hips'), label = interaction.jointLabel(c, 'hips');
          c.endLimbDrag();
          run(1);
          out.pulls.push({ worst, moved: stopped.distanceTo(hips), state, label, after: off(held), slip: stopped.distanceTo(P('hips')) });
        }
        // Downward dog: bent over, hands on the floor, hands + feet anchored, hips pulled up and back: arms and trunk
        // come into line, the hips stop there.
        {
          const turned = angle => c.root.quaternion.clone().setFromAxisAngle(local(1, 0, 0), angle);
          const move = (j, by, tilt) => {
            const from = P(j);
            c.startLimbDrag(j, turned(0));
            run(1.5, i => { const t = Math.min(1, i / 75); c.dragLimb(from.clone().addScaledVector(by, t), turned(tilt * t), j); });
            c.endLimbDrag();
          };
          c.setAnchors(null); c.setPose('stand', true); c.setAnchors(['lFoot', 'rFoot']); run(1.2);
          move('hips', local(0, -0.12, -0.15), 1.6);
          for (const [j, x] of [['lHand', 0.2], ['rHand', -0.2]]) move(j, c.root.position.clone().add(local(x, 0.06, 1.15)).sub(P(j)), -1.2);
          c.setAnchors(['lFoot', 'rFoot', 'lHand', 'rHand']);
          run(0.2);
          held = spots();
          const from = P('hips');
          let worst = 0;
          c.startLimbDrag('hips', turned(0));
          run(4, i => { c.dragLimb(from.clone().addScaledVector(local(0, 0.7, -0.9), Math.min(1, i / 200)), turned(0), 'hips'); worst = Math.max(worst, off(held)); });
          const line = ['l', 'r'].map(s => {
            const shoulder = c._jointWorld(`${s}UpperArm`, vec(0, 0, 0));
            return P(`${s}Hand`).sub(shoulder).angleTo(P('hips').sub(shoulder)) * 180 / Math.PI;
          });
          out.dog = { worst, up: P('hips').y - from.y, line: Math.min(...line), headBelow: P('hips').y - P('head').y };
          c.endLimbDrag();
          c.setPose('stand', true); reachOut(); c.setAnchors(['lHand', 'rHand', 'lFoot', 'rFoot']); run(0.1);
        }
        // Saved with the room and undone with the spots.
        const saved = c.serialize();
        out.saved = Object.keys(saved.spots ?? {}).sort();
        // Elbow, knee, head and chest hold a moved body too.
        out.single = {};
        for (const joint of ['rForearm', 'lShin', 'head', 'chest']) {
          c.endLimbDrag(); c.setPose('stand', true); c.setAnchors([joint]); run(1.2);
          held = spots();
          const hips = P('hips');
          drag('hips', local(0.1, -0.1, -0.5), 1.5);
          out.single[joint] = { off: off(held), moved: P('hips').distanceTo(hips) };
          c.endLimbDrag();
        }
        if (kind === 'rigged') {
          // Only fingertips: the hand can't be pulled off them.
          reachOut();
          c.setAnchors(['hips', 'rThumb', 'rIndex', 'rMiddle']);
          run(0.1);
          held = spots();
          out.tips = 0; run(4, () => { out.tips = Math.max(out.tips, off(held)); });
          const hand = P('rHand');
          drag('rHand', local(0, 0.4, 0));
          out.tipsPulled = off(held); out.tipsHand = P('rHand').distanceTo(hand);
          c.endLimbDrag();
        }
        // Keyframes: feet + hands anchored after keyframe 1 was added; the body moves in keyframe 2. They stay put while playing.
        interaction.animation('clear');
        reachOut();
        run(1);
        interaction.animation('add');
        c.setAnchors(['lFoot', 'rFoot', 'lHand', 'rHand']);
        run(0.1);
        held = spots();
        drag('hips', local(0.05, -0.3, -0.15)); c.endLimbDrag(); run(0.2);
        interaction.animation('add');
        out.frames = interaction.anim.frames.map(f => Object.keys(f.anchors ?? {}).length);
        interaction.animation('play');
        run(1); // the pose moves in
        const hipsAt = [];
        out.play = 0; run(5, () => { out.play = Math.max(out.play, off(held)); hipsAt.push(P('hips').y); });
        out.playHips = Math.max(...hipsAt) - Math.min(...hipsAt);
        interaction.animation('stop');
        run(1);
        interaction.animation('sel', 0);
        out.sel = 0; run(1.5, () => { out.sel = Math.max(out.sel, off(held)); });
        interaction.animation('clear');
        // Item track: wrist (and fingers) linked to the item stay on it while the body breathes.
        c.setAnchors(null); reachOut();
        interaction.setTrackItem('mug');
        c.setTrackWorld(c.root.matrixWorld.clone().setPosition(P('rHand').add(local(0, 0, 0.08))));
        run(0.1);
        for (const joint of ['rHand', ...tips]) interaction.toggleTrackLink(c, joint);
        const links = ['rHand', ...tips].map(j => [j, P(j)]);
        out.linked = 0; run(5, () => { out.linked = Math.max(out.linked, off(links)); });
        { const hips = P('hips'); drag('hips', local(0, 0, -1), 1.5); out.linkPulled = off(links.slice(0, 1)); out.linkHips = P('hips').distanceTo(hips); c.endLimbDrag(); }
        interaction.animation('clear');
        c.endLimbDrag(); c.setAnchors(null); c.setPose('stand', true); run(1.2);
        return out;
      }, kind);
      console.log(`    anchors (${kind}):`, JSON.stringify(r, (k, v) => typeof v === 'number' ? +v.toFixed(4) : v));
      assert.ok(r.breathFree > 0.004, 'a free hand moves with the breathing');
      assert.equal(r.pinned, kind === 'rigged' ? 4 : 2, 'hands (and fingertips) have their spots');
      assert.ok(r.breath < 0.002, `anchored hands don't move with the breathing (${r.breath.toFixed(4)} m)`);
      assert.ok(r.chest < 0.005 && r.chestMoved < 0.3 && r.chestState === 'limit', `anchored hands stop the chest (${r.chest.toFixed(4)})`);
      for (const pull of r.pulls) {
        assert.ok(pull.worst < 0.01 && pull.after < 0.006, `${kind}: hands and feet stay on their spots (${pull.worst.toFixed(4)}, ${pull.after.toFixed(4)})`);
        assert.ok(pull.moved < 0.7 && pull.state === 'limit' && /held by anchors/.test(pull.label), `${kind}: the hips stop (${pull.moved.toFixed(2)} m)`);
        assert.ok(pull.slip < 0.02, `${kind}: and stay there when let go (${pull.slip.toFixed(4)})`);
      }
      assert.ok(r.dog.worst < 0.01 && r.dog.up > 0.1 && r.dog.line > 140 && r.dog.headBelow > 0.1, `${kind}: downward dog (${JSON.stringify(r.dog)})`);
      assert.deepEqual(r.saved, ['lFoot', 'lHand', 'rFoot', 'rHand'], 'spots saved with the room');
      for (const [joint, v] of Object.entries(r.single)) assert.ok(v.off < 0.006 && v.moved < 0.52, `${kind}: anchored ${joint} holds (${v.off.toFixed(4)})`);
      if (kind === 'rigged') assert.ok(r.tips < 0.005 && r.tipsPulled < 0.02 && r.tipsHand < 0.25, `fingertips hold the hand (${r.tips.toFixed(4)}, ${r.tipsPulled.toFixed(4)}, hand ${r.tipsHand.toFixed(2)})`);
      assert.deepEqual(r.frames, [5, 4], 'keyframe 1 gets the anchors put on after it was added');
      assert.ok(r.play < 0.006 && r.playHips > 0.15, `${kind}: anchored hands and feet stay put while playing (${r.play.toFixed(4)}; hips ${r.playHips.toFixed(2)})`);
      assert.ok(r.sel < 0.006, `picking a keyframe brings its anchors (${r.sel.toFixed(4)})`);
      assert.ok(r.linked < 0.002, `${kind}: linked wrist / fingers don't drift on the item (${r.linked.toFixed(4)})`);
      assert.ok(r.linkPulled < 0.03 && r.linkHips < 0.95, `${kind}: a linked hand holds the hips back (${r.linkPulled.toFixed(3)}, ${r.linkHips.toFixed(2)})`);
      console.log(`  ✓ anchors (${kind}): hold through breathing, pulling and playing; the body stops; item links hold`);
    }
    {
      // Carrying an anchored companion moves the body, not the anchors; Free anchors lets go of all.
      const r = await page.evaluate(() => {
        const { companions, interaction, input } = window.mrHouse;
        const c = companions.selected, hand = input.hands.find(h => h.handedness === 'right') ?? input.hands[0];
        c.setAnchors(['lFoot', 'rFoot']);
        const fake = { companion: c, companionPoint: c.grabJointWorld('chest').clone(), companionDistance: 1, origin: c.grabJointWorld('chest').clone().add({ x: 0, y: 0, z: 1 }), direction: c.root.position.clone().set(0, 0, -1), controller: hand.controller, axes: { x: 0, y: 0 } };
        const { findItem, findGrabJoint } = interaction;
        interaction.findGrabJoint = () => null;
        interaction.startItemGrab = () => false;
        interaction.startGrab(fake);
        const out = { joint: interaction.grabs.get(fake)?.joint, status: interaction.status ?? '' };
        delete interaction.findGrabJoint; delete interaction.startItemGrab;
        c.endLimbDrag(); interaction.grabs.delete(fake);
        out.names = interaction.anchorNames();
        interaction.freeAnchors();
        out.left = [...c.anchors];
        return out;
      });
      assert.equal(r.joint, 'hips', 'grip on an anchored companion moves the body');
      assert.deepEqual(r.names, ['left foot', 'right foot']);
      assert.deepEqual(r.left, ['hips'], 'Free anchors');
      console.log('  ✓ anchored companion: grip moves the body only; Free anchors');
    }

    // ♪ in the headset: pick a sound already on the device, record one from the mic, or none.
    {
      const key = await page.evaluate(async () => {
        const { interaction, sounds, menu } = window.mrHouse;
        const first = interaction.savePose();
        const bytes = new Uint8Array(44 + 800);
        const v = new DataView(bytes.buffer);
        const str = (o, t) => [...t].forEach((c, i) => bytes[o + i] = c.charCodeAt(0));
        str(0, 'RIFF'); v.setUint32(4, 36 + 800, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
        v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true); str(36, 'data'); v.setUint32(40, 800, true);
        for (let i = 0; i < 800; i++) bytes[44 + i] = 128 + 60 * Math.sin(i / 3);
        await sounds.attach(first, new File([bytes], 'hello.wav', { type: 'audio/wav' }));
        const second = interaction.savePose();
        menu.open('poses', window.mrHouse.runtime.getViewerPosition().clone(), window.mrHouse.runtime.getViewerForward());
        return { first, second };
      });
      await step('Poses → ♪ → hello.wav (from another pose) gives this pose the sound', async () => {
        await page.evaluate(async () => { const { menu } = window.mrHouse; menu._handle('soundpick:open'); menu._handle('sound:hello.wav'); });
        // The sound is decoded before it's kept, so wait for the pose to have it (not a fixed time).
        await page.waitForFunction(k => window.mrHouse.customPoses.poses[k]?.sound === 'hello.wav', key.second, { timeout: 5000 }).catch(() => {});
        await wait(200);
      }, async s => {
        assert.match(s.status, /plays hello\.wav/);
        assert.equal(await page.evaluate(k => window.mrHouse.customPoses.poses[k].sound, key.second), 'hello.wav');
      });
      await step('♪ → ● Record, ■ Stop: the mic recording becomes the sound', async () => {
        await page.evaluate(() => { const { menu } = window.mrHouse; menu._handle('soundpick:open'); menu._handle('record'); });
        await page.waitForFunction(() => window.mrHouse.sounds.recording, null, { timeout: 5000 });
        await wait(1200);
        await page.evaluate(() => window.mrHouse.menu._handle('record'));
        await page.waitForFunction(k => /^Recording /.test(window.mrHouse.customPoses.poses[k].sound ?? ''), key.second, { timeout: 5000 });
        await page.waitForFunction(() => !window.mrHouse.sounds.recording, null, { timeout: 5000 });
        await wait(300);
      }, async s => assert.match(s.status, /Recorded/));
      await step('♪ → No sound', async () => {
        await page.evaluate(async () => { const { menu } = window.mrHouse; menu._handle('soundpick:open'); menu._handle('sound:-'); await new Promise(r => setTimeout(r, 200)); });
      }, async () => assert.equal(await page.evaluate(k => window.mrHouse.customPoses.poses[k].sound ?? null, key.second), null));
      await page.evaluate(k => { const { interaction, menu } = window.mrHouse; for (const key of [k.second, k.first]) { interaction.setPose(key); interaction.deletePose(); } menu.close(); interaction.setPose('stand'); }, key);
      console.log('  ✓ ♪ in the headset: pick an existing sound, record from the mic, none');
    }

    // Seated poses: updating one with legs placed by hand keeps the legs; keyframes without leg angles still sit.
    {
      const thighBend = () => page.evaluate(() => {
        const q = window.mrHouse.companions.selected.joints.lThigh.quaternion;
        return 2 * Math.acos(Math.min(1, Math.abs(q.w))) * 180 / Math.PI;
      });
      await page.evaluate(() => { const { interaction, companions } = window.mrHouse; interaction.setPose('sit'); companions.selected.setPose('sit', true); });
      await wait(400);
      const sitBend = await thighBend();
      assert.ok(sitBend > 45, `sitting thighs bent (${sitBend.toFixed(0)}°)`);
      // Place a foot by hand, save, then move an arm and Update ★.
      const key = await page.evaluate(async () => {
        const { interaction, companions } = window.mrHouse;
        const c = companions.selected;
        c.startLimbDrag('rFoot');
        c.dragLimb(c.grabJointWorld('rFoot').add(new c.root.position.constructor(0, 0.05, 0.05)), null, 'rFoot');
        await new Promise(r => setTimeout(r, 300));
        c.endLimbDrag('rFoot');
        return interaction.savePose();
      });
      assert.ok(await page.evaluate(k => { const p = window.mrHouse.customPoses.poses[k]; return p.fixedLegs && !!p.joints.lThigh; }, key), 'saved with the legs as placed');
      await page.evaluate(async () => {
        const { interaction, companions } = window.mrHouse;
        const c = companions.selected;
        c.startLimbDrag('rHand');
        c.dragLimb(c.grabJointWorld('rHand').add(new c.root.position.constructor(0, 0.2, 0.1)), null, 'rHand');
        await new Promise(r => setTimeout(r, 300));
        c.endLimbDrag('rHand');
        interaction.updatePose();
      });
      assert.ok(await page.evaluate(k => !!window.mrHouse.customPoses.poses[k].joints.lThigh, key), 'Update ★ after moving an arm keeps the leg angles');
      await wait(400);
      assert.ok(await thighBend() > 45, 'still sitting after the update');
      // An animation with one keyframe of placed legs and one without: the one without still sits.
      await page.evaluate(k => {
        const { interaction, customPoses } = window.mrHouse;
        const p = customPoses.poses[k];
        const { lThigh, lShin, lFoot, rThigh, rShin, rFoot, ...arms } = p.joints;
        interaction.anim = { frames: [{ ...p, joints: arms, blend: 0.8, hold: 0.4 }, { ...p, blend: 0.8, hold: 0.4 }], index: 0, playing: false };
        interaction.animation('sel', 0);
      }, key);
      await wait(500);
      assert.ok(await thighBend() > 45, 'a keyframe without leg angles in a fixed-legs animation still sits');
      await page.evaluate(() => { window.mrHouse.interaction.animation('clear'); window.mrHouse.interaction.deletePose(); window.mrHouse.interaction.setPose('stand'); });
      console.log('  ✓ seated: Update ★ keeps placed legs, keyframes without legs still sit');
    }

    // My items: add a file on the 2D page, then hold it; the wireframe companion holds things too.
    await page.evaluate(() => window.mrHouse.runtime.exitAR());
    await page.waitForFunction(() => !window.mrHouse.runtime.presenting);
    await page.evaluate(() => { document.querySelector('#my-items-section').open = true; });
    await page.setInputFiles('#item-file', { name: 'prop_lamp.glb', mimeType: 'application/octet-stream', buffer: Buffer.from(glb) });
    await page.evaluate(() => { document.querySelector('#status').textContent = ''; });
    await page.click('#add-item');
    await page.waitForFunction(() => /^Added "|^Couldn't/.test(document.querySelector('#status').textContent), null, { timeout: 20000 });
    assert.match((await state()).status, /^Added "prop_lamp"/);
    assert.equal(await page.locator('#my-items .my-item').count(), 1, 'listed under My items');
    const upId = await page.evaluate(() => window.mrHouse.items.uploads[0].id);
    await page.evaluate(id => { window.mrHouse.interaction.setPose('stand'); window.mrHouse.interaction.setItem('rHand', id); }, upId);
    await loaded('rHand');
    const size = await page.evaluate(() => {
      const g = window.mrHouse.companions.selected.itemRig.objectAt('rHand');
      return g.children[0].userData.size;
    });
    assert.ok(size && size[1] > 0.5 && size[1] < 3, `uploaded item kept in metres (${size?.map(v => v.toFixed(2))})`);
    await page.evaluate(() => { const { companions, interaction } = window.mrHouse; companions.select(companions.items.find(c => !c.model)); interaction.setItem('rHand', 'umbrella'); });
    await loaded('rHand');
    console.log('  ✓ My items: uploaded file held (metres kept); wireframe companion holds the umbrella');

    // Item colours (Items tab swatches): the umbrella's canopy repaints, other parts stay; a held phone's screen stays;
    // an uploaded item is tinted; kept in storage; Own puts it back.
    const col = await page.evaluate(async upId => {
      const { interaction, items, companions } = window.mrHouse;
      const menu = interaction.menu;
      const c = companions.selected;
      menu.tab = 'items'; menu.itemSpot = 'rHand'; menu.redraw();
      const swatches = menu.buttons.filter(b => b.id.startsWith('itemcolor:umbrella:')).length;
      const parts = () => { const list = []; c.itemRig.objectAt('rHand').traverse(n => { if (n.isMesh) list.push({ paint: !!n.material.userData.paint, hex: n.material.color.getHexString() }); }); return list; };
      const before = parts();
      menu._handle('itemcolor:umbrella:5'); // blue
      const after = parts();
      const saved = JSON.parse(localStorage.getItem('mr-house:itemColors') ?? '{}').umbrella;
      menu._handle('itemcolor:umbrella:own');
      const back = parts();
      // Uploaded item on the other companion: tinted, texture kept (colour multiplied).
      const other = companions.items.find(x => x.itemRig?.objectAt('rHand') && x !== c);
      let tinted = null;
      if (other) {
        items.setColor(upId, '#ff0000');
        const hexes = []; other.itemRig.objectAt('rHand').traverse(n => { if (n.isMesh) hexes.push(n.material.color.getHexString()); });
        tinted = hexes.every(h => h.slice(2) === '0000');
        items.setColor(upId, null);
      }
      return { swatches, before, after, saved, back, tinted };
    }, upId);
    assert.equal(col.swatches, 11, 'ten swatches + Own for the held item');
    assert.ok(col.after.filter(p => p.paint).every(p => p.hex === '3b82f6') && col.after.filter(p => p.paint).length === 1, `canopy blue (${JSON.stringify(col.after)})`);
    assert.deepEqual(col.after.filter(p => !p.paint), col.before.filter(p => !p.paint), 'grip, shaft and tip keep their colours');
    assert.equal(col.saved, '#3b82f6', 'colour kept in storage');
    assert.deepEqual(col.back, col.before, 'Own puts its colours back');
    assert.notEqual(col.tinted, false, 'uploaded item tinted');
    console.log('  ✓ item colours: swatches repaint the main part, tint uploads, saved, Own resets');

    // Item size (Items tab − / + / ×1): every copy scales about the grip point, 0.1–2, saved.
    const sz = await page.evaluate(() => {
      const { interaction, companions } = window.mrHouse;
      const menu = interaction.menu;
      const c = companions.selected;
      menu.tab = 'items'; menu.itemSpot = 'rHand'; menu.redraw();
      const buttons = ['-1', '1', 'own'].every(k => menu.buttons.some(b => b.id === `itemscale:umbrella:${k}`));
      const obj = () => c.itemRig.objectAt('rHand').children[0];
      const base = obj().scale.x, basePos = obj().position.toArray();
      menu._handle('itemscale:umbrella:-1');
      const smaller = obj().scale.x / base;
      for (let i = 0; i < 20; i++) menu._handle('itemscale:umbrella:-1');
      const min = window.mrHouse.items.scale('umbrella');
      for (let i = 0; i < 30; i++) menu._handle('itemscale:umbrella:1');
      const max = window.mrHouse.items.scale('umbrella');
      const baseLen = Math.hypot(...basePos);
      const posRatio = baseLen > 1e-6 ? obj().position.length() / baseLen : NaN;
      const saved = JSON.parse(localStorage.getItem('mr-house:itemScales') ?? '{}').umbrella;
      const picture = menu.canvas.toDataURL('image/png');
      menu._handle('itemscale:umbrella:own');
      const back = obj().scale.x / base;
      return { buttons, smaller, min, max, posRatio, saved, back, picture };
    });
    assert.ok(sz.buttons, 'size − / + / ×1 buttons for the held item');
    assert.ok(Math.abs(sz.smaller - 0.9) < 0.001, `one step smaller = ×0.9 (${sz.smaller})`);
    assert.equal(sz.min, 0.1, 'smallest ×0.1');
    assert.equal(sz.max, 2, 'biggest ×2');
    assert.ok(Number.isNaN(sz.posRatio) || Math.abs(sz.posRatio - 2) < 0.01, `grip offset scales too (${sz.posRatio})`);
    assert.equal(sz.saved, 2, 'size kept in storage');
    assert.ok(Math.abs(sz.back - 1) < 1e-6, '×1 puts it back');
    if (process.env.MENU_SHOT) (await import('node:fs')).writeFileSync(process.env.MENU_SHOT, Buffer.from(sz.picture.split(',')[1], 'base64'));
    console.log('  ✓ item size: − / + steps ×0.1–×2 about the grip, saved, ×1 resets');
  }

  // My models with the Name left blank: the name inside the file (VRM meta), else the file name.
  {
    const withVrmName = (bytes, name) => {
      const buf = Buffer.from(bytes);
      const jsonLength = buf.readUInt32LE(12);
      const json = JSON.parse(buf.subarray(20, 20 + jsonLength).toString('utf8'));
      json.extensions = { ...json.extensions, VRMC_vrm: { specVersion: '1.0', meta: { name } } };
      let text = JSON.stringify(json);
      while (Buffer.byteLength(text) % 4) text += ' ';
      const chunk = Buffer.from(text);
      const rest = buf.subarray(20 + jsonLength);
      const head = Buffer.alloc(20);
      head.write('glTF', 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(20 + chunk.length + rest.length, 8);
      head.writeUInt32LE(chunk.length, 12); head.write('JSON', 16);
      return Buffer.concat([head, chunk, rest]);
    };
    const addBlank = async (name, buffer) => {
      await page.fill('#model-name', '');
      await page.setInputFiles('#model-file', { name, mimeType: 'application/octet-stream', buffer });
      await page.evaluate(() => { document.querySelector('#status').textContent = ''; });
      await page.click('#add-model');
      await page.waitForFunction(() => /^Added "/.test(document.querySelector('#status').textContent), null, { timeout: 20000 });
      return page.evaluate(() => document.querySelector('#status').textContent.match(/^Added "(.*?)"/)[1]);
    };
    assert.equal(await addBlank('char_export_v2.vrm', withVrmName(glb, 'Mika')), 'Mika', 'blank name → the VRM\'s own name');
    assert.equal(await addBlank('plain_figure.glb', Buffer.from(glb)), 'plain_figure', 'no name inside → the file name');
    console.log('  ✓ My models: blank name uses the model\'s own name, else the file name');

    // Parts view: what the import made of each part, corrected by hand and saved with the model.
    const propsGlb = Buffer.from(await clothedModel({ props: true }));
    assert.equal(await addBlank('swordsman.glb', propsGlb), 'swordsman');
    await page.waitForFunction(() => [...window.mrHouse.myRecords.values()].some(r => r.name === 'swordsman'));
    const id = await page.evaluate(() => [...window.mrHouse.myRecords.keys()].find(k => window.mrHouse.myRecords.get(k).name === 'swordsman'));
    const garments = () => page.evaluate(id => window.mrHouse.library.get(id).garments.map(g => g.label), id);
    assert.ok((await garments()).includes('Sword'), `a mesh fixed to a hand bone is found as a prop (${await garments()})`);
    assert.ok(!(await garments()).includes('Buckle'), 'the buckle (no clothes name) is body at first');
    await page.evaluate(id => window.mrHouse.openParts(id), id);
    await page.waitForSelector('#parts-view:not([hidden]) .part-row');
    const rowKey = name => page.evaluate(n => window.mrHouse.partsView.parts.find(p => p.name === n)?.key, name);
    const sword = await rowKey('Sword'), buckle = await rowKey('Buckle'), tops = await rowKey('N00_002_01_Tops_01_CLOTH'), body = await rowKey('N00_000_00_Body_00_SKIN');
    const info = await page.evaluate(k => { const p = window.mrHouse.partsView.parts.find(x => x.key === k); return { rigid: p.rigid, bone: p.bone }; }, sword);
    assert.deepEqual(info, { rigid: true, bone: 'RightHand' }, 'the sword is fixed to the right hand bone');
    assert.equal(await page.evaluate(k => window.mrHouse.partsView.parts.find(x => x.key === k).bone, buckle), 'Hips', 'the buckle is moved by the hips');
    // Tap the body on the model: it is picked and shows orange.
    const at = await page.evaluate(k => window.mrHouse.partsView.partScreen(k), body);
    const picked = await page.evaluate(([x, y]) => window.mrHouse.partsView.pickAt(x, y), at);
    assert.ok(picked, 'tapping the model picks a part');
    await page.click(`#parts-list .part-row[data-key="${buckle}"] .part-pick`);
    assert.equal(await page.evaluate(() => window.mrHouse.partsView.selected), buckle);
    assert.ok(await page.evaluate(k => { const v = window.mrHouse.partsView; const p = v.parts.find(x => x.key === k); return v.nodes[p.node].material === v.highlight; }, buckle), 'picked part drawn orange');
    assert.match(await page.textContent('#parts-detail'), /moved mostly by Hips/);
    // Buckle → its own group; tops → hidden; sword stays a prop group.
    await page.click('#parts-own');
    await page.selectOption(`#parts-list .part-row[data-key="${tops}"] select`, 'hidden');
    assert.match(await page.textContent('#parts-summary'), /1 hidden/);
    await page.click('#parts-save');
    await page.waitForFunction(() => /Parts of "swordsman" saved/.test(document.querySelector('#status').textContent), null, { timeout: 20000 });
    assert.ok(await page.evaluate(() => document.querySelector('#parts-view').hidden), 'view closed');
    await page.waitForFunction(id => window.mrHouse.myRecords.get(id)?.parts, id);
    const saved = await page.evaluate(id => { const pkg = window.mrHouse.library.get(id); return { tagged: pkg.partsTagged, labels: pkg.garments.map(g => g.label), parts: window.mrHouse.myRecords.get(id).parts }; }, id);
    assert.ok(saved.tagged && saved.parts?.groups, 'tags saved with the model');
    assert.ok(saved.labels.includes('Buckle') && saved.labels.includes('Sword') && !saved.labels.includes('Tops'), `groups after save: ${saved.labels}`);
    const topsShown = await page.evaluate(id => { const c = window.mrHouse.companions.items.find(c => c.packageId === id); return c?.model.getObjectByName('N00_002_01_Tops_01_CLOTH')?.visible; }, id);
    assert.equal(topsShown, false, 'a part tagged hidden never shows');
    // Automatic puts the import's tags back (and drops the saved ones).
    await page.evaluate(id => window.mrHouse.openParts(id), id);
    await page.click('#parts-auto');
    await page.click('#parts-save');
    await page.waitForFunction(() => /back to the parts the import found/.test(document.querySelector('#status').textContent), null, { timeout: 20000 });
    await page.waitForFunction(id => window.mrHouse.myRecords.get(id) && !window.mrHouse.myRecords.get(id).parts, id);
    assert.ok(!(await page.evaluate(id => window.mrHouse.library.get(id).partsTagged, id)), 'automatic = no saved tags');
    console.log('  ✓ Parts view: prop on a bone found, parts picked on the model, retagged (group / hidden), saved, back to automatic');
  }
  // Offline + install (src/core/Offline.js, dist/sw.js): a fresh browser saves the build, opens with no
  // connection, then a new build shows "Update ready" and Reload now switches to it.
  {
    const swPath = new URL('../dist/sw.js', import.meta.url);
    const swText = readFileSync(swPath, 'utf8');
    const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
    const off = await context.newPage();
    const offErrors = [];
    off.on('pageerror', error => offErrors.push(error.message));
    try {
      await off.goto(url);
      await off.waitForFunction(() => window.mrHouse?.offline.state === 'ready' && navigator.serviceWorker.controller, null, { timeout: 30000 });
      assert.match(await off.textContent('#offline-state'), /works offline/);
      const manifest = await off.evaluate(async () => { const href = document.querySelector('link[rel=manifest]').href; return (await fetch(href)).json(); });
      assert.equal(manifest.short_name, 'MR House');
      assert.equal(manifest.display, 'standalone');
      const files = await off.evaluate(async () => (await caches.keys()).length && (await (await caches.open((await caches.keys())[0])).keys()).length);
      assert.ok(files >= 15, `build saved for offline (${files} files)`);
      await context.setOffline(true);
      await off.reload();
      await off.waitForFunction(() => window.mrHouse?.companions.items.length >= 1 && window.mrHouse.library.get('wire-scout'), null, { timeout: 30000 });
      assert.match(await off.textContent('#version'), /^v\d+\.\d+\.\d+/);
      console.log('  ✓ offline: build saved, app opens with no connection (companions, registry, poses)');
      await context.setOffline(false);
      writeFileSync(swPath, swText.replace(/const VERSION = "[^"]+";/, 'const VERSION = "99.0.0";'));
      await off.evaluate(() => window.mrHouse.offline.check());
      await off.waitForSelector('#update-bar:not([hidden])', { timeout: 30000 });
      assert.match(await off.textContent('#update-text'), /Update ready: v99\.0\.0/);
      await Promise.all([off.waitForEvent('load', { timeout: 30000 }), off.click('#update-apply')]);
      await off.waitForFunction(() => window.mrHouse?.offline.state === 'ready', null, { timeout: 30000 });
      const running = await off.evaluate(() => new Promise(resolve => {
        const channel = new MessageChannel();
        channel.port1.onmessage = event => resolve(event.data.version);
        navigator.serviceWorker.controller.postMessage('version', [channel.port2]);
      }));
      assert.equal(running, '99.0.0', 'Reload now switched to the new build');
      assert.ok(await off.evaluate(() => document.querySelector('#update-bar').hidden), 'bar gone after the switch');
      assert.equal((await off.evaluate(() => caches.keys())).length, 1, 'old build removed');
      assert.deepEqual(offErrors, [], 'no page errors offline');
      console.log('  ✓ update: new build found, "Update ready" bar, Reload now switches, old copy removed');
    } finally {
      writeFileSync(swPath, swText);
      await context.close();
    }
  }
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
