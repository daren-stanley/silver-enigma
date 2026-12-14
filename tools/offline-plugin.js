/**
 * Vite build plugin: writes dist/sw.js, the service worker that keeps the app
 * working offline (and lets Quest Browser install it as an app).
 *
 * After the build it lists every file in dist/ (bundle, wasm chunk, public/
 * companion packages, icons, manifest) and fills them into
 * tools/sw-template.js together with the version + build id. A new build
 * always gives a byte-different sw.js, which is how the browser notices an
 * update (see src/core/Offline.js for the page side).
 */
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const SKIP = [/^sw\.js$/, /\.map$/, /^companions\/_glb-template\//];

function listFiles(dir, root = dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...listFiles(path, root));
    else out.push(relative(root, path).split(sep).join('/'));
  }
  return out;
}

export function offlinePlugin({ version, build }) {
  let outDir;
  return {
    name: 'mr-house-offline',
    apply: 'build',
    configResolved(config) { outDir = join(config.root, config.build.outDir); },
    closeBundle() {
      const files = listFiles(outDir).filter(file => !SKIP.some(re => re.test(file))).sort();
      let bytes = 0;
      for (const file of files) bytes += statSync(join(outDir, file)).size;
      const template = readFileSync(new URL('./sw-template.js', import.meta.url), 'utf8');
      const sw = template
        .replace('__VERSION__', JSON.stringify(version))
        .replace('__BUILD__', JSON.stringify(build))
        .replace('__FILES__', JSON.stringify(['./', ...files.map(file => `./${file}`)], null, 1));
      writeFileSync(join(outDir, 'sw.js'), sw);
      console.log(`[mr-house] sw.js: ${files.length} files for offline (${(bytes / 1048576).toFixed(1)} MB)`);
    }
  };
}
