import { defineConfig } from 'vite';

// base './' keeps every URL relative so the build works from the GitHub Pages
// project path (/silver-enigma/). Files in public/ (the companion packages)
// are copied to the site root unchanged.
export default defineConfig({ base: './', build: { chunkSizeWarningLimit: 1000 } });
