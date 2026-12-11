import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const appVersion: string = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version
const buildId = process.env.GITHUB_SHA?.slice(0, 7) || 'local'
const base = process.env.VITE_BASE_PATH || '/'

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __APP_BUILD__: JSON.stringify(buildId)
  },
  optimizeDeps: { exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util', 'onnxruntime-web', '@audio/neural-separate', '@audio/neural-runtime'] },
  resolve: {
    alias: [
      // The stems pipeline imports '@audio/neural-runtime'; route it through the bridge that can hand model runs to the
      // installed app's native engine. The bridge reaches the real runtime under its own name.
      { find: /^@audio\/neural-runtime$/, replacement: fileURLToPath(new URL('./src/lib/neural-runtime-bridge.ts', import.meta.url)) },
      { find: /^audiox-neural-runtime-base$/, replacement: fileURLToPath(new URL('./node_modules/@audio/neural-runtime/runtime.js', import.meta.url)) }
    ]
  },
  // ONNX Runtime Web uses modern syntax (top-level await); Safari 15+/Chrome 89+ support it.
  build: { target: 'es2022' },
  // The stems worker loads ONNX Runtime with dynamic imports, which need an ES module worker.
  worker: { format: 'es' },
  base,
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: [],
      manifest: {
        name: 'AUDIOX | Nexus Works Digital',
        short_name: 'AUDIOX',
        description: 'Conversão profissional de áudio e vídeo da Nexus Works Digital.',
        theme_color: '#08131f',
        background_color: '#07111c',
        display: 'standalone',
        start_url: './',
        scope: './',
        icons: [
          { src: 'pwa-192.svg', sizes: '192x192', type: 'image/svg+xml', purpose: 'any' },
          { src: 'pwa-512.svg', sizes: '512x512', type: 'image/svg+xml', purpose: 'any' }
        ]
      },
      workbox: {
        navigateFallback: 'index.html',
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        globPatterns: ['**/*.{js,css,html,svg,woff2}'],
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        runtimeCaching: [{
          urlPattern: /\/ffmpeg\/.*\.(?:js|wasm)$/i,
          handler: 'CacheFirst',
          options: { cacheName: 'audiox-ffmpeg-assets', expiration: { maxEntries: 4, maxAgeSeconds: 2592000 }, cacheableResponse: { statuses: [0, 200] } }
        }, {
          // ONNX Runtime Web binaries for the in-browser stems engine, kept for offline separation.
          urlPattern: /\/assets\/ort-wasm[^/]*\.wasm$/i,
          handler: 'CacheFirst',
          options: { cacheName: 'audiox-onnx-runtime', expiration: { maxEntries: 12, maxAgeSeconds: 2592000 }, cacheableResponse: { statuses: [0, 200] } }
        }]
      }
    })
  ]
})
