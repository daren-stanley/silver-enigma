/**
 * Bone groups: the purple / pink dots (and fingertip / face dots) sorted by
 * the first meaningful part of their bone name, so a whole group can be
 * hidden while posing another ("Hair" while moving "Face" bones).
 *
 * "J_Sec_Hair1_01" → Hair, "J_Adj_L_FaceEye" → Face, "mixamorig:LeftHandIndex1"
 * → Hand, "前髪1" → 前髪, "Chizuru_Skirt_B_02" → Skirt (a prefix shared by
 * most bones is dropped).
 */

// Tokens that never name a group: rig prefixes, sides, filler words.
const NOISE = new Set([
  'j', 'jnt', 'joint', 'sec', 'adj', 'bip', 'bip01', 'bip001', 'def', 'org', 'mch', 'mixamorig', 'valvebiped',
  'bone', 'bones', 'b', 'cf', 'ctrl', 'ik', 'fk', 'root', 'x', 'l', 'r', 'left', 'right', 'lf', 'rt', 'lt',
  'c', 'm', 'mid', 'center', 'centre', 'end', 'tip', 'top', 'base', 'twist', 'roll', 'helper', 'aux', 'sub',
  'ex', 'd', 'dummy', 'null', 'grp', 'group', 'the', 'of', 'and', 'nub'
]);
// Words that describe the next one ("UpperArm", "FrontHair"): the next one names the group.
const ADJ = new Set(['upper', 'lower', 'fore', 'front', 'back', 'inner', 'outer', 'side', 'long', 'short', 'big', 'small']);
// Finger segments all go in one group with the fingertip dots.
const FINGER = new Set(['thumb', 'index', 'middle', 'ring', 'little', 'pinky', 'pinkie', 'finger', 'fingers']);
const SIDE_CJK = /^[左右]|[左右]$/g;

/** Name → tokens: split on separators, camelCase and digits; lower case. */
function tokens(name) {
  return String(name)
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[\s_.:|\-\d]+/)
    .filter(Boolean)
    .map(t => t.toLowerCase());
}

function label(token) {
  return /^[a-z]/.test(token) ? token[0].toUpperCase() + token.slice(1) : token;
}

/**
 * Group keys for a list of bone names: Map name → group label. Leading
 * tokens shared by at least 70% of the names (a model's own prefix) are
 * skipped, then noise tokens; the first one left names the group.
 */
export function groupBones(names) {
  const lists = names.map(name => [name, tokens(name)]);
  const shared = new Set();
  if (lists.length >= 4) {
    for (let round = 0; round < 3; round++) {
      const counts = new Map();
      for (const [, list] of lists) {
        const rest = list.filter(t => !NOISE.has(t) && !shared.has(t));
        if (rest[0] !== undefined) counts.set(rest[0], (counts.get(rest[0]) ?? 0) + 1);
      }
      const top = [...counts].sort((a, b) => b[1] - a[1])[0];
      // A shared prefix only counts if something else follows it in most names.
      const followed = top && lists.filter(([, list]) => {
        const rest = list.filter(t => !NOISE.has(t) && !shared.has(t));
        return rest[0] === top[0] && rest.length > 1;
      }).length;
      if (!top || top[1] < lists.length * 0.7 || followed < top[1] * 0.9) break;
      shared.add(top[0]);
    }
  }
  const out = new Map();
  for (const [name, list] of lists) {
    const rest = list.filter(t => !NOISE.has(t) && !shared.has(t));
    let pick = ADJ.has(rest[0]) && rest[1] ? rest[1] : rest[0];
    if (pick && /[^\x00-\x7f]/.test(pick)) pick = pick.replace(SIDE_CJK, '') || pick;
    const finger = list.some(t => FINGER.has(t)) || /指/.test(name);
    out.set(name, finger ? 'Fingers' : pick ? label(pick) : 'Other');
  }
  return out;
}

/** Fingertip / chin / eye dots (fine joints) by group. */
export function fineGroup(key) {
  return key === 'mouth' || key === 'eyes' ? 'Face' : 'Fingers';
}
