import { models, REVISIONS } from '@audio/neural-separate'

/**
 * The browser separation model: SCNet (Tong et al., ICASSP 2024), int8 ONNX export by audiojs.
 * Weights are fetched only when the user taps install, verified by SHA-256 and kept in the Cache API
 * under the same key @audio/neural-separate reads, so separation never downloads it twice.
 */
export type StemsModelId = 'scnet' | 'scnet-large'
type StemsModelInfo = { id: StemsModelId; name: string; label: string; sizeBytes: number; sha256: string; url: string; card: string; source: string; license: string; trainingData: string; slowdown: number }

function describe(id: StemsModelId, name: string, label: string, sizeBytes: number, slowdown: number): StemsModelInfo {
  const preset = models[id]
  return {
    id, name, label, sizeBytes, slowdown,
    sha256: preset.sha256 ?? '',
    url: `https://huggingface.co/${preset.repo}/resolve/${REVISIONS[id]}/${preset.file}`,
    card: `https://huggingface.co/${preset.repo}`,
    source: 'https://github.com/starrytong/SCNet',
    license: 'MIT (código e pesos, declarado pelo autor)',
    trainingData: 'MUSDB18-HQ, cujo material é licenciado para fins educacionais'
  }
}

/** Both SCNet checkpoints (Tong et al., ICASSP 2024), int8 ONNX exports by audiojs. large: about +1 dB on vocals, drums and other, ~4.5x the time. */
export const STEMS_MODELS: Record<StemsModelId, StemsModelInfo> = {
  scnet: describe('scnet', 'SCNet · int8', 'Padrão · rápido', 12_900_277, 1),
  'scnet-large': describe('scnet-large', 'SCNet-large · int8', 'Alta qualidade · ~4× mais lento', 45_000_000, 4.5)
}
export const STEMS_MODEL = STEMS_MODELS.scnet

const CACHE_NAME = 'audio-neural'
export async function isModelInstalled(id: StemsModelId = 'scnet'): Promise<boolean> {
  if (typeof caches === 'undefined') return false
  try {
    const cache = await caches.open(CACHE_NAME)
    return !!(await cache.match(STEMS_MODELS[id].url))
  } catch {
    return false
  }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource)
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

/** Downloads the model with real progress, refuses it unless the SHA-256 matches, then stores it for offline use. */
export async function installModel(id: StemsModelId, onProgress: (fraction: number | null) => void, signal?: AbortSignal): Promise<void> {
  const STEMS_MODEL = STEMS_MODELS[id]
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
    throw new Error('O navegador não tem espaço disponível para guardar o modelo. Libere espaço e tente novamente.')
  }
  onProgress(1)
}

export async function removeModel(id: StemsModelId): Promise<void> {
  const STEMS_MODEL = STEMS_MODELS[id]
  if (typeof caches === 'undefined') return
  const cache = await caches.open(CACHE_NAME)
  await cache.delete(STEMS_MODEL.url)
}
