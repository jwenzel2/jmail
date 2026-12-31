import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/**
 * A last line of defense against cross-site scripting: the browser runs only
 * the app's own script files, never inline or injected ones. It is part of the
 * page so that it applies whatever the web server is configured to send.
 *
 * Email frames (srcdoc) inherit this policy on top of their own stricter one,
 * so restricting images or styles here would affect messages too. Builds only:
 * the dev server depends on inline scripts.
 */
const contentSecurityPolicy: Plugin = {
  name: 'jmail-csp',
  apply: 'build',
  transformIndexHtml: () => [
    {
      tag: 'meta',
      attrs: {
        'http-equiv': 'Content-Security-Policy',
        content: "script-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'self'",
      },
      injectTo: 'head-prepend',
    },
  ],
};

// During development the SPA runs on :5173 and proxies API/auth calls to
// jmail-api on :4000 so cookies share the same origin.
export default defineConfig({
  plugins: [react(), contentSecurityPolicy],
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
            // OpenPGP and what only it needs load on first use (pgp/load.ts).
            {
              name: 'pgp',
              test: /node_modules[\\/](openpgp|postal-mime|dompurify)[\\/]/,
              priority: 5,
            },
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
