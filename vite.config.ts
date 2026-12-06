import { defineConfig, type Plugin } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import sirv from 'sirv';

const CESIUM = path.resolve('node_modules/cesium/Build/Cesium');

// Serves Cesium's workers and assets at /cesium in dev and copies them into dist on build.
function cesiumAssets(): Plugin {
  let outDir = 'dist';
  return {
    name: 'cesium-assets',
    configResolved(c) { outDir = c.build.outDir; },
    configureServer(server) { server.middlewares.use('/cesium', sirv(CESIUM, { dev: true })); },
    closeBundle() {
      for (const d of ['Workers', 'ThirdParty', 'Assets', 'Widgets'])
        fs.cpSync(path.join(CESIUM, d), path.join(outDir, 'cesium', d), { recursive: true });
    },
  };
}

export default defineConfig({
  define: { CESIUM_BASE_URL: JSON.stringify('/cesium') },
  plugins: [cesiumAssets()],
  // Document-Policy enables the JS Self-Profiling API used by the in-page profiler (dev only).
  server: {
    port: 5190,
    headers: { 'Document-Policy': 'js-profiling' },
    // Live data APIs without CORS headers go through the dev server.
    proxy: {
      '/api/adsb': { target: 'https://api.adsb.lol', changeOrigin: true, rewrite: (p) => p.replace(/^\/api\/adsb/, '') },
      '/api/adsbfi': { target: 'https://opendata.adsb.fi', changeOrigin: true, rewrite: (p) => p.replace(/^\/api\/adsbfi/, '') },
      '/api/awc': { target: 'https://aviationweather.gov', changeOrigin: true, rewrite: (p) => p.replace(/^\/api\/awc/, '') },
    },
  },
  build: { chunkSizeWarningLimit: 6000 },
});
