import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// During development the SPA runs on :5173 and proxies API/auth calls to
// jmail-api on :4000 so cookies share the same origin.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://localhost:4000', changeOrigin: true },
      '/auth': { target: 'http://localhost:4000', changeOrigin: true },
    },
  },
  build: {
    rolldownOptions: {
      output: {
        // Split rarely-changing vendor code into its own long-lived chunks so an
        // app-only redeploy doesn't invalidate the (large) framework cache for
        // returning users. Icons get their own chunk since they almost never change.
        // Dependencies are not pulled along recursively, so React stays in `vendor`
        // instead of following Mantine into its chunk.
        codeSplitting: {
          includeDependenciesRecursively: false,
          groups: [
            // Charts are only used on the admin spam page; keep them (and
            // recharts' d3 dependencies) out of the chunks every user loads.
            // use-sync-external-store is not listed: the compose editor
            // (@tiptap/react) needs it at startup, so it stays in `vendor`.
            {
              name: 'charts',
              test: /node_modules[\\/](@mantine[\\/]charts|recharts|d3-|victory-vendor|decimal\.js-light|es-toolkit|immer|reselect|@reduxjs|react-redux|redux|eventemitter3|tiny-invariant|internmap)/,
              priority: 4,
            },
            { name: 'icons', test: /node_modules[\\/]@tabler[\\/]/, priority: 3 },
            { name: 'mantine', test: /node_modules[\\/]@mantine[\\/]/, priority: 2 },
            { name: 'vendor', test: /node_modules[\\/]/, priority: 1 },
          ],
        },
      },
    },
  },
});
