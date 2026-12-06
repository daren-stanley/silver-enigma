# MR House Companions

Wireframe companions that live in your room in mixed reality on Meta Quest 3 / 3S.
They stand by the window or sit on your sofa, turn their heads to follow you, and
you pose and move them with the Touch controllers. Runs in Meta Quest Browser,
hosted on GitHub Pages; no app install needed.

> **Adding or changing companions?** See **[docs/ADDING-COMPANIONS.md](docs/ADDING-COMPANIONS.md)**: wireframe and 3D model (.glb / .vrm) companions, accessories, outfit colours, poses, file types and licences.

## Use it on the Quest

1. Open the GitHub Pages URL for this repo in **Meta Quest Browser**.
2. Press **Enter mixed reality** and allow the permission prompt.
3. A companion appears in front of you. Use the controllers:

| Control | Action |
| --- | --- |
| **Trigger** (or pinch) aimed at the floor / sofa / table | Move the selected companion there. On seat-height surfaces (25–85 cm) they sit; on the floor they stand |
| **Trigger** aimed at a companion | Select it. Trigger again for the next pose |
| **Grip** (hold) aimed at a companion | Pick them up and carry them. Stick up/down pushes them away or pulls them in; stick left/right turns them. Let go to drop |
| **Grip** (hold) on a hand or foot | Hold the controller next to their hand or foot (or aim the ray right at it) and move it: the arm or leg follows, bending at the elbow or knee. Let go and it stays there; changing pose (A/B) resets it |
| **Thumbstick** left/right | Turn the selected companion |
| **A / B** | Next / previous pose |
| **X** | Add another companion (up to 6) |
| **Y** | Swap the selected companion to the next character, keeping place and pose |
| **Right stick click** | Turn the companion to face you |
| **Left stick click** | Hide / show the wrist panel |
| **Right ray + trigger on the wrist panel** | **Poses / Accessories / Outfit** opens a floating menu: choose poses, ribbons (or none) and their colour, and recolour top / skirt / socks |

The wrist panel above your left controller shows the selected companion, its pose
and what the last action did. The 2D page can't be seen once MR starts.

Poses: Stand, Wave, Point, Arms crossed, Thinking, Relaxed, Sit, Sit & wave,
Sit back, Lie down (Wire Scout adds Cheer). Seated poses bend the legs down to the
floor automatically for whatever height the companion is sitting at.

The room layout is saved in the browser and restored next time. Positions are
relative to where you start the session (see *Next steps*).

**Private models:** use *My models* in the page's side panel to add your own
rigged `.glb`, `.vrm`, `.fbx`, MMD (`.pmx`) or XNALara (`.xps`) model (or a `.zip` / `.7z` / `.rar` with one) from the headset's storage. It stays on that device and is never
uploaded (see the guide below).

On a desktop browser the same page opens a preview room with a sofa and window
sill: click a surface to place, click a companion to change pose, drag to orbit.

## Adding a companion: no code changes

Each companion is a folder under `public/companions/`:

```
public/companions/
  registry.json            ← list of folders to load
  poses/humanoid.json      ← shared pose library
  wire-friend/manifest.json
  wire-scout/manifest.json
```

To add one, copy a folder, change `id`, `name` and `appearance` (colour, height,
build), then add the folder name to `registry.json`. A manifest can:

- add its own poses (`poses`): joint angles in degrees, optional `animate` for loops
  like waving, `seated: true` for poses that sit on a surface;
- reorder or limit poses (`poseOrder`) and pick `defaultPose`;
- tune head tracking (`behaviours.headYawLimit`, `headPitchLimit`, `lookAtUser`).

See `wire-scout/manifest.json` for a package that adds a custom *Cheer* pose.
The `runtime` field picks the code that drives the package
(`src/companions/types/index.js`); a future rigged-GLB human would be a second
runtime registered there once, after which GLB companions are JSON-only too.

## Using a 3D model (.glb or .vrm)

Any rigged humanoid `.glb` or VRoid `.vrm` can be a companion. It uses the same poses, sitting,
head tracking and controls as the wireframe figure.

1. Check the model: `node tools/inspect-model.mjs path/to/model.glb`. This shows its
   embedded credits and licence and confirms the app can find its hips, spine,
   arms, legs and head bones.
2. Copy `public/companions/_glb-template/` to a new folder (e.g. `my-character/`)
   and put the model in it as `model.glb`.
3. Edit `manifest.json`: set `id` to the folder name and set `name`. Fill in
   `credits` (title, author, source, licence); they show in the page panel.
4. Add the folder name to `public/companions/registry.json`.

Optional manifest fields for models:

| Field | Use |
| --- | --- |
| `appearance.height` | Resize to this height in metres (default: the model's own size) |
| `rotationY` | Turn the model in degrees, if it faces the wrong way (normally detected automatically) |
| `bones` | Name specific bones if auto-detection misses one, e.g. `{ "lForearm": "LeftLowerArm" }` |

Model requirements: `.glb` (glTF binary) or `.vrm` with a skeleton (rigged), human-shaped,
ideally under ~15 MB. It doesn't need animations. Convert `.obj`
files with Blender (File → Export → glTF 2.0 → glTF Binary). A static `.obj` has to
be rigged first, e.g. with Mixamo's auto-rigger.

**Licences:** this repo and its Pages site are public, so any model you add is
published. Only add models whose licence allows redistribution, and credit the author.
Many Sketchfab models are *NonCommercial* or *NoDerivatives*. Fan models of
characters from films, anime or games are also subject to the rights of the
character's owner.

## Project layout

```
src/main.js                         app wiring and 2D page
src/core/Runtime.js                 renderer, loop, immersive-ar session
src/core/DesktopPreview.js          flat-screen preview room
src/input/XRInput.js                controllers + hands, hit testing, button edges
src/interaction/Interaction.js      what each button does
src/companions/CompanionLibrary.js  loads packages from public/companions
src/companions/CompanionManager.js  companions in the room, selection, saving
src/companions/types/               companion runtimes (wireframe-humanoid, glb-humanoid) + bone auto-detection
src/ui/WristHud.js                  in-headset panel
tests/xr-controls.mjs               emulated-Quest controller test
tools/inspect-model.mjs             check a .glb before adding it
tools/make-outfit-mask.mjs          make an outfit-zone mask for a .glb
src/accessories/                    accessory library + ribbon shapes
src/ui/                             wrist menu, floating menu (CanvasPanel)
public/accessories/                 accessory packages (ribbons)
```

## Develop

```bash
npm install
npm run dev        # http://localhost:5173 (desktop preview)
npm run build      # → dist/
npm run test:xr    # build, then drive the app with an emulated Quest 3 (needs Playwright + Chromium)
```

Pushing to `main` builds and deploys to GitHub Pages (`.github/workflows/deploy.yml`).
To test on the headset before merging, run `npm run dev` and open
`https://<your-pc-ip>:5173` on the Quest (WebXR needs HTTPS; use
`vite --host` with a certificate or a tunnel), or merge and use the Pages URL.

## Known limitations

- **Tested in emulation only.** The controller test runs against Meta's IWER Quest 3
  emulator; it needs a check on the real headset.
- Saved positions are relative to where each MR session starts, not anchored to the room.
- Hit testing uses whatever surfaces Quest knows from Space Setup. If none is hit,
  aiming falls back to the floor.
- Hand tracking (pinch to place/select) is wired up but not yet tested.
