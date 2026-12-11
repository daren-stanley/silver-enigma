---
name: mr-house
description: Start or continue a work session on the MR House companion app (Quest 3S WebXR companions on GitHub Pages) - load state, take headset feedback, build, test, open and merge a PR, and confirm the Pages deploy.
---

# MR House work session

## 1. Load state (cheaply)
- `CLAUDE.md` is already loaded: it has the map, rules and current state. Don't re-read whole
  source files up front; open only the files the task touches.
- `git fetch origin main && git log --oneline -5 origin/main` and check open issues/PRs:
  `gh api 'repos/daren-stanley/silver-enigma/issues?state=open' --jq '.[]|[.number,.title]|@tsv'`.
- If the session's dev branch has a merged PR, reset it to `origin/main` before new work.
- `npm install` if `node_modules/` is missing.

## 2. Take feedback
The user tests on a Quest 3S at the Pages URL. Ask nothing you can infer; turn each piece of
headset feedback into a concrete change. When behaviour depends on a model they hold privately,
ask them to upload the file to the chat and test with it locally — never commit it.

## 3. Build and test
- `npm run build` must pass.
- `NODE_PATH=$(npm root -g) npm run test:xr` — emulated Quest 3 (IWER) + Playwright Chromium
  drives every control. Add assertions for any new control or menu button.
- For visuals, screenshot the desktop preview with Playwright (`vite preview`, then `page.screenshot`);
  run the server in-process from a script rather than as a long-lived background shell.
- GLB checks: `node tools/inspect-model.mjs <file>`; masks: `node tools/make-outfit-mask.mjs <file>`.

## 4. Ship
- Commit on the session's dev branch, push, open a PR against `main`, and **merge it yourself**
  once `npm run build` and `test:xr` pass (standing instruction from Daren, 2026-12-11: no need to
  ask or wait for him). Squash-merge:
  `gh api -X PUT repos/daren-stanley/silver-enigma/pulls/<n>/merge -f merge_method=squash` (a 405
  "Base branch was modified" right after opening: wait a few seconds, retry once). Leave the branch
  (deleting it isn't allowed from here). The PR stays as the record and the revert button. If tests fail and can't be fixed, leave the PR open
  and tell him why.
- After merge: watch the Pages run
  (`gh api 'repos/daren-stanley/silver-enigma/actions/runs?branch=main&per_page=1'`) and tell the
  user when it's live. "Deployment failed, try again later" is a GitHub-side blip: re-run once.
- Update `docs/ADDING-COMPANIONS.md` for user-facing changes, and the **State** section of
  `CLAUDE.md` at the end of every session so the next chat starts current.

## Extending without code changes
- New companion: folder in `public/companions/<id>/` with `manifest.json` (+ `model.glb` for
  `runtime: glb-humanoid`, copy `_glb-template/`), then add the id to `registry.json`.
- New accessory: `public/accessories/<id>/accessory.json` + registry entry; new accessory
  *kinds* need a builder in `src/accessories/AccessoryLibrary.js`.
- New outfit zones: manifest `outfit.zones` (wireframe: joint lists; GLB: mask channel or `match` colour).
