import { StarterHuman } from './StarterHuman.js';

export async function loadCompanion(manifestUrl, runtime) {
  const response = await fetch(manifestUrl);
  if (!response.ok) throw new Error(`Could not load companion manifest: ${response.status}`);
  const manifest = await response.json();
  // The registry maps package type to an implementation. Future packages can register
  // their own implementation without changing the spatial/runtime systems.
  if (manifest.runtime !== 'starter-human') throw new Error(`Unknown companion runtime: ${manifest.runtime}`);
  const companion = new StarterHuman(manifest, runtime);
  await companion.initialise();
  return companion;
}