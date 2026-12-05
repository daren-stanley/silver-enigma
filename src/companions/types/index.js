import { WireframeHumanoid } from './WireframeHumanoid.js';
import { GlbHumanoid } from './GlbHumanoid.js';

/**
 * Companion runtimes, keyed by the "runtime" field of a package manifest.
 * A new kind of companion (e.g. a rigged GLB character) registers its class
 * here once; after that, any number of packages can use it from JSON alone.
 */
export const companionTypes = {
  'wireframe-humanoid': WireframeHumanoid,
  'glb-humanoid': GlbHumanoid
};
