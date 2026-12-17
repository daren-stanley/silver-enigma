# MR House companions

WebXR mixed-reality companion app for Meta Quest 3S, served from GitHub Pages
(`https://daren-stanley.github.io/silver-enigma/`). Wireframe or rigged .glb / .vrm / .fbx / MMD
humanoid companions that sit on the sofa / stand by the window, turn their head
to follow the user, and are posed, moved and dressed with Touch controllers.
Issue #1 is the brief. PRs #2–#5 are merged (see "State" below).

For a work session (feedback → change → test → PR → deploy) use the
`mr-house` skill in `.claude/skills/mr-house/SKILL.md`.

## Stack
- Three.js **0.170.0 pinned**, Vite 7 (`base: './'`), plain ES modules, no framework.
- Runtime data lives in `public/` (companions, poses, accessories) — it is fetched,
  not imported, so new packages need no code changes.
- Deploy: push/merge to `main` → `.github/workflows/deploy.yml` → Pages.

## Map
- `src/main.js` wiring + side panel + My models; `window.mrHouse` exposes everything (tests use it).
- `src/core/` Runtime (renderer, `enterAR`), DesktopPreview (mock room, orbit, click-to-place).
- `src/input/XRInput.js` gamepad polling + edge detection, hit-test, UI ray hits.
- `src/interaction/Interaction.js` all controller actions (`press`, place, grab, poses, style).
- `src/companions/` CompanionLibrary (registry + `addLocal` blob models), CompanionManager
  (instances, layout save/restore), `types/` WireframeHumanoid (pose/IK/look-at, slots, outfit),
  GlbHumanoid (retargets wireframe driver onto model bones), boneMap (auto bone detection).
- `src/accessories/` AccessoryLibrary + procedural ribbons. `src/ui/` CanvasPanel, WristHud, FloatingMenu, RigView.
- `src/companions/jointLimits.js` joint range-of-movement limits (defaults, swing-twist clamp, JointLimits store).
- `src/persistence/` StorageManager (localStorage `mr-house:`), LocalModelStore (IndexedDB).
- `public/companions/registry.json` + one folder per companion; `_glb-template/` to copy.
- `tools/inspect-model.mjs`, `tools/make-outfit-mask.mjs`; `tests/xr-controls.mjs`.
- User docs: `docs/ADDING-COMPANIONS.md` (keep it updated when features change).

## Hard rules
- Quest: no DOM overlay in MR → in-headset feedback goes on 3D canvas panels.
  Keep `requiredFeatures: ['local-floor']` only; everything else optional.
- Controller buttons via gamepad polling (xr-standard: 0 trigger, 1 grip, 3 stick,
  4 A/X, 5 B/Y; axes 2/3). select/squeeze events only for gamepad-less hands.
- Pose Euler order YXZ, degrees. Keep `public/companions/poses/humanoid.json` compact-formatted.
- **Never commit the user's character models** (e.g. the Chizuru .glb, CC-BY-NC-SA + character IP).
  They load privately on the headset via "My models" (IndexedDB). Only original/procedural assets in repo.
- Run `npm run test:xr` before every PR; extend it for new controls.
- Ship by PR and **merge it yourself** once build + test:xr pass (squash; branches stay); Daren
  doesn't need to merge. Leave it open only if tests fail.
- **Bump `version` in package.json every PR** (shown with build time + commit on the page and wrist HUD
  via `__APP_VERSION__` / `__APP_BUILD__` defined in vite.config.js) so the user can spot a cached build.

## State (2026-12)
- Done: wireframe companions (wire-friend, wire-scout), fixed controls, GLB retargeting,
  ribbons (back-bow, twin-bows, headband), outfit zones top/skirt/socks with fixed swatches,
  wrist HUD → floating menu (poses / accessories / outfit), My models (private .glb + mask).
- Fixed (PR #7): glTF BLEND materials load with depthWrite off, so layered character
  meshes (Chizuru: skin through clothes, sclera over iris, mouth interior over lips)
  rendered as scattered triangles. `fixLayeredBlending` in GlbHumanoid turns depth
  writes on + alphaTest 0.02; manifest `"depthFix": false` opts out.
- .vrm support (VRM 0.x/1.0): bones from the VRM humanoid table (`vrmJointNodes` in boneMap),
  licence via `vrmMeta` (inspect-model). Outfit zones can be whole materials (`"materials": [...]`);
  models without an outfit get Top/Bottom/Shoes from VRoid garment material names (`garmentZones`).
  Tested with a procedural .vrm only; no real VRoid file tested yet.
- Bone mapping form (My models): preload throws `code: 'bones'` with bone names + guesses;
  main.js `showBoneForm` saves `record.bones` (→ manifest.bones); "Bones…" remaps a saved model.
  boneMap also reads MMD Japanese names and finds hips/spine from the legs/neck fork.
  3D picker in the form: `src/ui/BonePicker.js` (own canvas; ghost model via overrideMaterial + bone
  dots on top; borrows `error.model` or `pkg.template` and restores it). `mrHouse.bonePicker` for tests.
- Limb grab: grip within 14 cm of a hand/foot (or ray hit within 10 cm) drags it with two-bone
  IK (`_solveLimb` in WireframeHumanoid, GLB scales reach via `_driverTarget`). Result kept in
  `_held` (saved in layout as `held`), cleared by setPose. Tested in test:xr (wireframe).
- FBX (7.x) via My models / manifest: FBXLoader in `types/modelFiles.js` (all formats + zips live
  there: `sniffModel`, `listZipModels`, `loadModelFile`). GlbHumanoid stands Z-up models up
  (hips→head) and `plausibleHeight` reads cm/mm sizes. Tested with three's Mixamo "Samba Dancing"
  sample (local only).
- MMD (.pmx/.pmd, or the .zip with textures) via My models: `types/modelFiles.js` (fflate unzip, file names
  decoded as UTF-8/Shift-JIS/GBK/Big5, MMDLoader from three 0.170 (deprecated upstream; fine while
  pinned), ×0.08 to metres). GlbHumanoid.preload sniffs bytes (`sniffModel`). boneMap prefers
  "D" leg bones. Garment zones also match 服/裙/腿 etc. Material lists (one mesh, many materials)
  supported in outfit code. Tested with the user's Keqing zip locally (NOT committed: miHoYo,
  no redistribution). No MMD physics, no morphs yet.
  Multi-model archives (any mix of formats): `listArchiveModels` + chooser (#mmd-choose); `record.entry` → manifest.entry.
- .7z / .rar (RAR4/5): `extractWith7zip` in modelFiles.js lazily imports `7z-wasm` (LGPL + unRAR
  restriction; wasm via `?url`, separate ~670 kB gz chunk). Fake `-p` so encrypted archives fail
  instead of prompting. Zip stays on fflate (name-encoding guessing). Tested with a .7z built from
  the Keqing files (local); no real .rar tested (can't create one here).
- XPS (XNALara .xps v2.x/3.x, header-less .mesh layout): `types/xps.js` parses bytes (parseXps, plain JS)
  and builds skinned meshes (bone rest positions are world-space → local). Mesh names "5_+Name_…": render
  group (alpha groups → transparent) and +/- = shown/hidden by default (alternate parts). Textures
  flipY false, first texture = diffuse. .blend in the same package is ignored. Tested with the user's
  Yoruichi package (local only, NOT committed: game rip).
- Clothes on/off (Clothes tab in the floating menu): `findGarments` in GlbHumanoid lists separate garment
  meshes (or, on one-mesh MMD models, materials) by name (VRoid `_CLOTH`, English/CJK words, XPS hidden
  alternates), merged by label, max 24; manifest `garments` overrides. Parts by template traversal index;
  per-companion material copies for MMD. `style.garments` keeps only changes from default (saved in layout).
  `toggleGarment` in Interaction. Tested in test:xr with `tests/fixtures/clothed-model.mjs` (procedural
  VRoid-style .glb). The user's "VRoid texture" .rar (F1 suit) was only a 2D illustration, not UV-mapped:
  not usable. Texture swapping not built.
- Pose by hand (PR #14): grab points = GRAB in WireframeHumanoid (hands/feet IK + controller twist,
  elbows/knees swing upper arm/thigh, head swings neck + twist, chest swings spine; chest is reach-only).
  Swing works from visible positions (`_jointWorld`, GLB overrides with model bones) so it fits rigged models.
  Interaction draws joint dots (white, yellow = grip target). "Save pose" (menu + side panel) → `capturePose()`
  → `src/companions/CustomPoses.js` (localStorage `mr-house:poses`), appended to every package's poses via
  `library.extraPoses`; ★ in the menu, Delete ★. Head grabbed → lookWeight 0. Tested in test:xr (wireframe + GLB elbow).
- PR #15 (feedback round): wrist HUD 768×700 with ◀▶ picker (`pick:±1`), Room / Joints / Exit MR
  (`runtime.exitAR`); `src/ui/CompanionTags.js` sprites (number when >1, yellow ▼ on selected).
  Floating menu tabs Room (select/addpkg/removecompanion), Poses, Animate, Extras, Outfit, Clothes.
  Hips grab (`GRAB.hips.move`) = body offset from anchor (`_offset` figure units, figure+model position;
  `_heldOffset` saved as layout `offset`, pose `offset`). Animations = pose with `frames`
  [{joints, offset, blend, hold}] (`_frameBlend`, eased slerp; `previewPose` for the draft in
  `Interaction.anim`). Breathing `_breathQ` on spine + GLB chest bone scale (children counter-scaled);
  blink `_blinkAmount` → wireframe eye squash / GLB morphs from `findBlinks` (VRM expression binds, then names).
  2D page: `#roster` character bar (cards with `Thumbnails.js` portraits; lit = in room) + room chips +
  selected bar; side panel = Enter MR + Add a new character. Edit dialog: rename (`names` in storage for
  built-ins, record.name for mine), Bones…, Replace file…, remove (built-ins hidden via `hidden`).
  Bone form: panel.wide + `#bone-stage` fills the view (BonePicker sizes to container, floor grid).
  All in test:xr (fixture face has an Fcl_EYE_Close morph). Not headset-tested.
- PR #16 (feedback round): full menu (FloatingMenu) now rides on the left grip in the wrist panel's place
  (`menu.update(presenting, input)`, `onWrist`, scale 0.6; HUD `covered`); floats only with hand tracking /
  desktop. HUD 768×800: Poses/Animate/Room, Extras/Outfit/Clothes, Hide/Show all/Joints, Hands/Sound/Exit.
  Hide: `companion.setHidden` (root invisible, out of hitTargets/tags/dots/sounds), `companions.setHidden`
  moves selection, layout `hidden`; 2D room chips have hide/show. Hand gestures: `input.handGestures`
  + `acceptsWorld(hand)` (off = gamepad-less hands only click panels), settings `hands`. Two-controller
  grabs: `_drags` Map per grab point, solved hips→chest→head→swings→IK; `dragLimb(p, q, end)`,
  `endLimbDrag(end)`. Edit saved animation: `animation('edit', key)` → `anim.editing`, save overwrites via
  `customPoses.update` (keeps label/sound), `saveas`. `updatePose` (★ overwrite), `renamePose`.
  In-MR keyboard: `menu.type(title, text, done)` (`key:*` ids). Pose sounds: `src/companions/PoseSounds.js`
  (IndexedDB store `sounds` in DB v2 via `SoundStore`, pose.sound = file name; PositionalAudio at the head;
  plays on pose set and each `poseCycle`); 2D "My poses & animations" (#my-poses: rename, ♪ Sound…, ✕♪,
  Delete). All in test:xr. Not headset-tested.
- Fine bones (also PR #16): `src/companions/types/fineBones.js`. `findFineBones(map)` at preload → `pkg.fine`
  (finger chains under each hand by name, else by position; jaw; eyes); `pkg.mouth` = mouth-open morphs
  (`findExpression`, generalised from blinks). `FineRig` (GlbHumanoid only) calibrates per-finger curl/spread
  axes in the hand frame (palm normal from finger row; palms down/inward at rest), applies after `_retarget`.
  Values `{ lIndex: [curl, spread], mouth: [open], eyes: [yaw, pitch] }`: pose/frame `fine`, `_heldFine`
  (layout `fine`, cleared by setPose), `fineValues()` blends keyframes. Grab: fingertip / chin / eye dot,
  `interaction.fine` (wrist Joints cycles on→fine→off; Hands tab toggle), reach 4.5 cm, selected companion only.
  Hands tab: side + `HAND_SHAPES`, mouth, eyes ahead. Fixture has VRoid fingers, eyes, Fcl_MTH_A. Not tested
  on a real model's fingers yet.
- PR #17 (feedback round): Quest Browser gives tracked hands a gamepad (pinch = button 0, gestures 4–9), so
  `hand.isHand` (source.hand / hand profile) now decides hands vs controllers (`isController` for wrist hosts);
  `acceptsWorld` = gestures on or not a hand; hands poll only button 0 (palm-up menu pinch used to fire X = add).
  test:xr uses IWER `primaryInputMode = 'hand'` (the old fake gamepad-less hand hid the bug). Second grip:
  `nearestGrabJoint`/`nearestFineJoint` skip joints in `_drags`; ray-on-companion carry refused while another
  controller holds one of its joints; joint dots show a yellow per controller. Sounds: section renamed "My poses,
  animations & sounds", auto-opens once poses exist, hints in menu/report (custom poses only). Blank name:
  `loadModelFile` returns `name` (VRM meta / MMD header / archive file name) → `pkg.modelName`; `record.autoName`;
  blank rename → `defaultName(pkg)` (built-ins: `pkg.originalName`, names entry removed).
- PR #18 (controls + anchors): trigger only places (no select / pose cycle; reticle shown through companions);
  left X/Y = `selectStep(±1)` (add/swap now only via Room tab), right A/B = poses. Anchors in WireframeHumanoid:
  `ANCHORABLE` hips/hands/feet, `anchors` Set (default hips; layout `anchors` when changed), `toggleAnchor`
  (Interaction: trigger while that controller grips a joint), `_pins` = world point+quat of anchored hands/feet
  captured at drag start (cleared when drags end / pose change), solved in `_solveDrags` after body drags.
  Hips un-anchored → `_pullBody` shifts `_offset` by a limb's over-reach (`_overReach`), pins pull it back.
  Blue halo meshes (`_halos`) round anchored joints. All in test:xr. Not headset-tested.
  Joints "all" mode (same PR): wrist Joints cycles on→fine→all→off (`interaction.all`, `setAllMode`). GlbHumanoid
  `findExtraBones` (cached `pkg.extraBones`): bones not driven (not mapped / fine, no mapped or fine descendant, not
  under a finger), skinning something (weights > 0.01), unique names → dot key `x:<bone>` at its first child; grip swings
  the bone (`_solveExtra`) → `_heldExtra` {name: quat} (layout/pose `extra`, frames slerped in `extraValues`,
  `_applyExtra` after FineRig, rest restored). Selected companion only, small purple dots within 30 cm. Fixture has a
  3-bone ponytail. In test:xr. Not tested on a real model.
- PR #19 (v0.3.0, feedback round): version + build time on the page (`#version`) and HUD top right.
  Animations kept `extra` out of keyframes (`_animationPose` / edit): fixed. Poses/animations with `extra`
  are saved `only: <packageId>` (`Interaction._ownedBy`); `CustomPoses.fits/applyTo` filter per package,
  `setOnly`; menu Poses "For: …" (`togglePoseOwner`), 2D My poses `.pose-owner` select (`setPoseOwner`), ● marks them.
  Pink dots: `findSkippedBones` (GlbHumanoid; `pkg.skippedBones`) = every named, uniquely named bone that isn't
  a body bone or a purple one; dot = `{ bone, point }` in bone space (purple: child position; pink: half way to a
  child, or 0.3× past a tip); `skippedGrabJoints`, `isSkippedJoint`, `_solveExtra` aims any point on the bone.
  Clusters: `Interaction.clusterAt(hand)` (fine/all dots within reach, nearest first, + nearest body joint in All),
  stick up/down edge (`hand.stickY`) → `stepCluster` sets `hand.pickJoint`; stick turning ignores mostly-vertical.
  Lazy My models: `library.pending` (addPending / loadPending / unload); start loads only layout + `autoload`
  (storage) ids; `pkg.loadMs` → storage `loadTimes`; greyed `.card.unloaded`, Room tab lists pending, edit
  dialog: Load when the app opens / Unload. All in test:xr. Not headset-tested.
- PR #20 (v0.4.0, items): `src/items/ItemLibrary.js` (built-ins phone/mug/cup/book/umbrella built in code; uploads in IndexedDB
  store `items` (DB v3, `ItemStore`) loaded with `loadModelFile`, so every character format; `normalise` = metres (cm/mm ÷), centred;
  `GRIPS` finger shapes per item) and `src/items/ItemRig.js` (`SPOTS` = body joints, hands palm-framed (item +Y along the thumb, +Z out of
  the palm), others figure-framed; `x:<bone>` = GLB purple/pink bones via `boneNode`/`itemBoneNames`; GLB anchors `itemAnchor(joint)` =
  `_anchors['item:joint']`). Companion `items` {spot: {id, at, turn}} (at = metres for 1.65 m person, turn = YXZ deg), `_itemsByHand`;
  `currentItems()` = animation keyframe's items (switch at t ≥ 0.5) unless changed by hand; a pose/frame with `items` sets them, one
  without keeps them; capturePose always writes `items`. Hands holding an item default their fingers to its grip (`fineValues`).
  Interaction: `setItem`, `clearItems`, grip on an item (`startItemGrab`, box within 4 cm, beats joints unless a joint is nearer) nudges
  it; release `_dropItem` → nearest spot/bone on any companion within 15 cm (must beat its own spot by 5 cm) moves / swaps / hands over,
  too far (> 30 cm from its spot) reverts. Poses with an `x:` item are `only` this character. Menu tab Items (8 tabs now, `TAB_W`);
  2D "My items" (#my-items: rename, grip, delete). Layout `items` + `itemsHand`; swap carries items. All in test:xr. Not headset-tested.
- PR #21 (v0.5.0, feedback round): edit mode = `interaction.editing` (menu open on Poses/Animate/Hands/Items, `EDIT_TABS`;
  `interaction.menu`): left X = `undo()`, Y = `cycleJoints()`, left trigger = `anchorSelected()` (gripped joint, else
  `lastJoint`); menu shows the hint top right. Buttons other than trigger/grip now work with the ray on a menu. Undo:
  `_remember()` before every joint / item / carry / anchor / room change = `companion.snapshot()` for all + room items;
  `restoreSnapshot` puts back held/offset/fine/extra/items/anchors/place and the pose (preview) if a drop changed it;
  `clearUndo` on pose changes. Seated bug: `capturePose` dropped leg angles when the base pose had `fixedLegs`
  (legs then straight down); now kept, and seated poses / keyframes without leg angles re-fit to the seat even when
  `fixedLegs` (`hasLegs`). Items gripped only by the middle dot (`ItemRig.handleWorld`, orange dots, joint nearer wins).
  Room items: `src/items/RoomItems.js` (storage `roomItems`, world matrix, real size), Items tab spot "Room" (add / Empty
  clears), grab `{ room: index }`, `_dropRoomItem` onto the nearest spot, companion items let go far from bones go to
  the room. WristHud hidden when no controller (`isController`) is tracked. All in test:xr. Not headset-tested.
  Anchors: no logic bug found; likely cause was the trigger pull moving the gripped joint.
- PR #22 (v0.6.0, feedback): anchors "didn't work" because `_solvePins` ran before limb swings, so moving the elbow / knee
  of an anchored hand / foot dragged it away. Now `_pinnedLimbOf(mid)` → `_solvePin(end, poleWorld)` (IK to the pin with the
  elbow / knee bent towards the controller; `_solveLimb(end, target, poleWorld)`). Left trigger anchors `_highlighted()`
  (yellow dot: a controller next to a joint, or the right ray on one; menu open or not), else in edit mode `lastJoint`;
  with nothing highlighted outside edit mode it still places. XRInput: a controller's ray ignores panels riding on it.
  ♪ in the headset: Poses tab `soundpick:open` → `_soundPicker` (● Record = `sounds.startRecording` MediaRecorder
  ≤15 s → `Recording hh-mm-ss.webm` attached; existing sounds by name `sounds.library()` / `attachByName`; No sound).
  `interaction.sounds`, `setPoseSound`, `recordPoseSound`. test:xr launches Chromium with a fake mic. Not headset-tested
  (Quest Browser mic permission inside an immersive session is unverified).
- PR #23 (v0.7.0, feedback): `ANCHORABLE` = every GRAB joint. Pins for chest/head (`_swingNow` spine / neck + head world
  quat), elbows/knees (upper arm / thigh swings to the pin; a dragged hand/foot with its mid pinned swings the forearm/shin
  round it). Knee "snap back" bug: pins re-solved with the default pole while another drag was held → `_solvePin` now uses
  `_currentPole(end)` (current elbow/knee). Hips free + knee of a pinned foot dragged → `_pullBodyByMid` (body follows,
  `_pinsPullBack`), so knee-down kneels. Pose sounds only in MR (`sounds.active = () => runtime.presenting`, stopped on
  session end). Name tags over yellow / held dots (`Interaction._drawLabels`, `jointLabel` = label · model bone name,
  "(anchored)"; `interaction.jointLabels` for tests). All in test:xr. Not headset-tested.
- PR #24 (v0.7.1): purple / pink dots hide when everything their bone (and bones below) skins is hidden: `_boneParts()`
  (per skinned mesh, or per material group on many-material meshes) + `_dotShown(key)` (cache cleared in `_applyGarment`;
  tips with no skin go with the nearest skinning ancestor). Filters extra/skippedGrabJoints and nearbyExtraJoints. Fixture has a
  skirt flap (J_Sec_Skirt1/2_01, Bottoms_02 mesh). In test:xr. Not headset-tested.
- PR #25 (v0.8.0, keyframe ghosts): `src/ui/GhostSkeletons.js` (scene child, not in `markers`) draws stick figures
  (dots + thin cylinders, GRAB points hips/chest/head/elbows/hands/knees/feet) for `Interaction.ghostFrames()`: after `add`
  (`anim.adding`) the frame just added (pink, 'prev'); with a frame picked (`sel`/`edit`/`del` clear `adding`) the one before
  (pink) and after (green). `interaction.ghosts` 'both'/'prev'/'off' (`animation('ghosts')`, Animate-tab button next to Delete
  keyframe). Points from `companion.sampleJoints(pose)` (root space; applies the pose for a moment, then restores every node's
  position/quaternion under root; GlbHumanoid `_afterSample` = `_retarget`), cached per frame object (`_ghostCache`, new object
  on Update). Hidden while playing. MR only (interaction.update). In test:xr (wireframe + GLB). Not headset-tested.
- PR #26 (v0.8.1, bone groups): `src/companions/types/boneGroups.js` `groupBones(names)` = first meaningful token of each
  bone name (camelCase / separators / digits split; NOISE tokens (J, Sec, Adj, L/R…) and a leading token shared by ≥70% skipped;
  ADJ words (Upper, Front…) take the next token; finger words → Fingers; CJK keeps the word minus 左/右). GlbHumanoid `_dotGroups`
  (dot key → group), fine dots via `fineGroup` (mouth/eyes → Face, rest Fingers). Companion `hiddenGroups` Set (layout `boneGroupsOff`),
  `_dotShown` / `nearbyFineJoints` / `shownFineJoints` skip hidden groups, `groupableJoints` (ignores hidden groups, not clothes).
  Interaction `boneGroupList()` ({name, near, total, hidden, heat}; near = dots within EXTRA_SHOW of a world controller; heat halves
  every 3 s so the order holds while the hand goes to the menu) and `toggleBoneGroup(name|'all')`. Menu tab **Bones** (9 tabs; in
  EDIT_TABS): 4×5 buttons, order frozen while hovered, hidden ones always listed, `_refreshBones` every 0.3 s; Show all; Joints: All.
  In test:xr. Not headset-tested.
- PR #27 (v0.9.0, joint limits = rig plan step 2): `src/companions/jointLimits.js`: limits per driver joint (LIMITED: all but hips) as
  swing-twist degrees `{ x: [min,max], z, y }` (x/z swing about the joint's X/Z = pose-file Euler signs for small angles, y = twist about the
  bone; `decompose` / `compose`), swing clamped inside a per-quadrant ellipse (`clampAngles`, nearest point). `DEFAULT_LIMITS` (left side,
  right = `mirror`). Soft: `limitRotation` gives SOFT 8° of give, asked > BREAK 30° past → breaks through. `JointLimits` store (storage
  `limits` {packageId: {joint: {axis: [min,max]}}} over manifest `limits` over defaults; `version` bumps on change; export/import JSON
  `type: 'mr-house-limits'`). WireframeHumanoid: static `limitSource` / `limitsOn` (settings `limits`); `_hold` → `_limit` during drags,
  `_forced` (layout `limitsFree`, cleared by setPose/previewPose), `_limitHits` per drag frame, `limitState(end)` 'limit'/'free'.
  **Hinge IK**: `_solveLimb` → `_hingeLimb(end, upper, lower, bendDir)` (elbow/knee pure X rotation, `LIMBS.flex` -1 arms / +1 legs;
  shoulder/hip twist aims it); mid-pinned hand/foot drags and both-pinned pins use `_hingeTo`. Blends: `_blendPaths(a, b)` per joint
  'short'/'long'/'clamp'/'free' (`blendPath`, cached per frame pair + limits version), `slerpPath` long way; `limitReport(pose)` →
  `Interaction.animLimitNote()` (yellow line in the Animate tab). Interaction: red `_limitMaterial` / cyan `_freeMaterial` dot on the held
  joint, tag "· at limit" / "· past limit", haptic `pulse`, `setLimits(on)` (Bones tab button `limits`, `onLimits` saves the setting).
  Rig view: `src/ui/RigView.js` (#rig-view, full screen; phone: stage on top, controls below; ≥900 px side by side): own renderer +
  `library.create` copy (stand pose), OrbitControls (touch turn / pinch), TREE dots + bone tree, per axis Try / from / to sliders, arcs
  in the joint's parent frame + needle, Default / Copy to other side / All defaults / Stand again, Export (share sheet or download) /
  Import… (file). Opened from the selected bar **Rig…** and edit dialog. `mrHouse.jointLimits`, `mrHouse.rigView`. All in test:xr
  (wireframe + GLB rig view). Not headset-tested; limits only live in the browser they were set in (export/import to move them).
- PR #28 (v0.9.1, ghost bones): ghosts draw every other bone a keyframe moved (> 1.5° from rest; GlbHumanoid `_setupGhostBones`
  → `_ghostBones` {bone, parent, children, tip, rest, group}; `_sampleBones` → `points.bones` {pos, tips, moved}; union of moved
  across shown ghosts, `ghostBoneList(moved)` filters hidden groups / garments; `Interaction._ghostSegments`) as thin sticks, plus
  pointers (`_ghostPointers` = [joint, node, dir in node frame, length, palm dir]; wireframe: driver axes; GLB: rest directions,
  hands from `FineRig.palms` (forward + palm normal per hand) else forearm→hand; eyes `eyes` pointer). GLB `sampleJoints` applies
  the keyframe's fine/extra values only (held ones and mouth morphs put back). Menu Animate tab **Bones filter** (`menu.animBones`,
  `animbones:open/close`) shows `_bones(companion, true)` in the tab. In test:xr. Not headset-tested.
- PR #29 (v0.9.2, every bone in the Rig view): jointLimits `isMinor` ('x:<bone>' keys), `minorDefault(group)` (Fingers / Face /
  other), `MINOR_AXES`, `otherBoneName`; JointLimits `of(pkg, joint, group)`, `isChanged(…, group)`, `set`/`import` take minor keys,
  `mirrorJoint(pkg, joint, other, group)`. GlbHumanoid `_minor` Map (built in `_setupGhostBones`: bone, rest, frame = +Y along the bone
  to its first child, group, length), `minorAngles` / `minorRotation` / `minorLimits`, `_limitMinor` in `_solveExtra` (`drag.raw` =
  unlimited aim, so soft give / BREAK work), `limitState('x:…')`. RigView `_entries()` = whole model bone tree (body bones under
  joint names, minor 'x:' entries, bones above hips no limits), collapsible minor branches (`expanded`, `.rig-toggle`, dots only for
  visible rows), minor Try applied after update (`_applyMinorTries`), arcs in the bone's rest frame. FineRig curl/spread not limited.
  In test:xr (fixture hair / fingers). Not headset-tested.
- PR #32 (v0.9.3, Rig view clothes filter): RigView `#rig-clothes` buttons per garment (`setGarment(id, worn)` on the view's own
  copy, starts from the room companion's `style.garments` via `garmentsOf`; room untouched), All on. `_clothesShown(key)` hides
  minor entries (tree rows, ▸ counts, dots, select) whose bone moves only hidden parts: GlbHumanoid `boneShown(bone)` (split
  out of `_dotShown`). Picked bone hidden → nearest shown limited ancestor. In test:xr (fixture skirt flap). Not headset-tested.
- PR #33 (v0.9.4, Rig view feedback): Limits button now also limits Try (`clampAngles` in `_slide`; `_clampTries` on limits on /
  range narrowed). Controls `f:mouth` / `f:eyes` entries under head (from `fineRig`; `control: true`; purple dots via
  `fineRig.pointWorld`; `_controlPanel` sliders → `tries['f:…']` → `setHeld(…, fine)`). Minor branches with body joints below start
  expanded. In test:xr. Not headset-tested.
- PR #34 (v0.9.5): RigView `sliding` (pointerdown / input on any slider → dots + `arcs` hidden; change / window pointerup → back)
  and `#rig-dots` toggle (`setDots`, localStorage `mr-house:rigDots`; hides every dot, tree still picks). In test:xr.
- PR #35 (v0.9.6, bone location): JointLimits `offsets` (storage `boneOffsets` {pkgId: {boneName: [x,y,z] mm}}, manifest `boneOffsets`
  under it, `MAX_OFFSET` 20, `offsetsFor/offset/setOffset/resetOffsets`, in export/import as `boneOffsets`). GlbHumanoid `_restBasis`
  (per bone: rest position + root→parent Matrix3, built in `_setupGhostBones`), `_applyOffsets()` after `_applyExtra` (update +
  `_afterSample`; hips added on top of the retarget, others = rest + delta; list rebuilt on limits version). RigView `_locationBlock`
  (3 sliders ±20 mm, `rig-offset-reset`), `_moved` marks tree/dots, All defaults resets offsets too. In test:xr. Not headset-tested.
- PR #36 (v0.9.7, animation items + linking): animations carry items once at the top level (`pose.items`), not per keyframe.
  `Interaction.anim.items` = `companion.currentItems()` synced at add/sel/update/play/stop/blend/hold/save; `capturePose` items stripped
  from frames; `_framePose` adds `anim.items`, `_animationPose` writes `items`. `edit` converts old per-frame items (first place of each
  item id). Legacy per-frame items still play (`currentItems`). Save (update) sets `only` if an x: item was added. Menu Animate tab
  **Items…** (`menu.animItems`, `animitems:open/close`) = `_items(companion, true)` (no Room spot). Link by stick: holding an item
  (companion or room), stick up/down = `stepLink` through `_linkOptions` (ItemRig `spotsNear` within LINK_REACH 0.5 m on every
  companion, nearest first, + room) → `grab.pick`; `linkTarget(grab)` = pick, else old drop rule; `_drawLinks` orange line + tag
  (`linkLabels` for tests); `_dropItem` / `_dropRoomItem` use linkTarget. In test:xr. Not headset-tested.
- PR #37 (v0.9.8, Parts view): `src/companions/types/modelParts.js` (`listParts(root)` = every mesh, or material slot on many-material
  meshes, key "node" / "node:slot" by template traversal index; name, material, triangles, `bone` (skinned: most weight, sampled; rigid:
  nearest Bone ancestor), `rigid`; `autoTags`, `garmentsFromTags(template, parts)` (sets template visibility: body shown, hidden hidden,
  group parts shown), `textureThumb`). Record/manifest `parts` = { groups: [{label, worn}], tags: {key: 'body'|'hidden'|groupIndex} }
  replaces the garment search (`pkg.autoGarments` kept, `pkg.partsTagged`); replace file drops it. findGarments now also finds
  **props**: non-skinned meshes under a Bone (if the model has skinned meshes; NOT_PROP names skipped). `src/ui/PartsView.js`
  (#parts-view, rig-view styles; own renderer + `library.create` copy; materials swapped on the copy (orange `highlight` depthTest off,
  `hiddenLook` wireframe, `ghost` when faded), `pickAt(x, y)` raycast (face.materialIndex for slots), `partScreen(key)` for tests;
  detail + groups (rename / worn / remove, MAX 24) + filter + list; Save → `onSave(id, parts|null)` (null when same as automatic) →
  main `reloadMyModel(record)` (keeps every companion's full serialize). Edit dialog **Parts…** (my models only), `mrHouse.openParts`,
  `mrHouse.myRecords`. Fixture `clothedModel({ props: true })` adds a rigid Sword on RightHand + skinned Buckle. In test:xr.
- PR #39 (v0.10.0, animated bone moves + screen-size dots): JointLimits `moves` (storage `boneMoves` {pkgId: {bone: {x|y|z: [min<=0, max>=0]}}} mm,
  manifest `boneMoves` under it, `MAX_MOVE` 100, `movesFor/moveOf/setMoveAxis(pkg, bone, axis, range|null)/resetMoves`, export/import `boneMoves`;
  locked = axis absent). GlbHumanoid `_applyOffsets` also adds moves (`_movable` name → {bone, axes, unit per mm in parent space}),
  `movableBones()` (hidden clothes skipped), `moveValues()` (frames lerped + `_heldMove`), `moveFrame(name)` {origin (no move), axes {range,
  unit world/mm}}, `moveBoneTowards(name, worldPoint)` (projects per axis, clamps), `_captureMove`. Pose/frame/layout field `move`
  {bone: [x,y,z] mm} (setHeld 5th arg, serialize, snapshot/undo, capturePose, animation frames, `_ownedBy` → only). Interaction `moveBones`
  (`setMoveBones`, menu Animate tab `movebones` button, off when the tab changes): only movable dots (orange) + `_moveLines` LineSegments
  (axis colours) + mm tag; grab `{ move }` (MOVE_REACH 5 cm or ray). `_scaleToView()` multiplies every dot / halo / link end by
  distance to the viewer / VIEW_REF 1 m. RigView: `_moveBlock` (🔒/🔓 per axis `#rig-move-<axis>`, sliders `data-move`), move lines in
  `_drawArcs` (`userData.moveAxis`), dots × `_viewScale` (distance / framing distance). All in test:xr. Not headset-tested.
- v0.10.1: pose sounds take .mp3 too: `#sound-file` has no `accept` (Quest/Android's audio/* media picker hid .mp3s); `PoseSounds.attach`
  decodes first and throws a friendly error for non-sound files (pose keeps its old sound). In test:xr (.mp3 + .txt).
- v0.10.2 item colours: per item id (not per copy), `ItemLibrary(storage)` `colors` (storage `itemColors`), `color/setColor`; built-ins
  tag their main material `userData.paint` (repainted), uploads tinted (color × base, texture kept); `instance()` clones materials per
  copy and tracks copies (`_live`) so a change repaints held + room copies. Items tab: `ITEM_SWATCHES` row (`itemcolor:<id>:<i|own>`)
  at y 626 when the spot holds something; `interaction.setItemColor`. In test:xr.
- v0.10.3 item size: `ItemLibrary.scales` (storage `itemScales`, per item id, 0.1–2), `scale/setScale/stepScale` through `ITEM_SCALES`,
  `_size(copy)` scales position + scale (about the grip) from `userData.basePosition/baseScale`; Items tab `itemscale:<id>:-1|1|own`
  at y 372 right of the spot label; `interaction.stepItemScale`. test:xr timing made sturdier on a slow machine (arm play sampled ~4 s,
  elbow check waits 1.5 s for the pose blend, sound pick waits for the decode). In test:xr.
- v0.10.4: keyframe Move in / Hold buttons step a fixed 0.1 s (`anim:blend|hold:±1` = steps; whole tenths, an old off-grid value goes
  to the next tenth that way; blend ≥ 0.1, hold ≥ 0; shown with one decimal). In test:xr.
- v0.11.0 item track (update 1 of 2): Animate tab **Item track…** (`menu.animTrack`, `animtrack:open/close`, `trackitem:<id>|none`,
  `tracklink`, `trackunlink`). `Interaction.anim.track` = { id, links: {joint: {p, q?}} } (link = joint place / world turn in the item's
  frame, figure units; q for hands / feet / head, `TRACK_TURN`); keyframes `item` {p: root space figure units, q}. `setTrackItem` (a held
  item comes off its spot, holding hand auto-linked; frames without `item` get the current place), `setTrackLinking` (trigger on a
  `_highlighted()` dot → `toggleTrackLink`; `TRACK_LINKABLE` = GRAB minus hips), `clearTrackLinks`, `_relink` after a linked joint drag,
  `_endTrack` on save / clear, `_drawTrackLinks` (`trackLinkLines`). Companion: `setTrackEdit` (`_trackEdit` beats `pose.track`),
  `trackPlace()` (`_trackHeld` by hand → frames blended → `_trackLast`), `setTrackWorld`, `captureTrackPlace`, `trackLinkFor`,
  `_solveTrack` after `_solveDrags` (pin-style IK/swings, `_held` swapped so nothing sticks, `_noBreak` = limits never break through),
  head link stops look-at, linked hands take the item's grip; `sampleJoints` solves it for ghosts + `item` pointer. ItemRig
  `syncTrack` (spot `TRACK` on the root; `itemNear` only while `_trackEdit`). Grab `{ track: true, spot: TRACK }`. Saved pose `track`,
  frames `item`. In test:xr. Not headset-tested.
- v0.12.0 item track update 2: `TRACK_LINKABLE` = every GRAB joint (hips link = `_trackShiftBody` to the item + hips turn);
  instance `canLink(joint)` (GlbHumanoid adds fine + `_extraDots` keys). `_solveTrack(ghost, pins)`: snaps `_current` to `_target`
  first (from the keyframes each frame), pins = anchored joints' spots (`_trackAnchors()`: live `anchors` while editing, else
  `track.anchors`, default hips); linked hand out of reach → `_swingPoint('spine', shoulder, shoulder + over)` unless chest anchored /
  linked, then body shift (hips free) with anchored hands / feet pulling back; anchored chest / head / limbs re-held when anything
  moved. Body shift kept in `_trackShift` (taken off `_offset` at the next update, so never kept). GlbHumanoid `_solveTrackBones`
  (after retarget / fine / extra in update; ghosts too): x: bones aimed by `_aimExtra` (root to tip), fine dots via `fineRig.solve`
  into `_trackExtra` / `_trackFine` (merged last in extraValues / fineValues, reset every frame). Interaction: track `anchors`
  set at creation, synced in `toggleAnchor`, restored by Edit; panel line "Anchored (saved with it)". In test:xr (wireframe chain +
  hips; GLB hair + mouth). Not headset-tested. Not yet: picking the item up / putting it down part way.
- v0.12.1: Rig view "Copy to <other side>" also copies the bone's location and unlocked moves (`JointLimits.mirrorBone`: x negated /
  x range flipped, y/z kept; the other side's own moves replaced). In test:xr.
- v0.13.0 offline + install: `tools/offline-plugin.js` (vite `closeBundle`) lists every dist file (skips maps, `_glb-template`) into
  `tools/sw-template.js` → `dist/sw.js` (VERSION + BUILD baked in, so each build is a new worker). SW: precache on install
  (`cache: 'reload'`), cache-first with `ignoreSearch` + `ignoreVary` (crossorigin script sends Origin), navigate fallback to
  index.html, old `mr-house-*` caches deleted on activate, `skipWaiting` only on message, `version` via MessageChannel.
  `src/core/Offline.js` (`mrHouse.offline`: state off/installing/ready/update, `check()` at start / visible / 30 min,
  `navigator.storage.persist`; PROD only, `?nosw` skips). Page: `#offline-state` ("works offline"), `#update-bar` + **Reload now**
  (ignored while presenting). `public/manifest.webmanifest` (standalone, `./` scope) + `public/icons/` (from `tools/make-icons.mjs`).
  test:xr: fresh context saves build, opens offline, rewritten sw.js → bar → switch. Not headset-tested: Quest Browser Install, and
  whether the installed app shares IndexedDB / localStorage with the browser tab.
- v0.13.1 item track + anchored feet fix (Daren: anchored ankles flew over the head, jumped back there when let go). Causes: anchored
  joints were only re-held when the body "moved", so a linked knee swung the whole straight leg (foot to hip height, knee below
  foot); linked hips carried the body (and its tilt) away from planted feet; pins were re-taken from each keyframe's pose, so a
  foot let go went back to the keyframe's place. Now `track.spots` {joint: {p, q}} (root space, figure units; `trackSpotFor`,
  `_trackSpot`) = where each joint was anchored / last let go (`Interaction._respot` on create, toggleAnchor, endGrab), the
  same in every keyframe / ghost / playback (old tracks without spots: keyframe place). `_solveTrack` always holds pins; feet
  pull the body back (`_overReach(…, 0.995)`), linked hips turn only about the vertical while a foot is anchored (`uprightTurn`),
  a linked knee / elbow of an anchored foot / hand only sets the bend (`_solveLimbToSpot`, default bend if limits miss).
  Undo covers the track's links / anchors / spots. In test:xr (rigged + wireframe; knees-linked and hips-linked + item turned 120°). Not headset-tested.
  Two agents fixed it independently; this is agent B's (agent A's missed the knee-linked case: feet 0.87 m off).
- v0.14.0 anchors hold all the time and stop the body (Daren: only the hips truly anchored; wanted a downward dog; linked hands floated
  on the item with the breathing). Supersedes the drag-only pins of PRs #18–#23. WireframeHumanoid: `_spots` (joint → {p, q} root space,
  figure units; layout / snapshot `spots`; taken once a pose has settled, `_settlePins`, or at toggle / let go) → `_pins` (world, rebuilt
  each frame by `_refreshPins`; playing: `_framePins` from keyframe `anchors` {joint: spot, hips: true}, fades when only one keyframe has
  it). `_holdPins` = limbs to their pins (`_limbTo` aims off a rigged model's proportions), then what is left goes to `_giveBody`
  (spine swing → pelvis tip → body shift), a few rounds, ≤ `HOLD_MS` while dragging; `_noBreak`, so limits stop the body too. Dragging:
  sticks in `_held`; a bent trunk eases back to `_dragBase`; hips go on from last frame's place in ≤ 6 cm steps; `_keepFit` puts the
  last fitting body back if a frame finds none (never dragged along). Not dragging: `_holdStill`, never kept. `_anchorStop` → limitState
  'limit' + tag "held by anchors". `_solveLimbToSpot` swings the elbow / knee round (12 poles) if limits keep the hand off.
  GlbHumanoid: `_limbEnds` (pinned / linked hands, feet) get a last exact two-bone fix on the model after breathing (`_landLimb`, ≤ 3 cm);
  `canAnchor` adds fine + `x:` dots; `_pinFingers` / `_tipsTo` / `_keepTips` (fingertips hold the hand); `_bodyMoved` = quick retarget for
  solving; `_retarget` multiplies local quaternions (mirrored bones: old way). Item track links hold back dragged hips / chest.
  Interaction: `_anchorFrame`, `_anchorsBack` (anchors put on after a keyframe was added), ray grip on a tied companion drags the hips,
  `freeAnchors` (Bones tab), `_smallHalos`. Keyframe anchors of another character's height are not adapted (figure units only).
  In test:xr (wireframe + rigged: breathing, pulls, dog, single joints, tips, playing, links). Not headset-tested; worst solve about
  5 ms a frame on the rigged fixture on a PC, so watch the frame rate on the Quest.
- v0.15.0 (Daren: bone limit 20 → 40 mm; sound library): `MAX_OFFSET` (Rig view Location, ±mm) = 40; new `DEFAULT_MOVE` = 40 is what an animated
  move axis gets when unlocked (range still up to `MAX_MOVE` 100). **Sound library** = `PoseSounds` now holds `lib` (name → File, SoundStore
  ids `lib:<name>`; old per-pose records migrate at `load()`); `add` (decodes first, unique names), `rename` / `remove` (CustomPoses
  `replaceSound(from, to)` fixes `pose.sound` + `frame.sound`; `soundUses`), `test(name)` / `stopTest` (plain buffer source, works on the 2D page;
  `sounds.testing`, `tests` for test:xr), `startRecording(key|null)` always adds to the library, `attach(key, file)` = add + `setSound`. Poses keep
  only the name (`pose.sound`); keyframes `frame.sound` (kept by update / edit / `_animationPose`; Interaction `animation('sound', name|null)`).
  `WireframeHumanoid.frameArrival()` → { cycle, index } (frame whose move-in has finished); `PoseSounds._updateKeyframes` plays it once per arrival
  (also for the draft preview, MR only like pose sounds; first sight stays quiet). 2D page: `#sound-library-section` (add / record / ▶ / rename /
  delete, `renderSoundLibrary`), My poses rows get `.pose-sound-pick` (library select) and a keyframe-sound count. Menu: `_soundPicker(companion,
  'pose'|'frame')` with `sound:<name>` / `soundtest:<name>` (▶ / ■) / `soundpage:±1` / `record`; Animate tab keyframe row has `framesound:open`
  (♪ Sound…, `menu.frameSound`); `interaction.testSound`, `recordPoseSound('pose'|'frame')`. In test:xr (2D page library + menu picker + playback).
  Not headset-tested (mic permission in MR, spatial playback of keyframe sounds).
- v0.16.0 hard limits, keyframe copy / order, open hands (Daren: inverted joints still seen with limits on). **Supersedes the soft limits of PR #27**
  (no give, no break-through, no `limitsFree` / `_forced` / cyan dot). Limits were only applied to drags; saved poses, keyframes, blends,
  look-at and the exact landing of anchored hands / feet went past them, and built-in wave / arms-crossed / think bent elbows 60–90° sideways.
  Now: `_fitLimits(quats)` (end of `_poseTargets`, `_applyPoseTargets`, capturePose; `_asHinge` re-poses a sideways elbow / knee as a
  hinge with the same arm directions), `_frameInside` (cached per limits version), last clamp in `_writeJoints`; `_lookAt` gives the head what
  the neck can't turn. GlbHumanoid: `shownAngles(joint)` = angles read off the model's own bones (use it in tests), `_limitShown` after
  `_landLimb` (bends a near-straight limb about its own hinge; put back if a limit left it further off), `_limitBones` (fingers / jaw /
  eyes: only ranges set by the user or manifest; other bones: all). Saved data isn't changed, only how it is shown.
  Animate tab: `anim:copy:next|end`, `anim:move:±1`; > 8 keyframes puts both times on one line, > 16 goes 12 per row. Items no longer curl
  fingers (GRIPS, the My items hand select gone); poses saved earlier while holding something still contain the curl. test:xr has a limit
  soak (poses, drags, anchors, wild keyframes). Not headset-tested.
- Open questions: Daren said spine-rotation control bones show in the MR poses editor but not in the Rig view. Not reproduced (every
  named bone is listed; possibly they were under a collapsed root/centre branch, now opened). Ask for the name on the bone's tag in MR.
- Rig plan agreed with Daren (2026-12-11), in this order: (1) keyframe ghosts ✔ PR #25; (2) joint range-of-movement limits ✔ PR #27:
  per joint/axis, default human ranges, per-character overrides, hard since v0.16.0 (Limits off = free), enforced on hand drags and checked on blends; inspected / edited in a new phone **Rig view** on the 2D
  page (bone tree, tap a joint, sliders, preview arcs; touch orbit / pinch); (3) **standard MR companion rig**: one skeleton
  definition (names, roles, limits) with an **A-pose** rest (arms ~45° down); each model mapped once and rest pose corrected by
  bone rotations (no adding/removing bones, so skin weights stay), optional export of a renamed .glb. Skin weights not edited.
  Roboticela/Animator rejected as a base (AGPL, archived, React/R3F/three 0.185, no touch input).
- Waiting on: user's headset test of Chizuru via My models (skirt recolour coverage,
  ribbon fit, sofa sitting, file picker accepting .glb).
- Ideas not started: male characters + wider wardrobe zones, more accessory types,
  idle animations / blinking, room-mesh seat detection, encrypted or Cloudflare-Access hosting.
