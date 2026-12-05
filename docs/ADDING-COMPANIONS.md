# Adding companions

Each companion is its own folder under `public/companions/`. Adding, changing or
removing one never needs code changes; you edit JSON files (and add a model file
for 3D characters). Edits can be made in the GitHub website, even from the Quest
browser. Once they're merged into `main`, the site redeploys in about a minute.

```
public/companions/
  registry.json              ← list of companion folders the app loads
  poses/humanoid.json        ← shared pose library
  wire-friend/manifest.json  ← wireframe companion
  wire-scout/manifest.json   ← wireframe companion with its own extra pose
  _glb-template/manifest.json← template for a 3D model companion (not loaded)
```

In the headset, press **X** to add the next companion, or **Y** to swap the
selected companion to the next one in the registry.

---

## 1. Add a wireframe companion

1. Create a folder in `public/companions/`, e.g. `wire-gran`. Use lowercase letters and dashes.
2. Copy `wire-friend/manifest.json` into it and edit it:

   ```json
   {
     "id": "wire-gran",
     "name": "Wire Gran",
     "runtime": "wireframe-humanoid",
     "version": "1.0.0",
     "appearance": {
       "color": "#c084fc",
       "highlightColor": "#ffffff",
       "eyeColor": "#ffe066",
       "height": 1.6,
       "build": 1.1
     },
     "poseLibrary": "../poses/humanoid.json",
     "defaultPose": "sit",
     "behaviours": { "lookAtUser": true, "headYawLimit": 75, "headPitchLimit": 40, "breathing": true }
   }
   ```

3. Add the folder name to `public/companions/registry.json`:

   ```json
   { "companions": ["wire-friend", "wire-scout", "wire-gran"] }
   ```

4. Commit to `main`.

Keep `id` the same as the folder name. If a manifest has a mistake, only that
companion is skipped and the others still load. The reason is printed in the
browser's developer console, so the desktop preview is the easiest place to check.

---

## 2. Add a 3D model companion (.glb)

Any rigged, human-shaped `.glb` gets the same poses, sitting, head tracking and
controls as the wireframe figure. The app finds its bones automatically.

1. **Check the model** from a copy of this repo on a computer with Node.js installed:

   ```bash
   node tools/inspect-model.mjs path/to/model.glb
   ```

   It shows the model's embedded credits and licence and the size of the file. It
   also lists which bone it will use for each joint and ends with
   `✓ Ready to use`, or tells you what to fix.

2. **Copy** `public/companions/_glb-template/` to a new folder, e.g. `my-character/`.
3. **Put the model** in that folder as `model.glb`.
4. **Edit `manifest.json`**:
   - `id`: the folder name; `name`: the display name
   - `credits`: title, author, source link and licence (shown in the page panel)
5. **Add the folder name** to `public/companions/registry.json` and commit to `main`.

### Model requirements

| | |
| --- | --- |
| Format | `.glb` (glTF binary) |
| Skeleton | Required: the model must be rigged. Animations are not needed |
| Shape | Human: hips, spine, neck, head, two arms, two legs |
| Size | Ideally under ~15 MB so it loads quickly on Quest |

### Converting other formats

| You have | Do this |
| --- | --- |
| `.fbx` (e.g. Mixamo) | Blender: File → Import → FBX, then File → Export → glTF 2.0, format **glTF Binary (.glb)** |
| `.vrm` (e.g. VRoid Studio) | Import into Blender with the VRM add-on, then export as `.glb` as above |
| `.obj` / static model | It has no skeleton: rig it first (e.g. upload to Mixamo's auto-rigger), then convert |
| `.gltf` + separate files | Re-export as a single `.glb` from Blender |

### Optional model fields

| Field | Use |
| --- | --- |
| `appearance.height` | Resize to this height in metres (default: the model's own size) |
| `rotationY` | Turn the model by this many degrees if it faces the wrong way (normally detected automatically) |
| `bones` | Name a bone that auto-detection misses, e.g. `{ "lForearm": "LeftLowerArm" }`. `inspect-model.mjs` prints the block to paste |

### Licences: read before publishing a model

This repository and its GitHub Pages site are **public**, so any model you add is
published to anyone.

- Only add models whose licence allows redistribution, and fill in `credits`.
  CC0 and CC BY are the simplest.
- Many Sketchfab models are *NonCommercial* (NC) or *NoDerivatives* (ND). Read the terms.
- Fan models of characters from films, anime or games also involve the rights of
  the character's owner, which the model's licence can't grant.
- Avatars you make yourself (e.g. in VRoid Studio) are the safest choice.

---

## 3. Manifest reference

| Field | What it does |
| --- | --- |
| `id`, `name` | Folder name, and the name shown in the panel and headset |
| `runtime` | `wireframe-humanoid` or `glb-humanoid` |
| `model` | (`glb-humanoid` only) model file name, normally `model.glb` |
| `appearance.color` / `eyeColor` / `highlightColor` | Hex colours like `"#38e8ff"`. The highlight colour pulses on the selected companion. For models, `color` is used for the ground ring |
| `appearance.height` | Height in metres |
| `appearance.build` | (wireframe) body width: 1.0 normal, 1.2 stockier, 0.85 slimmer |
| `poseLibrary` | Shared pose file, normally `../poses/humanoid.json` |
| `defaultPose` | Pose a new companion starts in |
| `poseOrder` | Which poses A/B cycle through, in order; leave poses out to hide them |
| `poses` | Extra poses for this companion only (see below) |
| `behaviours.lookAtUser` | `false` stops the head following you |
| `behaviours.headYawLimit` / `headPitchLimit` | How far, in degrees, the head turns side to side and up and down |
| `behaviours.breathing` | `false` stops the slight breathing movement |
| `autoPose` | `false` stops automatic sitting on seats and standing on the floor |
| `credits` | `title`, `author`, `source`, `license`, shown in the page panel |

---

## 4. Making poses

A pose lists joint angles in degrees as `[x, y, z]`:

```json
"poses": {
  "cheer": {
    "label": "Cheer",
    "joints": { "lUpperArm": [0, 0, 150], "rUpperArm": [0, 0, -150] },
    "animate": { "lUpperArm": { "axis": "z", "amplitude": 12, "speed": 5 } }
  }
}
```

- **Joints:** `hips`, `spine`, `neck`, `lUpperArm`, `lForearm`, `rUpperArm`, `rForearm`,
  `lThigh`, `lShin`, `lFoot`, `rThigh`, `rShin`, `rFoot`. `l` is the companion's left.
- **Directions:** the companion faces forward. A negative `x` swings a limb forward.
  For arms, `z` lifts them out to the side: positive for the left arm, negative for the right.
- **Extras:**
  - `"seated": true` sits on the surface, and the legs bend down to the floor automatically
  - `"seatDepth"` sets how far forward the feet go when seated, in metres (default 0.45)
  - `"hipsHeight"` sets the hip height for non-seated poses (0.95 standing, 0.11 lying down)
  - `"lookWeight"` sets how much the head follows you, from 0 to 1
  - `"animate"` loops a joint movement (`axis`, `amplitude` in degrees, `speed`)

Put a pose in a companion's manifest to give it to that companion only. To give it
to every companion, add it to `public/companions/poses/humanoid.json` and add its
name to the `order` list there.

**Tip:** tune poses in the desktop preview. Open the site on a computer, pick
the pose from the dropdown, adjust the numbers and reload.

Built-in poses: Stand, Wave, Point, Arms crossed, Thinking, Relaxed, Sit,
Sit & wave, Sit back, Lie down.

---

## 5. Controls (for reference)

| Control | Action |
| --- | --- |
| Trigger / pinch at a surface | Move the selected companion there (sits on seats 25–85 cm high, stands on the floor) |
| Trigger at a companion | Select it; again for the next pose |
| Grip (hold) at a companion | Carry it. Stick up/down pushes/pulls, left/right turns. Release to drop |
| Thumbstick left/right | Turn the selected companion |
| A / B | Next / previous pose |
| X | Add a companion (up to 6) |
| Y | Swap the selected companion to the next package |
| Right stick click | Turn the companion to face you |
| Left stick click | Hide / show the wrist panel |
