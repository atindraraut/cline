import { defineConfig } from 'vite';
import { crx } from '@crxjs/vite-plugin';
import manifest from './src/manifest.config';

export default defineConfig({
  plugins: [crx({ manifest })],

  build: {
    // Ensure sourcemaps for easier debugging
    sourcemap: true,
    // CRXJS manages chunking for extension contexts
    rollupOptions: {
      // Don't deduplicate shared modules across extension contexts —
      // each context (SW, content, panel) must be self-contained.
      output: {
        manualChunks: undefined,
      },
    },
  },

  // Needed so content scripts can import from src/
  resolve: {
    alias: {
      '~': '/src',
    },
  },
});
