// AUDIOX service worker: offline precache plus cross-origin isolation.
// GitHub Pages cannot send COOP/COEP headers, so the worker adds them to every response it serves. A cross-origin
// isolated page can use SharedArrayBuffer, which lets ONNX Runtime run the stems model on several CPU threads.
import { clientsClaim } from 'workbox-core'
import { addPlugins, cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching'
import { NavigationRoute, registerRoute } from 'workbox-routing'
import { CacheFirst } from 'workbox-strategies'
import { ExpirationPlugin } from 'workbox-expiration'
import { CacheableResponsePlugin } from 'workbox-cacheable-response'

declare const self: {
  __WB_MANIFEST: Array<{ url: string; revision: string | null }>
  skipWaiting(): Promise<void>
}

const ISOLATION_HEADERS: Record<string, string> = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp'
}

function withHeaders(response: Response | undefined, extra: Record<string, string>): Response | undefined {
  if (!response || response.type === 'opaque' || response.status === 0) return response
  const headers = new Headers(response.headers)
  for (const [key, value] of Object.entries(extra)) headers.set(key, value)
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

const isolate = { handlerWillRespond: async ({ response }: { response: Response }) => withHeaders(response, ISOLATION_HEADERS) ?? response }
const shareable = { handlerWillRespond: async ({ response }: { response: Response }) => withHeaders(response, { 'Cross-Origin-Resource-Policy': 'cross-origin' }) ?? response }
// Fonts are requested without CORS by the stylesheet; ask for them with CORS so COEP accepts them.
const corsRequest = { requestWillFetch: async ({ request }: { request: Request }) => new Request(request.url, { mode: 'cors', credentials: 'omit' }) }

self.skipWaiting()
clientsClaim()
cleanupOutdatedCaches()
addPlugins([isolate])
precacheAndRoute(self.__WB_MANIFEST)
registerRoute(new NavigationRoute(createHandlerBoundToURL('index.html')))

registerRoute(
  ({ url, sameOrigin }: { url: URL; sameOrigin: boolean }) => sameOrigin && /\/ffmpeg\/.*\.(?:js|wasm)$/i.test(url.pathname),
  new CacheFirst({ cacheName: 'audiox-ffmpeg-assets', plugins: [isolate, new ExpirationPlugin({ maxEntries: 4, maxAgeSeconds: 2592000 }), new CacheableResponsePlugin({ statuses: [200] })] })
)
registerRoute(
  ({ url, sameOrigin }: { url: URL; sameOrigin: boolean }) => sameOrigin && /\/assets\/ort-wasm[^/]*\.wasm$/i.test(url.pathname),
  new CacheFirst({ cacheName: 'audiox-onnx-runtime', plugins: [isolate, new ExpirationPlugin({ maxEntries: 6, maxAgeSeconds: 2592000 }), new CacheableResponsePlugin({ statuses: [200] })] })
)
registerRoute(
  ({ url }: { url: URL }) => url.origin === 'https://fonts.googleapis.com' || url.origin === 'https://fonts.gstatic.com',
  new CacheFirst({ cacheName: 'audiox-fonts', plugins: [corsRequest, shareable, new ExpirationPlugin({ maxEntries: 20, maxAgeSeconds: 31536000 }), new CacheableResponsePlugin({ statuses: [200] })] })
)
