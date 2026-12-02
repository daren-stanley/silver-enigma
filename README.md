# MR House Companions

A browser-based mixed-reality companion prototype targeting Meta Quest 3S / Meta Quest Browser. The project is structured around independent companion packages so new characters can be added without rewriting the core runtime.

## Status

Initial development scaffold only; it has not yet been tested on Quest hardware. The included character is a procedural placeholder, not a realistic human model.

## Stack

- Three.js and WebXR
- Vite
- GLB/GLTF-ready companion package structure
- GitHub Pages-compatible relative asset paths

## Run locally

```bash
npm install
npm run dev
```

## Build

```bash
npm run build
```

## Deployment

Vite is configured with `base: './'` for project-subpath hosting. Production output is written to `dist/`. GitHub Pages deployment via Actions is a follow-up setup step.

## Known limitations

- Hit-test placement is a basic prototype; complete hand/controller interaction remains to be implemented.
- Placement snapshots use `localStorage`; they do not restore a physical-world position across sessions. Persistent WebXR anchor creation/restoration is not implemented.
- Plane detection provides geometry, not semantic recognition of sofas or other furniture.
- WebXR feature availability varies by Meta Quest Browser version and must be tested on-device.
- A realistic rigged human GLB, animation mapping and production behaviour system remain to be added.

## Architecture

Each companion lives in its own folder under `companions/`, with a manifest, model assets and optional behaviours. The core loader/manager is separate from runtime, spatial placement and persistence systems.

## Next milestones

1. Verify immersive AR and passthrough on Quest 3S.
2. Finish controller and hand placement controls.
3. Implement persistent spatial-anchor storage and restoration.
4. Load a rigged human GLB and map animation/head tracking.
5. Improve surface filtering and placement controls.
6. Add optional furniture classification only where supported by the headset.
7. Add multiple-companion management UI.
