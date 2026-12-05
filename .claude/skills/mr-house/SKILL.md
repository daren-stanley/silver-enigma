---
name: mr-house
description: Start or continue any MR House work session (Daren's Quest 3 / 3S mixed-reality companions app in this repo): load the project context, take headset feedback, fix or add features, build, test and push following the standing workflow.
---

# MR House work session

MR House Companions is a three.js + Vite WebXR app for Meta Quest 3 / 3S.
Companions (wireframe figures or rigged .glb models) stand or sit in the room
and are posed with the Touch controllers. It is served from GitHub Pages and
runs in Meta Quest Browser.

## 1. Load context

- Read `README.md` (controls, features) and `docs/ADDING-COMPANIONS.md`
  (companion packages, accessories, outfit zones, poses, licences).
- Check `git log --oneline -10` and `git status` to see recent work.
- Key code:
  - `src/main.js`: page UI (side panel, My models)
  - `src/core/Runtime.js`: renderer, camera, XR session
  - `src/companions/types/WireframeHumanoid.js`: pose driver, styles, accessories
  - `src/companions/types/GlbHumanoid.js`: .glb loading, retargeting, materials, outfit recolouring
  - `src/input/XRInput.js`, `src/interaction/Interaction.js`: controllers
  - `src/ui/`: wrist HUD and floating menus (canvas panels)
  - `src/persistence/`: saved room layout, `LocalModelStore` (IndexedDB "My models")
  - `public/companions/`, `public/accessories/`: packages and registries
  - `tools/inspect-model.mjs`, `tools/make-outfit-mask.mjs`: model helpers

## 2. Take the feedback

Daren usually reports from the headset, often with a screenshot of the desktop
preview or a photo in MR. Work out the cause from the code before changing
anything. When the problem is with a model he loaded himself, he can't send the
file: reason from the screenshot and fix it generally (in the loader or
materials) so it works for any similar model, and say it wasn't tested on his
file.

## 3. Standing rules

- "My models" files stay on the headset (IndexedDB) and are never uploaded.
  Don't add code that sends them anywhere.
- Only original or properly licensed models, textures and accessories go into
  `public/`. Never commit a user's private model or a character from an
  existing franchise.
- Keep `base: './'` in `vite.config.js` so the GitHub Pages path keeps working.
- Update `README.md` / `docs/ADDING-COMPANIONS.md` when controls, features or
  the manifest format change.
- Keep the in-headset wrist panel and menus in step with any new feature that
  the 2D page gets, as the 2D page can't be seen once MR starts.

## 4. Build and test

```bash
npm install          # if node_modules is missing
npm run build
npm run test:xr      # builds, then drives every control in an emulated Quest 3 (IWER + Playwright)
```

Playwright's Chromium is preinstalled in cloud sessions; don't reinstall it.
Add or extend checks in `tests/xr-controls.mjs` for new controls or menu
actions. Don't skip or weaken a failing test; fix the cause.

For visual problems, a quick Playwright screenshot of `npm run preview` (desktop
preview) helps confirm the fix.

## 5. Commit and push

- Commit on the session's development branch with a message saying what
  changed and why, then push it with `git push -u origin <branch>`.
- Don't open a pull request unless Daren asks. Merging to `main` deploys to
  GitHub Pages (see `.github/workflows/`).

## 6. Report back

Briefly: what was wrong, what changed (file paths), how it was tested, anything
not verified (such as his own model files), and what to check on the headset.
