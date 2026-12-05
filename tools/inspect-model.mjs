#!/usr/bin/env node
/**
 * Check a .glb before using it as a companion:
 *   node tools/inspect-model.mjs path/to/model.glb
 * Prints the model's licence info (if embedded), whether it has a skeleton,
 * and which bones the app will use for each joint. If something is missing,
 * it shows the "bones" block to paste into the manifest.
 */
import { readFileSync } from 'node:fs';
import { JOINTS, mapBones, sanitizeName, vrmJointNodes, vrmMeta } from '../src/companions/types/boneMap.js';

const file = process.argv[2];
if (!file) { console.error('Usage: node tools/inspect-model.mjs model.glb'); process.exit(1); }
const data = readFileSync(file);
if (data.toString('ascii', 0, 4) !== 'glTF') { console.error('Not a .glb or .vrm file. Export it from Blender as glTF Binary (.glb).'); process.exit(1); }
const jsonLength = data.readUInt32LE(12);
const gltf = JSON.parse(data.toString('utf8', 20, 20 + jsonLength));

const mb = (data.length / 1048576).toFixed(1);
console.log(`File: ${file} (${mb} MB)`);
const extras = gltf.asset?.extras ?? {};
const vrm = vrmMeta(gltf);
if (vrm) {
  console.log(`VRM ${vrm.version}: "${vrm.title ?? '?'}" by ${vrm.author || '?'}\n  licence: ${vrm.license || '?'}`);
} else if (extras.title || extras.author || extras.license) {
  console.log(`Credits: "${extras.title ?? '?'}" by ${extras.author ?? '?'}\n  licence: ${extras.license ?? '?'}\n  source:  ${extras.source ?? '?'}`);
} else console.log('Credits: none embedded. Note the author and licence yourself.');
console.log(`Animations: ${gltf.animations?.length ?? 0} (not needed; poses come from the pose library)`);

const skin = gltf.skins?.[0];
if (!skin) { console.error('\n✗ No skeleton. The model must be rigged (e.g. auto-rig it with Mixamo, then convert to .glb).'); process.exit(1); }
const nodes = gltf.nodes.map(n => ({ name: sanitizeName(n.name), children: [] }));
gltf.nodes.forEach((n, i) => (n.children ?? []).forEach(c => { nodes[c].parent = nodes[i]; nodes[i].children.push(nodes[c]); }));
const bones = skin.joints.map(i => nodes[i]);
const vrmNodes = vrmJointNodes(gltf) ?? {};
const { map, missing } = mapBones(bones, Object.fromEntries(Object.entries(vrmNodes).map(([j, i]) => [j, nodes[i].name])));
if (vrmJointNodes(gltf)) console.log('\nBones come from the VRM humanoid table.');
console.log(`\nSkeleton: ${bones.length} bones`);
for (const joint of JOINTS) console.log(`  ${joint.padEnd(10)} ${map[joint]?.name ?? '✗ not found'}`);
if (missing.length) {
  console.log(`\n✗ Could not find: ${missing.join(', ')}. Add a "bones" block to the manifest, e.g.`);
  console.log(JSON.stringify({ bones: Object.fromEntries(missing.map(j => [j, 'BoneNameFromList'])) }, null, 2));
  console.log('\nAll bone names:\n  ' + bones.map(b => b.name).join('\n  '));
  process.exit(1);
}
console.log('\n✓ Ready to use with "runtime": "glb-humanoid".');
if (data.length > 15 * 1048576) console.log('! Over 15 MB: consider shrinking textures so it loads quickly on Quest.');
