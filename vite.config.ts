import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { readFileSync } from 'node:fs'

const appVersion: string = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version
const buildId = process.env.GITHUB_SHA?.slice(0, 7) || 'local'
const base = process.env.VITE_BASE_PATH || '/'

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __APP_BUILD__: JSON.stringify(buildId)
  },
  optimizeDeps: { exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util', 'onnxruntime-web'] },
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
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,svg,woff2}'],
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024
      }
    })
  ]
})
