import { models, REVISIONS } from '@audio/neural-separate'

/**
 * The browser separation model: SCNet (Tong et al., ICASSP 2024), int8 ONNX export by audiojs.
 * Weights are fetched only when the user taps install, verified by SHA-256 and kept in the Cache API
 * under the same key @audio/neural-separate reads, so separation never downloads it twice.
 */
const preset = models.scnet
export const STEMS_MODEL = {
  id: 'scnet',
  name: 'SCNet · int8',
  sizeBytes: 12_900_277,
  sha256: preset.sha256 ?? '98228931494151762a1c4ab1ec7899a894b1f81fd4a509921a9d2f9bacc50845',
  url: `https://huggingface.co/${preset.repo}/resolve/${REVISIONS.scnet}/${preset.file}`,
  card: 'https://huggingface.co/audiojs/scnet',
  source: 'https://github.com/starrytong/SCNet',
  license: 'MIT (código e pesos, declarado pelo autor)',
  trainingData: 'MUSDB18-HQ, cujo material é licenciado para fins educacionais'
} as const

const CACHE_NAME = 'audio-neural'
export async function isModelInstalled(): Promise<boolean> {
  if (typeof caches === 'undefined') return false
  try {
    const cache = await caches.open(CACHE_NAME)
    return !!(await cache.match(STEMS_MODEL.url))
  } catch {
    return false
  }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource)
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

/** Downloads the model with real progress, refuses it unless the SHA-256 matches, then stores it for offline use. */
export async function installModel(onProgress: (fraction: number | null) => void, signal?: AbortSignal): Promise<void> {
  if (typeof caches === 'undefined') throw new Error('Este navegador não oferece armazenamento de cache para guardar o modelo. Tente outro navegador ou desative a navegação privada.')
  try { await navigator.storage?.persist?.() } catch { /* optional */ }
  let response: Response
  try {
    response = await fetch(STEMS_MODEL.url, { signal, cache: 'no-store', credentials: 'omit' })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new Error('Não foi possível baixar o modelo. Verifique a conexão com a internet e tente novamente.')
  }
  if (!response.ok || !response.body) throw new Error(`O servidor do modelo respondeu HTTP ${response.status}.`)
  const total = Number(response.headers.get('content-length')) || STEMS_MODEL.sizeBytes
  const reader = response.body.getReader()
  const bytes = new Uint8Array(Math.max(total, STEMS_MODEL.sizeBytes))
  let received = 0
  let buffer = bytes
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (received + value.length > buffer.length) {
      const grown = new Uint8Array(Math.max(buffer.length * 2, received + value.length))
      grown.set(buffer.subarray(0, received))
      buffer = grown
    }
    buffer.set(value, received)
    received += value.length
    onProgress(Math.min(1, received / total))
  }
  const file = buffer.subarray(0, received)
  onProgress(null)
  const hash = await sha256Hex(file)
  if (hash !== STEMS_MODEL.sha256) throw new Error('O arquivo do modelo chegou incompleto ou alterado (SHA-256 não confere). Nada foi instalado; tente novamente.')
  const cache = await caches.open(CACHE_NAME)
  try {
    await cache.put(STEMS_MODEL.url, new Response(file.slice(), { headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(file.length) } }))
  } catch {
    throw new Error('O navegador não tem espaço disponível para guardar o modelo (cerca de 13 MB). Libere espaço e tente novamente.')
  }
  onProgress(1)
}

export async function removeModel(): Promise<void> {
  if (typeof caches === 'undefined') return
  const cache = await caches.open(CACHE_NAME)
  await cache.delete(STEMS_MODEL.url)
}
