# Adding companions, accessories and outfits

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

In the headset, wrist panel → **Room** adds a character (or swaps by removing
one and adding another); **X** / **Y** pick the next / previous companion in the room.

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

## 2. Add a 3D model companion (.glb or .vrm)

Any rigged, human-shaped `.glb` or `.vrm` (VRoid Studio, VRM 0.x and 1.0) gets the same poses, sitting, head tracking and
controls as the wireframe figure. The app finds its bones automatically.

1. **Check the model** from a copy of this repo on a computer with Node.js installed:

   ```bash
   node tools/inspect-model.mjs path/to/model.glb
   ```

   It shows the model's embedded credits and licence and the size of the file. It
   also lists which bone it will use for each joint and ends with
   `✓ Ready to use`, or tells you what to fix.

2. **Copy** `public/companions/_glb-template/` to a new folder, e.g. `my-character/`.
3. **Put the model** in that folder as `model.glb` (a `.vrm` works too: name it
   `model.vrm` and set `"model": "model.vrm"` in the manifest).
4. **Edit `manifest.json`**:
   - `id`: the folder name; `name`: the display name
   - `credits`: title, author, source link and licence (shown in the page panel)
5. **Add the folder name** to `public/companions/registry.json` and commit to `main`.

### Model requirements

| | |
| --- | --- |
| Format | `.glb` (glTF binary) or `.vrm` (VRM 0.x / 1.0; bones are read from the VRM humanoid table) |
| Skeleton | Required: the model must be rigged. Animations are not needed |
| Shape | Human: hips, spine, neck, head, two arms, two legs |
| Size | Ideally under ~15 MB so it loads quickly on Quest |

### Converting other formats

| You have | Do this |
| --- | --- |
| `.fbx` (e.g. Mixamo) | Add it through **My models** as is (or the `.zip` with its textures). For a repo companion, `"model": "model.fbx"` or `"model": "model.zip"` works too; converting to `.glb` in Blender (File → Import → FBX, then Export → glTF Binary) gives smaller files |
| MMD `.pmx` / `.pmd` | Add it through **My models** (the `.zip` with its textures), no conversion. `node tools/inspect-model.mjs model.zip` checks it |
| `.obj` / static model | It has no skeleton: rig it first (e.g. upload to Mixamo's auto-rigger), then convert |
| `.gltf` + separate files | Re-export as a single `.glb` from Blender |

### Optional model fields

| Field | Use |
| --- | --- |
| `appearance.height` | Resize to this height in metres (default: the model's own size) |
| `rotationY` | Turn the model by this many degrees if it faces the wrong way (normally detected automatically) |
| `bones` | Name a bone that auto-detection misses, e.g. `{ "lForearm": "LeftLowerArm" }`. `inspect-model.mjs` prints the block to paste |
| `depthFix` | Default on. Materials exported as "BLEND" (common in VRoid/VRM and Sketchfab characters) are drawn with depth so clothes, eyes and mouth layer correctly instead of showing the skin or inner layers through as scattered triangles. Set `false` only if a genuinely see-through part (glasses, veil) looks wrong |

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

## 2b. Private models: "My models" on the headset

My models accepts `.glb`, `.vrm`, **`.fbx`** (FBX 7.x, binary or ASCII: Mixamo,
Unity and Sketchfab exports) and **MMD models** (`.pmx` / `.pmd`) and **XNALara / XPS models** (`.xps`). Add the `.zip`, **`.7z`** or **`.rar`**
a model came in when its textures are separate files; a bare `.fbx`/`.pmx` loads
with only the textures embedded in it (Mixamo FBX usually embeds them). FBX
models in centimetres or millimetres are sized automatically, and models
exported lying down (Z-up) are stood up.

**Loading at start.** Only the My models that are in the saved room (or that
have **Load when the app opens** ticked under ⋯) load when the page opens. The
others show as greyed, dashed cards with their name and how long they took
last time ("load · 12 s"); click one (or + it in the headset's Room tab) to
load it and add it to the room. ⋯ → **Unload** frees a loaded one again. Load
time is the browser unpacking the file (archive, MMD / XPS parsing, textures)
from the headset's own storage: the file was copied in when you added it, so
where it originally came from (e.g. Google Drive) doesn't matter.

The page title shows the **version and build time** (also top right of the
wrist panel), so you can tell whether the headset has the latest build or a
cached one; reload the page if it's older than expected.

XPS packages often also hold a `.blend` file: that's the Blender source of the
same character and is ignored; the `.xps` is the model. Its textures must be
`.png` or `.jpg` (`.dds` isn't read). Parts whose name starts with `-` in the
XPS file (alternate tops, hair styles and the like) start hidden, as in XNALara.
Password-protected archives can't be opened: extract them on a computer and
zip the files without a password. `.7z` and `.rar` are opened with 7-Zip
compiled to WebAssembly (the `7z-wasm` package; 7-Zip by Igor Pavlov, GNU LGPL
with the unRAR restriction), which the page downloads (about 0.7 MB) the first
time you add one.

If an archive holds **several models** (characters or outfit variants), a list
appears: pick one, press **Add this model**, repeat for any others, then
**Done**. Each is saved as its own entry (each keeps a copy of the zip, so big
packs use more headset storage). MMD models are converted from MMD units (8 cm) to metres, their legs use the
"D" deform bones automatically, and garment materials named 服 / 裙 / 腿 (or
スカート, 靴…) become Top / Bottom / Legs & shoes outfit zones. MMD physics
(swinging hair, skirts, sleeve ribbons) isn't simulated: those parts follow
the body stiffly. Check the model's readme: most MMD models allow personal use
only and forbid redistribution, so keep them in My models and never commit them.

To use a model **without publishing it** (personal-use licences, fan models), add
it on the headset instead of to the repo. It's stored in that browser on that
device only and never uploaded.

1. **Get the files onto the Quest** (`model.glb`, plus `outfit-mask.png` if you
   have one). Any of these work:
   - email or message them to yourself, or put them in Google Drive / Dropbox,
     and open the link in **Meta Quest Browser** to download them;
   - connect the Quest to a computer with a USB-C cable, allow file access in
     the headset, and copy them into the Quest's **Download** folder.
2. Open the site in Meta Quest Browser **before** entering MR.
3. Open **Add a new character** in the side panel (or press the **+** card in
   the character bar at the top).
4. **Model file:** choose the `.glb`. **Name:** type a name, or leave it blank
   to use the model's own name (the name stored in a .vrm or MMD file; otherwise
   the file name). **Outfit mask:** optionally choose the mask PNG.
5. Press **Add to my models**. The status line confirms it, its card appears in
   the character bar, and the companion appears in the room.
6. Enter mixed reality. Wrist panel → **Room** → **+ its name** adds another
   one. The ribbons and outfit menu work on it as normal.

### The character bar (top of the page)

- **Cards** are your pool of characters: built-in ones and your own. A **lit**
  card (green ●) is in the room; the **yellow** one is selected.
- **Click a card**: puts that character in the room, or selects it if it is
  already there (again: the next one of the same character).
- **●** on a card takes every copy of it out of the room, or puts one in.
- **⋯** on a card: **rename** (clear the name and Save to go back to the model's
  own name), **Bones…** (remap the skeleton), **Replace file…**
  (load a fixed export or another version of the file, keeping the name and
  where it stands), and **Delete from this device** for your own models, or
  **Remove from pool** for built-in ones (hidden only; **Show removed characters**
  at the top brings them back).
- **In the room** lists the companions placed now (1, 2, 3… as on the tags
  above their heads in MR). Click one to select it; **✕** removes it from the
  room. Under it are the selected companion's pose and buttons.

Notes:
- It uses the shared poses. With a mask, the outfit zones are Top / Skirt / Socks
  (red / green / blue channels) and the clothing material is detected
  automatically.
- **⋯ → Delete from this device** on its card deletes it from the headset.
- **Skeleton not recognised?** Instead of an error, a **Bones for "…"** form
  opens with a dropdown for each of the 16 joints (hips, spine, neck, head,
  upper arm / forearm / hand and thigh / shin / foot on each side). The app's
  guesses are filled in and the joints it couldn't find are marked yellow. Pick
  the bone for each, press **Use these bones**, and the mapping is saved with
  the model. Left/right are the character's own sides.
- **Map by clicking:** the form shows the model large, standing in the room
  area of the page, as a see-through 3D figure with
  every bone as a dot. The highlighted joint in the list is the one being
  picked: click its dot and the next missing joint is highlighted. Hover a dot
  to see the bone's name (and what it's mapped to); drag to turn the figure,
  scroll or pinch to zoom. Mapped bones are blue (left side), red (right side)
  or green (middle), so a swapped left/right shows at a glance. Click a row to
  re-pick that joint.
- **Arms or legs bending oddly?** Press **⋯ → Bones…** on its card to check
  and change its mapping at any time.
- **Blinking and breathing:** models blink with their own eye-close shape when
  they have one (the VRM blink expression, VRoid `Fcl_EYE_Close`, MMD `まばたき`,
  ARKit `eyeBlinkLeft/Right`, or any shape named like `blink`), and the chest
  gently rises and falls. Models without such a shape still breathe.
- Japanese MMD/PMX bone names (`センター`, `上半身`, `左腕`, `左ひじ`, `左手首`,
  `左足`, `左ひざ`, `左足首`…) are recognised automatically.
- Clearing the browser's site data for the page removes it; add it again from the file.
- It exists only on that headset's browser. Other devices won't see it.
- If clothes, eyes or mouth looked "broken into triangles" (skin showing
  through) in an older version, reload the page: layered materials are now
  drawn with depth automatically. No need to re-add the model.

---

## 3. Accessories (ribbons and more)

Accessories live in their own folders under `public/accessories/`, separate from
companions, so any companion can wear any accessory:

```
public/accessories/
  registry.json                 ← list of accessory folders the app loads
  ribbon-back-bow/accessory.json
  ribbon-twin-bows/accessory.json
  ribbon-headband/accessory.json
```

In MR: point the right ray at **Extras** on the wrist panel and pull the
trigger. In the menu, choose an accessory for each slot (or **None**),
then a colour.

### Add an accessory

1. Copy a ribbon folder (e.g. `ribbon-back-bow`) and rename it.
2. Edit `accessory.json`:

   ```json
   {
     "id": "ribbon-big-bow",
     "name": "Big bow",
     "slot": "head",
     "type": "ribbon",
     "style": "back-bow",
     "colors": ["#e11d48", "#f472b6", "#ffffff", "#111827"],
     "defaultColor": "#e11d48"
   }
   ```

3. Add the folder name to `public/accessories/registry.json`.

| Field | What it does |
| --- | --- |
| `slot` | Where it goes: `head`, `neck`, `back`, `lHand`, `rHand` |
| `type` | How it's made: `ribbon` (built-in shapes). New types are added once in `src/accessories/AccessoryLibrary.js` |
| `style` | For ribbons: `back-bow`, `twin-bows` or `headband` |
| `colors` | Swatches shown in the menu |
| `defaultColor` | Colour when first put on |

### Fitting accessories to a companion

Accessories are sized to the body part (the head's size for head
accessories), so they fit most companions automatically. If one sits wrong on
a particular companion, tune that slot in the **companion's** manifest:

```json
"slots": {
  "head": { "offset": [0, 0.02, -0.01], "scale": 1.1, "rotation": [0, 0, 0] }
}
```

`offset` is in metres (+Y up, +Z towards the face), `scale` multiplies the
size and `rotation` is in degrees. `radius` can replace the automatic head size.

---

## 4. Outfit colours

Each companion lists its **zones** (parts that can be recoloured) in its
manifest. The menu shows them, so a male character can have *Top / Trousers /
Shoes* while another has *Top / Skirt / Socks*. Recolouring keeps the fabric's
shading: the chosen swatch becomes the zone's average colour.

In MR: wrist panel → **Outfit** → choose a part → choose a colour, or
**Original** to undo.

### Clothes (take off / put on)

In MR: wrist panel → **Outfit** → **Clothes** tab. Each button is one piece of
clothing; lit means worn. Aim and pull the trigger to take it off or put it
back on; **All on** puts everything back. Choices are saved with the layout.

The list is found automatically from the model's mesh and material names:
VRoid parts (`…_Tops_01_CLOTH`, `Bottoms`, `Shoes`, `Accessory`), English names
(skirt, jacket, socks, gloves, hat, ribbon…), Japanese / Chinese names
(スカート, 服, 靴下, 裙…) and XPS alternate parts (meshes hidden by default
start switched off). On MMD models, which keep everything in one mesh, each
garment material is switched separately.

Meshes that aren't skinned but are fixed to a bone (a sword in the hand, a
bracelet, a buckle) are listed too, as props you can take off.

### Check and correct the parts (My models → ⋯ → Parts…)

If the import got something wrong (a weapon or belt buckle stuck on the model,
a piece of clothing treated as body), open the character's ⋯ on its card →
**Parts: clothes, props, textures…**. The Parts view shows the model and a
list of every part: each mesh, or each material on one-mesh models (MMD).
For each part it shows the texture, the triangle count, and the bone that moves
it. ⚓ means the part is fixed to that bone rather than skinned.

- **Tap a part** on the model or in the list: it shows **orange**, even through
  whatever is in front of it. **Others: faded** makes everything else faint.
- Set each part to **Body** (always shown), **Hidden** (never shown, for spare
  parts in the file), or a **clothes / prop group**. Groups are what the
  headset's Clothes tab switches. **Own group** makes a group from the picked
  part ("Sword"). **+ New group** makes an empty one. In the list of groups you
  can rename a group, choose whether it's on at the start, or remove it (its
  parts go back to Body).
- Filters: All, Body, Clothes & props, Hidden, Fixed to a bone. Parts you
  changed show in yellow.
- **Save** keeps the tags with the model on this device and reloads it.
  **Automatic** goes back to what the import found. **Bones…** opens the bone
  mapping. Replacing the model's file clears the tags.

Textures are shown but not editable yet.

Only clothes that are **separate parts** can be listed. Clothes painted onto the
body texture (common in game rips and some VRoid body textures) can't be taken
off, only recoloured. A model whose body was cut away under its clothes shows a
gap when they're removed; that's in the model, not the app.

To choose the list yourself, add `garments` to the manifest (names from
`node tools/inspect-model.mjs`):

```json
"garments": [
  { "id": "jacket", "label": "Jacket", "meshes": ["Coat"] },
  { "id": "skirt", "label": "Skirt", "materials": ["Skirt_mat"] },
  { "id": "apron", "label": "Apron", "meshes": ["Apron"], "worn": false }
]
```

### Wireframe companions

Zones list the joints whose lines change colour:

```json
"outfit": {
  "zones": [
    { "id": "top", "label": "Top", "joints": ["spine", "neck", "lUpperArm", "lForearm", "rUpperArm", "rForearm"] },
    { "id": "skirt", "label": "Skirt", "joints": ["hips", "lThigh", "rThigh"] },
    { "id": "socks", "label": "Socks", "joints": ["lShin", "rShin", "lFoot", "rFoot"] }
  ]
}
```

### VRoid models (.vrm): automatic, no mask

VRoid Studio keeps each garment in its own material (named like
`N00_002_01_Tops_01_CLOTH`), so a VRoid `.vrm`, or a `.glb` converted from one,
gets **Top / Bottom / Shoes** zones automatically when its manifest has no
`outfit` block (and when added through My models without a mask). Each zone
recolours whole garment materials. To choose your own, list parts of material
names (any case):

```json
"outfit": {
  "zones": [
    { "id": "top", "label": "Top", "materials": ["Tops", "Onepiece"] },
    { "id": "skirt", "label": "Skirt", "materials": ["Bottoms"] },
    { "id": "shoes", "label": "Shoes", "materials": ["Shoes"] }
  ]
}
```

`inspect-model.mjs` prints the VRM's title, author and licence; check them
before publishing (many VRoid models allow personal use only).

**Changing clothes, not just colours:** clothes that are separate parts of the
model can be taken off and put back on from the **Clothes** tab (see *Clothes*
below). VRoid exports keep each garment separate, so they usually work. To
change into clothes the model doesn't have, export the same character once per
outfit, add each as a model, and press **Y** in MR to swap between them.
They share VRoid's skeleton, so poses and ribbons carry over.

### 3D model companions: make a mask

Models usually paint skin and clothes on one texture, so the app needs a **mask**:
a PNG the same layout as the texture, where red, green and blue mark up to three
zones. Make a first version automatically:

```bash
node tools/make-outfit-mask.mjs path/to/model.glb --out public/companions/my-character/outfit-mask.png
```

It works out which parts of the texture belong to the top (arms and body), skirt
(hips and thighs) and socks (lower legs and feet) from the model's skeleton, leaves
out skin-coloured areas, and prints the `outfit` block to paste into the manifest:

```json
"outfit": {
  "material": "cloth",
  "zones": [
    { "id": "top", "label": "Top", "mask": "outfit-mask.png", "channel": "r" },
    { "id": "skirt", "label": "Skirt", "mask": "outfit-mask.png", "channel": "g" },
    { "id": "socks", "label": "Socks", "mask": "outfit-mask.png", "channel": "b" }
  ]
}
```

- **Too little recoloured?** Run it again with `--skin-tolerance 15`. **Catching
  skin?** Try `--skin-tolerance 35`.
- **Different wardrobe** (e.g. trousers): pass `--zones zones.json`; the format is
  in the comment at the top of the tool.
- **More than three zones:** make a second mask with other zones and point those
  zones at it (`"mask": "outfit-mask-2.png"`).
- **Touch-ups:** open the mask over the texture in Krita, Photopea or GIMP and
  paint pure red, green or blue.
- **No mask?** A zone can use `"match": "#hex"` (with optional `"tolerance": 0.15`)
  instead, which recolours texels close to that colour.

Optional `"swatches": ["#...", ...]` sets the colour choices; otherwise a
16-colour palette is used.

---

## 5. Manifest reference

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
| `behaviours.blinking` | `false` stops blinking |
| `autoPose` | `false` stops automatic sitting on seats and standing on the floor |
| `credits` | `title`, `author`, `source`, `license`, shown in the page panel |
| `outfit` | Recolourable zones and swatches (see *Outfit colours*) |
| `garments` | Clothes that can be taken off; found automatically when left out (see *Clothes*) |
| `slots` | Per-companion accessory fit tweaks (see *Accessories*) |
| `limits` | This character's joint ranges, replacing the defaults joint by joint: `{ "lShin": { "x": [-5, 140] } }` (see *Joint limits*) |

---

## 6. Making poses

### Pose by hand in the headset (easiest)

1. Reach towards a companion, or point the ray at one. White dots show every point
   you can grab: **hands, feet, elbows, knees, head and chest**. The yellow dot is
   the one a grip will take.
2. Hold **grip** and move it, like you'd move a person:
   - **hand / foot**: the whole arm or leg follows. Turn the controller to turn the hand or foot.
   - **elbow / knee**: the upper arm or thigh swings round to follow.
   - **head**: tilts and turns the neck; turn the controller to turn the head.
     A head you placed stops following you.
   - **chest**: bends the body forward, back or to the side (reach in; the ray
     doesn't grab it, so aiming at the body still carries the companion).
   - **hips** ("whole body"): shifts the whole body away from where the
     companion stands or sits (lean on a wall, slide along the sofa, kneel
     lower); turn the controller to turn or tilt the body. Reach in only.
3. Let go: the joint stays there. Repeat for as many joints as you like.
   With **two controllers** you can hold a different joint in each at once
   (both hands, a hand and the hips, a foot and the head…). A joint already in
   one controller can't be taken by the other: the second grip picks the next
   joint along (its dot turns yellow), and never carries the whole companion off.

   **Anchors** (for walking, kneeling, a hand on a table…): hold the right
   controller next to any joint dot (it turns yellow) and pull
   the **left trigger** to anchor it; again to free it. Nothing needs gripping,
   so nothing moves by accident. With no dot highlighted and the menu open on
   Poses / Animate / Hands / Items, the left trigger anchors the joint you last
   moved. (Grip a joint + trigger on the same controller still works too.)
   With joints shown, the dot a controller is next to (or holding) gets a
   **name tag** (on rigged models with the model's own bone name too).
   Anchored joints get a **blue ring**. Every dot can be anchored: hips, chest,
   head, elbows, knees, hands, feet, and (Joints: Fine / All on a rigged model)
   fingertips, mouth, eyes, hair and other bones.
   - An anchored joint **stays on its spot all the time**: while other joints
     move, while the companion breathes and between keyframes.
   - **The body stops** when its anchors let it go no further. Anchor both
     hands and both feet and pull the hips: arms, legs, spine and pelvis give
     what they can, then the hips stop (red dot, "held by anchors", a pulse in
     the controller). Let go and it stays there.
   - **Downward dog**: grip the hips, tilt and lower them; put the hands on the
     floor; anchor both hands and both feet (fingertips too if you like); then
     pull the hips up and back until they stop.
   - Gripping an anchored companion's body with the ray moves the body as far
     as the anchors allow; it isn't carried off. Placing (trigger on the
     floor) and turning with the stick still move everything, spots included.
     **Free anchors** (Bones tab) lets go of them all.
   - Anchored **fingertips** hold the hand: the arm brings it along and it
     can't be pulled off them.
   - Move the **elbow or knee** of an anchored hand / foot and the hand / foot
     stays put while the elbow / knee swings round it (a hand on a table, a
     foot on the floor). The knee keeps the bend you gave it while you move
     other joints (it no longer snaps back to straight ahead).
   - An anchored **elbow or knee** stays where it is: the upper arm / thigh turns
     to keep it there, and dragging its hand / foot swings the forearm / shin
     round it. An anchored **head** or **chest** stays put (neck / spine bend)
     while you move the hips.
   - An anchored **hand or foot** stays where it is in the room while you move
     other joints: anchor the left foot, grab the hips and move them, and the
     left leg bends to keep the foot planted.
   - The **hips** are anchored by default (the body stays put while you move
     hands and feet, as before). Free them and a hand or foot dragged further
     than it reaches pulls the body after it, while anchored hands / feet hold
     it back. A walk: anchor the left foot, free the hips, drag the right foot
     forward: the body follows over the planted foot. Add a keyframe, swap which
     foot is anchored, repeat.
   - Anchors are per companion and saved with the room. Each **keyframe** keeps
     what was anchored and where: a joint anchored in two keyframes running
     doesn't slide between them while playing (anchored in only one of them it
     lets go / lands). Joints anchored after the first keyframe was added count
     for that one too, if they were on the same spot. Picking a keyframe brings
     its anchors back. Animations saved before v0.14 have none: Edit ▶, anchor,
     Update each keyframe. A new pose: anchored joints take their spots in it.
     An animation plays in place (it loops back to keyframe 1), so a walk is a
     walk on the spot unless you carry the companion.
   **Edit mode** (menu open on Poses, Animate, Hands or Items): the left
   controller's buttons change. **X** undoes the last move (joint, item,
   carry, anchor; up to 30 steps since the pose last changed), **Y** cycles the
   joint dots on → fine → all → off, **left trigger** anchors the last moved
   joint. The menu shows this top right. Close the menu and X / Y select
   companions again.
4. Wrist menu → **Poses** → **Save pose**. It is added as **★ My pose 1** (2, 3…)
   to *every* companion: wireframes, .glb / .vrm / FBX / MMD / XPS models, and
   models you add later. With a saved pose picked: **Update ★** overwrites it
   with how the companion stands now, **Rename** types a new name on the
   menu's keyboard, **Delete** removes it.

Saved poses stay on this device (browser storage, `mr-house:poses`). On the desktop
page, the **Save pose** button under the pose list does the same. Saving while
seated keeps the pose seated: legs you didn't touch still bend down to whatever seat
the companion is on; legs you moved are kept as you placed them (`"fixedLegs": true`).

To ship a saved pose with the site, copy it from the browser console
(`JSON.stringify(mrHouse.customPoses.poses)`) into `public/companions/poses/humanoid.json`.

### Fingers, mouth and eyes (Hands tab, fine joints)

Rigged models with finger bones (VRoid / VRM, Mixamo, MMD, most XPS) can be
posed down to the fingers. Bones are found automatically: fingers by name
(thumb / index / middle / ring / little, 親指 / 人指 / 中指 / 薬指 / 小指), or by
position when they are only numbered; eyes by name (`…Eye…`, 目); the mouth by
a mouth-open shape key (VRM "aa", VRoid `Fcl_MTH_A`, MMD あ, ARKit `jawOpen`),
else a jaw bone. Wireframe companions have none of these.

- **Hands tab**: pick **Left / Right / Both**, then a shape: Straight, Open,
  Relaxed, Fist, Point, Peace, Thumbs up, OK. **Closed / A little / Open** sets
  the mouth, **Eyes ahead** recentres the eyes.
- **Fine joints** (Hands tab, or the wrist panel's **Joints** button, which
  goes on → fine → all → off): the normal joint dots give way to small dots on the
  selected companion's fingertips, chin and eyes. Reach in (about 4 cm) and
  hold grip:
  - **fingertip**: the finger swings round its knuckle; towards the palm
    curls it, sideways spreads it;
  - **chin**: pull down to open the mouth;
  - **eye dot** (just in front of the eyes): move it to aim the eyes.

Like moved joints, these stay until the pose changes, are saved with the room,
and **Save pose** / **Add keyframe** keep them (`"fine"` in the pose:
`{ "lIndex": [curl, spread], "mouth": [open], "eyes": [yaw, pitch] }`; curl 0
straight … 1 bent, spread −1 … 1 towards the thumb, eyes in degrees).
Keyframes blend between them.

### Every other bone (Joints: all)

Press the wrist panel's **Joints** button until it says **all**. The usual
dots work as before, and on the selected companion, near your controller,
you also get the fingertip / chin / eye dots and a **small purple dot for every
other bone** the model has: hair, ponytails, skirt, tail, ears, ribbons, and
fingers the app didn't recognise. Each dot sits at the end of a bone; grip it
(about 4 cm) and the bone swings round its root so the dot follows you.

- No mapping needed: these are the bones the body doesn't drive. Arms, legs,
  spine, head, and recognised fingers / jaw / eyes keep their normal dots.
- **Pink dots** are every other bone the auto-detection skipped: bones between
  body joints (upper chest, shoulders / clavicles), finger segments, the root,
  bones that move no skin (MMD IK helpers), and tips with no child bone. A pink
  dot sits halfway along its bone (or just past a tip). They can be gripped like
  purple ones but may do little, or be partly overridden by the body rig.
  Same-named bones get no dot (poses keep bones by name).
- **Clothes taken off** (Clothes tab): purple and pink dots on bones that only
  move those clothes (a skirt's bones, a jacket's tails) disappear, and come back
  when you put them on again. Same for hidden alternate parts (XPS).
- **Bone groups** (menu **Bones** tab): the dots are grouped by the first word of
  their bone name (`J_Sec_Hair1_01` → Hair, `J_Adj_L_FaceEye` → Face, a prefix
  most bones share such as the character's name is skipped; finger segments and
  fingertips → Fingers; chin and eye dots → Face). Lit = shown: aim and pull the
  trigger to hide a group's dots (e.g. Hair while posing the face), again to show
  it. The list puts the groups with the most dots near your controllers first
  (`near / all`), keeps its order for a few seconds while your hand moves to the
  menu and while the ray is on it, and always lists hidden groups. **Show all**
  brings every group back. Hidden groups are saved with the room, per character.
- **Dots close together** (a hand and its finger segments, a ponytail tip):
  hold the controller there and push the **stick up / down** to step through
  them, nearest first (the wrist panel names the bone: "2/5: …"). The yellow dot
  is the one a grip takes. Works in fine mode too.
- Kept like other moved joints: until the pose changes, with the room, and in
  **Save pose** / keyframes (`"extra": { "boneName": [x, y, z, w] }`). They are
  stored by the model's bone names, so a ★ pose or ▶ animation that moves them
  is saved **for this character only** (`"only": "<package id>"`, marked ● in
  the Poses menu). Poses → **For: …** switches it between this character and
  everyone; on the 2D page, *My poses* has a **For** drop-down per pose.
- Dense models (MMD, VRoid hair) have a lot of dots: only those within 30 cm
  of a controller are drawn.

### Joint limits (how far each joint turns)

Joints stop where a person's would, and with limits on **no joint is ever
shown outside its range**: not when dragged, in a saved pose or keyframe,
half way between two poses, looking at you, or pulled by an anchor or item.
Drag a joint to the end of its range and it stops (the dot turns **red**, the
tag says *at limit*, the controller gives a small buzz). For the odd pose that
needs more, widen that joint in the Rig view, or turn **Limits: on / off**
(menu **Bones** tab, or the Rig view) off everywhere. Poses saved past a limit
are kept as they were saved, but shown inside it while limits are on.

Elbows and knees bend only one way now, like hinges: the shoulder or hip turns
to aim them, so dragging a hand around a held elbow twists the upper arm the
way a real arm would.

**Animations** blend inside the limits: if the short way between two
keyframes would bend a joint the wrong way (an arm swinging up through its
back), it goes the long way round; the Animate tab says so in yellow
("Limits · 2→3: left shoulder goes the long way round"). Keyframes posed past
a limit are shown inside it.

**Rig view** (2D page: **Rig…** in the selected bar, or ⋯ → *Rig view: joint
limits…*), made for the phone:

- The character on its own stage with a dot on every joint (blue = its left,
  red = right, green = middle). One finger turns the view, pinch zooms, two
  fingers pan; tap a dot (or a name in the **Bones** tree) to pick a joint.
- Per joint, three coloured ranges, each drawn on the model as an arc from the
  joint: **red** bend forward / back (elbows, knees: bent / over-straight),
  **blue** out / in (lean left / right for spine, neck, head), **green**
  twist. Angles are degrees from standing, measured against the joint above.
- **from / to** sliders set the range (saved straight away, used by every
  companion of that character in the room). **Try** turns the joint in the
  Rig view only, to see a value; it turns red outside the range. **Stand
  again** clears the Try values.
- **Default** puts the joint back; **Copy to right …** mirrors it onto the
  other side (its limits, its Location and its unlocked Animate moves; the
  side-to-side direction flips); **All defaults** resets the character. Changed joints are
  marked • in amber.
- **Every bone** of a rigged model is in the tree and on the stage, not just the
  body joints: fingers, eyes, jaw, hair, skirt, ribbons… (smaller dots, under
  their real bone names). A branch with bones below shows **▸ n**: tap it to
  open it (tapping a dot opens the branch down to it). These minor bones have
  the same three ranges, measured in the bone's own frame from its rest pose
  (+Y along the bone): swing front / back, swing sideways, twist. Defaults are
  wide guesses by group (fingers, face, everything else). They hold when you
  drag the bone by its purple / pink dot in the headset ("All" joints). Fingers,
  jaw and eyes also move by fingertip curl / spread (Fine joints) and hand
  shapes: those follow the ranges **you** set here; the default guesses don't
  hold them back.
  **Copy to …** finds the other side's bone by name (L/R, Left/Right, 左/右).
  Bones above the hips (a root bone) move the whole body: listed, no limits.
- **Limits: on / off** (top bar) is the same switch as the headset's Bones tab.
  On: **Try** stops each joint at its range (as posing by hand does in the
  headset), and narrowing a range pulls a Try back inside. Off: joints turn
  freely and a Try past its range shows red.
- **Location** (rigged models, under the three ranges): move the picked bone
  up to **±40 mm** left / right, up / down, back / front (the character's own
  directions as it stands, ½ mm steps). The skin round it and every bone below
  it move with it, and it rides with its parent as the character moves. Saved
  straight away for that character, so every copy in the room and in the
  headset uses it; it goes in **Export** too. **Back to where the model has
  it** undoes one bone; **All defaults** undoes every bone and limit.
- **Animate moves** (under Location): every bone is **locked** from moving
  (it can only turn) until you unlock an axis here. Tap 🔒 **Left / right**,
  **Up / down** or **Back / front** to unlock it (starts at ±40 mm), then set
  how far each way with the two sliders (up to 100 mm, from where the bone
  sits). A coloured line on the model shows the range (red left / right,
  green up / down, blue back / front). Tap 🔓 to lock it again. In the headset,
  **Animate → Move bones** then shows only these bones.
- **Dots: on / off** (top bar) hides every bone dot so you can see the skin;
  pick joints from the tree instead (the arcs still show the picked one).
  Remembered in this browser. Dots and arcs also hide while you hold any
  slider, and come back when you let go.
- **Controls**: the chin (mouth open, by jaw bone or face shape) and eye
  direction, the purple dots of the headset's Fine joints, are listed under
  the head with sliders to try them. They are values, not bones, so they have
  no ranges to set.
- Branches that lead to body joints (a root / centre bone above the hips)
  start open, so every bone on the way is listed.
- **Clothes** (models with separate clothes): a button per garment, starting
  as the character is dressed in the room. Tap one to take it off in the Rig
  view and its bones (skirt flaps, ribbons, coat tails…) leave the tree and the
  stage, so the list is shorter; **All on** brings them back. Only the Rig view
  changes: the character in the room keeps its clothes (use the Clothes tab in
  the headset for that).
- Limits are kept in the browser you set them in. To use the phone's limits in
  the headset: **Export** (the phone's share sheet, or a download), send the
  file to yourself, then in the headset's Rig view **Import…** and pick it.
  A file made for another character asks before it's used.

For a built-in or published character, put the ranges in its manifest as
`limits` (same shape as the exported file's `limits`).

### Animations (Animate tab)

Make your own looping movement, like the built-in wave:

1. Wrist panel → **Animate**.
2. Pose the companion (grip joints, or pick a pose), then **Add keyframe**.
3. Change the pose, **Add keyframe** again. Repeat for as many as you like.
4. Pick a keyframe number to set its times: **Move in** is how long the move
   into it takes (keyframe 1's is the move back from the last one, so it
   loops), **Hold** how long it stays still. ± changes them by 0.1 s.
   Picking a keyframe also shows it, so you can re-pose it and press
   **Update from pose**, or **Delete keyframe**.
   **Copy → next** puts a copy of it (times and sound too) right after it,
   **Copy → end** makes the copy the last keyframe; the copy is then picked.
   **◀ Move earlier / Move later ▶** change its place in the order.
5. **▶ Play** to watch it (change times while it plays), **■ Stop**,
   **Save animation**. It is added as **▶ My animation 1** for every companion,
   in the Poses list and on A/B. **Delete** removes it like a saved pose.

**Ghosts:** while you pose, faint stick figures show the neighbouring
keyframes so you can see how far each joint will travel. Right after **Add
keyframe**, a **pink** ghost shows the keyframe you just added (you're posing
the next one). With a keyframe number picked, pink is the keyframe before it and
**green** the one after. The **Ghosts** button (next to Delete keyframe) cycles
before + after → before only → off. They hide while the animation plays.
Each ghost also has **pointers** (a stick with a cone) for which way the head
faces, the fingers point (with a short stub for the palm), the toes point and,
on rigged models with eye bones, where the eyes look. On rigged models every
other bone a keyframe moved (fingers, jaw, eyes, hair, skirt…), however
little, is drawn as thin sticks; a bone moved in either ghost shows in both, so
you can compare. **Bones filter** (top right of the Animate tab) shows the bone
groups without leaving the animation: hiding a group hides its dots *and* its
ghost bones (Face also hides the eye pointer). **◀ Keyframes** goes back.
**Items…** (next to it) puts items on the companion for the whole animation
(see Items below).

**Move bones** (top of the Animate tab, rigged models): bones you unlocked
for moving in the Rig view (Location → Animate moves) get an orange dot and a
coloured line along each unlocked direction, over its range; every other dot
hides. Grip a dot (or aim at it) and the bone slides only along its line(s),
stopping at the ends; a tag shows how far in mm. Add keyframe / Update keeps
it, keyframes blend between moves, X undoes. Leaving the Animate tab (or
pressing it again) goes back to the usual joints. Poses with moved bones are
kept for that character only.

**Item track…** (top of the Animate tab): keyframe an item on its own and
let joints follow it, instead of moving the hand and letting the item ride
along.

1. Pick the item. One the companion is already holding comes off its spot
   where it is, and the hand that held it is linked to it; any other item
   appears in front of the chest.
2. **Link joints**, then point at a joint dot (yellow) and pull the trigger to
   link it (again: unlink). Hands, feet, elbows, knees, head, chest and hips
   can be linked; on a rigged model also fingertips, mouth, eyes (Joints:
   Fine) and hair / other bones (Joints: All). Each keeps where it is next to
   the item, and hands, feet, head and hips also turn with it. Linked hips
   carry the whole body (sit on a swing, ride a board). An orange line shows
   each link.
3. Grip the item's orange dot and move it: linked joints follow as far as
   they reach (joint limits hold). **Add keyframe** / **Update** keeps where
   the item is; picking a keyframe puts it back there. Grip a linked joint to
   move it: it stays linked from its new place.

Everything not linked animates from the keyframes as usual. While playing,
the item slides between keyframes with the same easing as the joints, and
the linked joints reach for it every frame. Ghosts show the item (a pointer)
at the keyframes before and after. **Remove track** takes it away; picking
another item swaps it and keeps the path and links. The track is saved with
the animation (Edit ▶ brings it back).

**Linked is anchored to the item.** A linked wrist or fingertip stays exactly
where it is on the item; the arm takes up the breathing, and hips or chest you
move stop where the linked hand can't follow.

**Anchors bound the chain.** A linked hand the arm can't reach bends the
spine towards the item (unless the chest is anchored); if it still can't
reach and the hips aren't anchored, the whole body follows, while anchored
hands / feet / head / chest stay planted (e.g. anchor a foot and free the
hips: reaching for the item leans and steps the body over that planted
foot). An anchored joint stays on the spot where you anchored it — the same
spot in every keyframe and while playing; grip it, move it and let go to give
it a new spot. Anchors win over links: the body is pulled back so anchored
feet keep reaching the floor, linked hips only turn the body about the
vertical while a foot is anchored, and a linked knee / elbow of an anchored
foot / hand only sets which way it bends. Anchor with Link joints off: the
left trigger on a dot. The anchors in force are listed in the Item track
panel and saved with the animation; Edit ▶ puts them back.

Joint dots keep the same size to your eye however close you get (they are
sized for about 1 m away), in the headset and in the Rig view when you zoom.

To change a saved animation: pick it in the Poses tab and press **Edit ▶**
(or, with no keyframes in progress, pick it under "Or change a saved one" in
the Animate tab). Its keyframes load; change them as above, then **Save
changes** (same name, same place) or **Save as new**. **Cancel** leaves it as
it was.

### Sound library, names and sounds

**Sound library** (2D page side panel, above My poses). Every sound you use
lives here, by name, in this browser on this device (IndexedDB, like My models).
- **Add sounds…** takes audio files (.mp3, .wav, .ogg, .m4a; up to 20 MB each,
  several at once). The picker lists every file; one that isn't a sound the
  browser can play is refused with a message. The same file added twice is kept
  once; another file with the same name becomes "name 2".
- **● Record** uses the microphone (up to 15 s; **■ Stop** when done). It is
  saved as "Recording hh-mm-ss".
- **▶** plays a sound so you can hear it (again, or **■**, stops it). Rename it
  by typing a new name and pressing Enter: poses, animations and keyframes that
  use it follow. **Delete** removes it, and anything that used it has no sound
  (it asks first and says how many that is). Each row shows its length, size and
  where it is used.
- Sounds you gave a pose before the library existed are in it already.

**Use them.** A sound can go on:
- a whole **pose or animation** you saved (★ / ▶): a still pose plays it once
  when a companion takes the pose, an animation each time it loops back to
  keyframe 1. On the page: **My poses, animations & sounds**, **♪ From library…**
  (or **♪ Sound…** to add a new file straight onto it, **✕♪** to remove). In the
  headset: Poses tab, pick the pose, **♪ Sound…**.
- a single **keyframe**, while you make or change an animation: Animate tab, pick
  the keyframe, **♪ Sound…**. It plays when the animation reaches that keyframe
  (when the move into it ends), every loop, and also while you press ▶ Play to
  preview. It is saved with the animation (**Update from pose** keeps it).

In the headset both pickers show the library: **▶** next to a name plays it so
you can test before choosing, the name picks it, **● Record** makes a new one,
**No sound** clears it (the sound stays in the library). Ten or more sounds go
over pages (◀ ▶).

Sounds come from the companion's head. They only play in mixed reality (the 2D
page stays quiet; ▶ in the library always plays). Wrist panel → **Sound: off**
mutes pose and keyframe sounds. Poses with a sound show ♪ in the Poses tab.
Rename a pose or animation by typing a new name in its row and pressing Enter.

In a pose file an animation is a pose with `"frames"`: a list of
`{ "joints": {...}, "offset": [x, y, z], "blend": seconds, "hold": seconds, "sound": "name" }` (`sound` optional: a library sound that plays when the keyframe is reached).

### Items to hold or wear (Items tab, My items)

A shared shelf of items every companion can use. Built in: phone, mug,
coffee cup, book, umbrella. Add your own on the 2D page under **My items**:
the same files as characters (.glb, .vrm, .fbx, .pmx/.pmd, .xps, or a
.zip / .7z / .rar with one; from an archive with several models the biggest
is used). They stay in this browser on the headset, never in the repo. Files
in centimetres or millimetres are scaled to metres; items are real size and
scale with each companion's height.

In the headset: wrist menu → **Items** → pick where (left / right hand,
head, neck, chest, back, hip, wrists, feet) → pick the item (**Empty** takes
it away). Holding something leaves the fingers as they are: shape them
yourself (Hands tab, fine joints).

**Colour:** with an item at the picked spot, a row of colour swatches shows
under the shelf; **Own** puts its own colours back. Built-in items repaint
their main part (phone case, mug, cup sleeve, book cover, umbrella canopy);
your own items are tinted, keeping their texture. The colour belongs to the
item, so every copy of it (on any companion, or in the room) changes
together. Kept on this headset.

**Size:** next to the item's name, **−** / **+** step its size from ×0.1 to
×2 (×1 puts it back). It shrinks or grows about the hand, so it stays held.
Like colour, the size belongs to the item: every copy changes together.

- **Grip an item** by the **orange dot** in its middle to nudge it (move and
  turn it). Only the dot counts, and a joint nearer the controller wins, so
  items don't get in the way when you pose.
- **Let go next to a bone** to move it there: any body joint, and on rigged
  models every other bone too (hair, tail, ears: the purple and pink dots).
  Let go next to another companion to hand it over. Away from every bone, it
  is put down **in the room** where you let go.
- **Link it to any bone** (place it in space, then say which bone it follows):
  while gripping an item, an **orange line** runs from it to the bone it will
  link to, with the bone's name on a tag. Push the **stick up / down** to step
  through every bone within half a metre (nearest first, then "the room").
  Let go: the item stays exactly where you put it and from then on moves with
  that bone.
- **Save pose** keeps which items are where and how they were nudged
  (per pose). A pose with no items saved in it (the built-in ones, older
  ★ poses) leaves what is held alone. A pose with an item on the model's
  own bone is kept for that character only, like moved hair.
- **Animations**: items belong to the **whole animation**, not to single
  keyframes. Each item rides on its bone through every keyframe, so it never
  blinks out between them. Add, move or remove one at any time while making
  or editing an animation (Animate tab → **Items…**, the Items tab, or by
  grip), with any keyframe picked: every keyframe gets it. Older animations
  that kept items per keyframe still play as they were; **Edit ▶** turns them
  into whole-animation items (each item where it first appeared).

**In the room** (a cup on your real table): Items → **Room** → pick an item:
it appears half a metre in front of you. Grip its orange dot to move it
anywhere; let go next to a companion's hand or any bone to give it to them.
**Empty** (with Room picked) clears the room. Room items are saved with the
room (real size, not tied to anyone).

### Pose files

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

- **Joints:** `hips`, `spine`, `neck`, `head`, `lUpperArm`, `lForearm`, `rUpperArm`, `rForearm`,
  `lThigh`, `lShin`, `lFoot`, `rThigh`, `rShin`, `rFoot`. `l` is the companion's left.
- **Directions:** the companion faces forward. A negative `x` swings a limb forward.
  For arms, `z` lifts them out to the side: positive for the left arm, negative for the right.
- **Extras:**
  - `"seated": true` sits on the surface, and the legs bend down to the floor automatically
  - `"seatDepth"` sets how far forward the feet go when seated, in metres (default 0.45)
  - `"hipsHeight"` sets the hip height for non-seated poses (0.95 standing, 0.11 lying down)
  - `"lookWeight"` sets how much the head follows you, from 0 to 1
  - `"animate"` loops a joint movement (`axis`, `amplitude` in degrees, `speed`)
  - `"fixedLegs": true` (seated poses) keeps the leg angles as written instead of fitting them to the seat
  - `"offset": [x, y, z]` shifts the whole body from its anchor (in body heights / 1.75 m; x = its left, z = forward)
  - `"items": { "rHand": { "id": "mug", "at": [0, 0.02, 0], "turn": [0, 90, 0] } }` puts items on spots
    (`lHand`, `rHand`, `head`, `neck`, `chest`, `back`, `hips`, `lUpperArm`, `lForearm` (wrist), `lThigh`, `lShin` (ankle), `lFoot`, and the `r…` ones,
    or `x:<bone name>` for a model's own bone); `at` metres for a 1.65 m person, `turn` degrees; `{}` = empty hands

Put a pose in a companion's manifest to give it to that companion only. To give it
to every companion, add it to `public/companions/poses/humanoid.json` and add its
name to the `order` list there.

**Tip:** tune poses in the desktop preview. Open the site on a computer, pick
the pose from the dropdown, adjust the numbers and reload.

Built-in poses: Stand, Wave, Point, Arms crossed, Thinking, Relaxed, Sit,
Sit & wave, Sit back, Lie down.

---

## 7. Controls (for reference)

| Control | Action |
| --- | --- |
| Trigger / pinch at a surface | Move the selected companion there (sits on seats 25–85 cm high, stands on the floor) |
| Trigger at a companion | Nothing special: the ray goes through, the trigger places at the surface behind (select with X / Y or ◀ ▶) |
| Grip (hold) at a companion | Carry it. Stick up/down pushes/pulls, left/right turns. Release to drop |
| Grip (hold) on a joint | Hand, foot, elbow, knee, head, chest or hips (whole body) (controller next to it, or the ray on it; dots show them; stick pushes/pulls when using the ray). Moves it like a person; turning the controller turns a hand, foot or head. It stays when you let go and is saved with the room; a pose change resets it. Poses menu → Save pose keeps it for every companion |
| Grip (hold) on an item's orange dot | Nudge it (move / turn). Let go next to any bone (hair, tail…) or another companion to move it there; away from all, it goes down in the room |
| Thumbstick left/right | Turn the selected companion |
| Thumbstick up/down (Joints fine / all) | Step through dots that sit close together; the yellow one is what grip takes |
| A / B | Next / previous pose |
| X / Y | Select the next / previous companion in the room (yellow ▼ over it). Add / remove characters in the wrist menu's **Room** tab |
| Left trigger with a yellow (highlighted) dot | Anchor / un-anchor that joint (any dot). No dot highlighted: places as usual |
| Edit mode (menu on Poses / Animate / Hands / Items): X / Y / left trigger | **X** undo the last move · **Y** joint dots on → fine → all → off · **left trigger** anchor / un-anchor the highlighted joint, else the last moved one |
| Grip a joint + trigger (same controller) | Anchor / un-anchor it: **any joint**. Anchored joints have a blue ring. See *Anchors* above |
| Right stick click | Turn the companion to face you |
| Grip on two joints | Each controller holds its own joint, so you can pose two at once |
| Wrist **Joints** button | on → **fine** (fingertips, chin, eyes of the selected companion; reach in and grip) → **all** (the usual dots plus fine dots, a purple dot on every free bone: hair, skirt, tail…, and pink dots on the bones that skips) → off |
| Left stick click | Hide / show the wrist panel (and the menu) |
| Right ray + trigger on the wrist panel | **◀ ▶** pick which companion the controls act on (a yellow ▼ floats over it; numbers over each when there are several). **Poses / Animate / Room / Extras / Outfit / Clothes** open the full menu in the wrist panel's place. **Hide** hides the selected companion (it stays in the room, saved as hidden; selection moves on), **Show all** brings everyone back. **Joints** goes on → fine → all → off. **Hands** turns hand-tracking gestures on / off (off: a pinch only clicks menu buttons; controllers are not affected). **Sound** mutes pose sounds. **Exit MR** goes back to the page |
| Menu tabs (on the wrist) | **Room** (pick a companion, Hide / Show, Show all, Rename, remove from the room, add a chosen character), **Poses**, **Animate**, **Hands** (hand shapes, mouth, eyes, fine joints), **Extras** (accessories), **Outfit**, **Clothes** |
| Right ray + trigger on the menu | Choose; **✕** goes back to the wrist panel. Put both controllers down and the wrist panel and menu hide; pick a controller up to get them back |
| Rename (Room / Poses tabs) | A keyboard on the menu: ABC/abc, Space, ⌫, Clear, OK |

## 8. Offline and installing on the Quest

The app keeps a copy of itself in the browser (a service worker), so after the first visit it opens with no
connection. Everything you add (My models, items, poses, sounds, limits) already lives on the headset.

- **Install as an app:** open the page in Quest Browser, wait for **· works offline** next to the version, then
  use the browser's **Install** option (address bar / ⋯ menu). It appears in your app library as **MR House**
  and opens full screen. Mixed reality works the same.
- **Updates:** when you're online the app checks for a new build at start, when you come back to it and every
  30 minutes. A new build downloads in the background and a green **Update ready: vX.Y.Z** bar appears on the
  2D page; **Reload now** switches to it. Nothing switches on its own, and never while you're in MR.
- **Storage:** the app asks the browser to keep its storage even when space runs low. An installed app may keep
  its own storage separate from the browser tab; if My models look empty in the installed app, add them there.
- **Offline limits:** only the app itself is saved. New character files still come from the headset's own storage
  (that works offline too).
- For developers: `tools/offline-plugin.js` writes `dist/sw.js` after each build (file list + version);
  `src/core/Offline.js` is the page side; `?nosw` on the URL skips the service worker. Icons:
  `node tools/make-icons.mjs` → `public/icons/`.
