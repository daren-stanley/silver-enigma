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
const magic = data.toString('latin1', 0, 4);
if (magic === 'PK\x03\x04' || magic === 'PMX ' || magic.startsWith('Pmd')) {
  await inspectMmd(data, magic);
  process.exit(0);
}
if (magic === 'Kayd' || /^\s*; FB/.test(data.toString('latin1', 0, 8))) {
  console.log(`File: ${file} (${(data.length / 1048576).toFixed(1)} MB)\nFBX model. This tool can't read FBX; add it through My models, which checks the bones (and shows the bone form if needed).`);
  process.exit(0);
}
if (magic !== 'glTF') { console.error('Not a .glb, .vrm or MMD (.pmx / .zip) file. Export it from Blender as glTF Binary (.glb).'); process.exit(1); }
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

/** MMD: a .pmx/.pmd, or a .zip holding one. Prints name, size and the bones the app will use. */
async function inspectMmd(data, magic) {
  const { MMDParser } = await import('three/examples/jsm/libs/mmdparser.module.js');
  let bytes = new Uint8Array(data);
  if (magic === 'PK\x03\x04') {
    const { unzipSync } = await import('three/examples/jsm/libs/fflate.module.js');
    const models = Object.entries(unzipSync(bytes)).filter(([n]) => /\.(pmx|pmd)$/i.test(n)).sort((a, b) => b[1].length - a[1].length);
    if (!models.length) { console.error('No .pmx or .pmd inside the zip.'); process.exit(1); }
    if (models.length > 1) {
      console.log(`The zip holds ${models.length} models (My models lets you pick; this checks the biggest):`);
      models.forEach(([name, d]) => console.log(`  ${name} (${(d.length / 1048576).toFixed(1)} MB)`));
    }
    bytes = models[0][1];
  }
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
  const parser = new MMDParser.Parser();
  const pmx = String.fromCharCode(...bytes.slice(0, 3)) === 'PMX' ? parser.parsePmx(buffer, true) : parser.parsePmd(buffer, true);
  const ys = pmx.vertices.map(v => v.position[1]);
  console.log(`File: ${file} (${(data.length / 1048576).toFixed(1)} MB)`);
  console.log(`MMD model "${pmx.metadata.modelName}": ${(Math.max(...ys) * 0.08).toFixed(2)} m tall, ${pmx.metadata.materialCount} materials, ${pmx.metadata.morphCount} morphs`);
  console.log('  Check its readme for the terms of use. Add it through My models (the .zip, so the textures come too); do not publish it unless the terms allow.');
  const nodes = pmx.bones.map(b => ({ name: b.name, children: [] }));
  pmx.bones.forEach((b, i) => { if (b.parentIndex >= 0) { nodes[i].parent = nodes[b.parentIndex]; nodes[b.parentIndex].children.push(nodes[i]); } });
  const { map, missing } = mapBones(nodes);
  for (const joint of JOINTS) console.log(`  ${joint.padEnd(10)} ${map[joint]?.name ?? '✗ not found'}`);
  console.log(missing.length ? `\n✗ Could not find: ${missing.join(', ')}. Pick them in the bone form that My models shows.` : '\n✓ Ready for My models.');
}
