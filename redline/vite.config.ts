import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Redline lives inside Owl (owl.davidzavada.cz/#redline), which is a static site
// with no build step of its own: Vercel serves docs/ as it is. So the build goes
// straight into docs/redline/ and is committed with the source; the Testy
// workflow rebuilds it and fails when the two have drifted apart.
//
// Paths are absolute (`base: '/redline/'`): the page has to find its scripts
// whether it is opened as /redline/ or as /redline, and a static host serves
// both without redirecting one to the other.
//
// pdf.js is a megabyte and a half; it is behind a dynamic import, so it becomes a
// chunk of its own that is only fetched once someone opens a PDF.
export default defineConfig({
  base: '/redline/',
  server: { port: 3000 },
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
  build: {
    outDir: path.resolve(__dirname, '../docs/redline'),
    emptyOutDir: true,
    target: 'es2022',
    reportCompressedSize: false,
    chunkSizeWarningLimit: 2500,
  },
});
