/**
 * Works out which bones of a rigged model are the hips, spine, arms, legs…
 * so poses can drive any humanoid .glb without hand-written bone lists.
 *
 * Works on any tree of { name, parent, children } nodes, so it runs both on
 * three.js bones in the browser and on a parsed .glb in tools/inspect-model.mjs.
 *
 * Strategy: find the bones that are easy to recognise by name (hips, neck,
 * head, hands, feet), then take the arm and leg bones from their parents:
 * forearm = parent of hand, upper arm = parent of forearm, and so on. That
 * copes with Mixamo ("LeftUpLeg/LeftLeg"), VRoid ("J_Bip_L_UpperLeg") and
 * Sketchfab/FBX exports ("Left leg_087") alike.
 */

export const JOINTS = [
  'hips', 'spine', 'neck', 'head',
  'lUpperArm', 'lForearm', 'lHand', 'rUpperArm', 'rForearm', 'rHand',
  'lThigh', 'lShin', 'lFoot', 'rThigh', 'rShin', 'rFoot'
];

const FINGER = ['finger', 'thumb', 'index', 'middle', 'ring', 'little', 'pinky'];

/** Same rule three.js GLTFLoader uses for node names. */
export function sanitizeName(name) {
  return String(name ?? '').replace(/\s/g, '_').replace(/[[\].:/]/g, '');
}

// MikuMikuDance (MMD / PMX) bone names, common in anime models. Longest first.
const MMD_WORDS = [
  ['センター', ' hips '], ['上半身', ' upper body '], ['下半身', ' lower body '],
  ['手首', ' hand '], ['足首', ' foot '], ['つま先', ' toe '], ['首', ' neck '], ['頭', ' head '],
  ['ひじ', ' elbow '], ['肘', ' elbow '], ['ひざ', ' knee '], ['膝', ' knee '], ['腕', ' arm '], ['足', ' leg '],
  ['人差指', ' index finger '], ['親指', ' thumb finger '], ['人指', ' index finger '], ['中指', ' middle finger '], ['薬指', ' ring finger '], ['小指', ' little finger '],
  ['両目', ' both eyes '], ['あご', ' jaw '], ['顎', ' jaw '], ['目', ' eye '],
  ['捩', ' twist '], ['先', ' end '], ['ＩＫ', ' ik '], ['左', ' left '], ['右', ' right ']
];

export function tokens(name) {
  let text = String(name ?? '');
  for (const [word, english] of MMD_WORDS) text = text.split(word).join(english);
  return text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(t => t && !/^\d+$/.test(t));
}

function side(t) {
  if (t.includes('left') || t.includes('l')) return 'l';
  if (t.includes('right') || t.includes('r')) return 'r';
  return null;
}

const has = (t, ...words) => words.some(w => t.includes(w));
const isEnd = t => has(t, 'end', 'top', 'tip', 'nub');

function walk(roots) {
  const out = [];
  const visit = node => { out.push(node); node.children?.forEach(visit); };
  roots.forEach(visit);
  return out;
}

function upPastTwist(node) {
  while (node && has(tokens(node.name), 'twist', 'roll')) node = node.parent;
  return node;
}

/**
 * @param bones  every bone (or node) of the skeleton
 * @param overrides  optional { joint: boneName } from the manifest
 * @returns { map: {joint: node}, missing: [joint] }
 */
export function mapBones(bones, overrides = {}) {
  const set = new Set(bones);
  const roots = bones.filter(b => !set.has(b.parent));
  const ordered = walk(roots).filter(b => set.has(b));
  const find = test => ordered.find(b => test(tokens(b.name)));
  const map = {};

  map.hips = find(t => has(t, 'hips', 'hip', 'pelvis') && !side(t));
  map.neck = find(t => t.includes('neck') && !isEnd(t));
  map.head = find(t => t.includes('head') && !isEnd(t));
  for (const s of ['l', 'r']) {
    map[`${s}Hand`] = find(t => has(t, 'hand', 'wrist') && side(t) === s && !has(t, ...FINGER) && !isEnd(t));
    map[`${s}Foot`] = find(t => has(t, 'foot', 'ankle') && side(t) === s && !has(t, 'toe') && !isEnd(t));
    map[`${s}Forearm`] = upPastTwist(map[`${s}Hand`]?.parent);
    map[`${s}UpperArm`] = upPastTwist(map[`${s}Forearm`]?.parent);
    map[`${s}Shin`] = upPastTwist(map[`${s}Foot`]?.parent);
    map[`${s}Thigh`] = upPastTwist(map[`${s}Shin`]?.parent);
  }
  // MMD rigs often skin the legs to "D" (deform) copies of the leg bones
  // (左足D, 左ひざD, 左足首D) that follow the IK-driven ones; drive those.
  for (const joint of ['lThigh', 'lShin', 'lFoot', 'rThigh', 'rShin', 'rFoot']) {
    const d = map[joint] && bones.find(b => b.name === `${map[joint].name}D`);
    if (d) map[joint] = d;
  }
  // The bone where the legs and the neck branch apart. Usually the hips; in
  // MMD rigs it sits between "センター" (hips) and "上半身"/"下半身".
  let fork = null;
  if (map.neck && map.lThigh) {
    const above = new Set();
    for (let node = map.neck; node; node = node.parent) above.add(node);
    for (let node = map.lThigh.parent; node; node = node.parent) if (above.has(node)) { fork = node; break; }
  }
  map.hips ??= fork;
  // Spine: the fork's child on the way up to the neck (so bending the spine
  // never moves the legs).
  const spineRoot = fork ?? map.hips;
  for (let node = map.neck; node && node.parent; node = node.parent) {
    if (node.parent === spineRoot) { map.spine = node; break; }
  }

  for (const [joint, name] of Object.entries(overrides ?? {})) {
    const wanted = sanitizeName(name);
    const bone = bones.find(b => b.name === name || b.name === wanted);
    if (bone) map[joint] = bone;
  }
  const missing = JOINTS.filter(joint => !map[joint]);
  return { map, missing };
}

// VRM humanoid bone names for each joint (same in VRM 0.x and 1.0).
const VRM_BONES = {
  hips: 'hips', spine: 'spine', neck: 'neck', head: 'head',
  lUpperArm: 'leftUpperArm', lForearm: 'leftLowerArm', lHand: 'leftHand',
  rUpperArm: 'rightUpperArm', rForearm: 'rightLowerArm', rHand: 'rightHand',
  lThigh: 'leftUpperLeg', lShin: 'leftLowerLeg', lFoot: 'leftFoot',
  rThigh: 'rightUpperLeg', rShin: 'rightLowerLeg', rFoot: 'rightFoot'
};

/**
 * A .vrm is a .glb whose JSON names its humanoid bones (VRMC_vrm for VRM 1.0,
 * VRM for 0.x). Returns { joint: nodeIndex } for the joints it lists, or null
 * for a plain .glb.
 */
export function vrmJointNodes(json) {
  const v1 = json.extensions?.VRMC_vrm?.humanoid?.humanBones;
  const v0 = json.extensions?.VRM?.humanoid?.humanBones;
  if (!v1 && !v0) return null;
  const nodeOf = bone => (v1 ? v1[bone]?.node : v0.find(b => b.bone === bone)?.node);
  const out = {};
  for (const [joint, bone] of Object.entries(VRM_BONES)) {
    const node = nodeOf(bone);
    if (Number.isInteger(node)) out[joint] = node;
  }
  return out;
}

/** VRM credits and licence ({ version, title, author, license } or null). */
export function vrmMeta(json) {
  const v1 = json.extensions?.VRMC_vrm?.meta;
  if (v1) {
    return {
      version: '1.0', title: v1.name, author: (v1.authors ?? []).join(', '),
      license: [v1.licenseUrl, v1.commercialUsage && `commercial use: ${v1.commercialUsage}`,
        v1.allowRedistribution !== undefined && `redistribution: ${v1.allowRedistribution ? 'allowed' : 'not allowed'}`].filter(Boolean).join('; ')
    };
  }
  const v0 = json.extensions?.VRM?.meta;
  if (v0) {
    return {
      version: '0.x', title: v0.title, author: v0.author,
      license: [v0.licenseName, v0.otherLicenseUrl, v0.commercialUssageName && `commercial use: ${v0.commercialUssageName}`].filter(Boolean).join('; ')
    };
  }
  return null;
}
