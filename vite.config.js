import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { offlinePlugin } from './tools/offline-plugin.js';

// base './' keeps every URL relative so the build works from the GitHub Pages
// project path (/silver-enigma/). Files in public/ (the companion packages)
// are copied to the site root unchanged.
//
// __APP_VERSION__ / __APP_BUILD__ show on the page and the wrist panel, so a
// cached old build is easy to spot: bump "version" in package.json every PR.
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
let commit = (process.env.GITHUB_SHA ?? '').slice(0, 7);
try { commit ||= execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { /* no git */ }
const built = new Date().toISOString().slice(0, 16).replace('T', ' ');
const build = `${built} UTC${commit ? ` · ${commit}` : ''}`;
// offlinePlugin writes dist/sw.js (offline copy + install as an app; src/core/Offline.js).
export default defineConfig({
  base: './',
  build: { chunkSizeWarningLimit: 1000 },
  plugins: [offlinePlugin({ version, build })],
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __APP_BUILD__: JSON.stringify(build)
  }
});
