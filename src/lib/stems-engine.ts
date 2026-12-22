import { checkStemEngine, separateWithLocalEngine, type SeparatedStem, type StemEngineHealth, type StemFormat } from './stems'
import { convertMedia, decodeAudioToFloat32, decodeAudioToPcm } from './ffmpeg'
import { detectStemsCapabilities, type StemsPlatform } from './stems-capabilities'
import type { StemsWorkerRequest, StemsWorkerResponse } from './stems.worker'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { invokeBinary } from './app-bridge'
import { STEMS_MODELS, type StemsModelId } from './stems-model'

/** auto: the Stemd desktop engine when it answers on this computer, otherwise the in-browser engine. */
export type StemEngineChoice = 'auto' | 'stemd' | 'browser'
/** fast: each sample heard in two overlapping segments (about half the time); quality: in four (the model's reference). */
export type StemSpeed = 'turbo' | 'fast' | 'quality'
/** auto: GPU where it is known to work (not yet on iPhone), CPU otherwise; gpu/cpu: the user's explicit choice. */
export type StemAccelerator = 'auto' | 'gpu' | 'cpu'
export type StemProgress = (fraction: number | null, stage: string) => void
export type StemRunResult = { engine: 'stemd' | 'browser'; detail: string; stems: SeparatedStem[] }

export type NativeAiInfo = { available: boolean; accelerator: string; threads: number }
let nativeInfo: Promise<NativeAiInfo | null> | null = null
/** The installed apps (Windows, Apple Silicon Mac, iPhone, 64-bit Android) run the model natively; elsewhere this is null. */
export function nativeAi(): Promise<NativeAiInfo | null> {
  nativeInfo ??= (async () => {
    if (!isTauri()) return null
    try {
      const info = await invoke<NativeAiInfo>('native_ai_info')
      return info.available ? info : null
    } catch {
      return null
    }
  })()
  return nativeInfo
}

/** Main-thread end of the worker's native bridge. Returns the cleanup that frees every session it opened. */
function serveNative(port: MessagePort, accelerated: boolean, onAccelerator: (name: string) => void): () => void {
  const opened = new Set<number>()
  let closed = false
  const free = (id: number) => { void invoke('native_ai_free', { id }).catch(() => undefined) }
  port.onmessage = async (event: MessageEvent<{ seq: number; op: string; bytes?: Uint8Array; id?: number; body?: Uint8Array; forceCpu?: boolean }>) => {
    const { seq, op } = event.data
    try {
      let result: unknown
      let transfer: Transferable[] = []
      if (op === 'load') {
        const loaded = await invokeBinary<{ id: number; inputs: string[]; outputs: string[]; accelerator: string }>('native_ai_load', event.data.bytes!, { 'x-accelerated': accelerated && !event.data.forceCpu ? '1' : '0' })
        if (closed) return free(loaded.id)
        opened.add(loaded.id)
        onAccelerator(loaded.accelerator)
        result = loaded
      } else if (op === 'run') {
        const out = await invokeBinary<ArrayBuffer>('native_ai_run', event.data.body!, { 'x-session': String(event.data.id) })
        result = out
        transfer = [out]
      }
      port.postMessage({ seq, ok: true, result }, transfer)
    } catch (error) {
      port.postMessage({ seq, ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return () => { closed = true; port.close(); opened.forEach(free) }
}

export const STEM_LABELS: Record<string, string> = { vocals: 'Vocais', drums: 'Bateria', bass: 'Baixo', other: 'Outros' }

/** Longest track each platform is allowed to process in the browser, bounded by typical memory limits. */
export function browserLimitSeconds(platform: StemsPlatform): number {
  if (platform === 'ios') return 5 * 60
  if (platform === 'android') return 8 * 60
  return 20 * 60
}

export async function detectStemd(): Promise<StemEngineHealth | null> {
  try {
    return await checkStemEngine()
  } catch {
    return null
  }
}

function safeBaseName(name: string) {
  return name.replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N} _-]+/gu, '_').trim().slice(0, 64) || 'AUDIOX'
}

function encodeWav(channels: Float32Array[], sampleRate: number): Blob {
  const channelCount = channels.length
  const frameCount = channels[0]?.length ?? 0
  if (!channelCount || !frameCount || channels.some(channel => channel.length !== frameCount)) {
    throw new Error('O motor retornou canais vazios ou com tamanhos diferentes.')
  }
  const bytesPerSample = 2
  const dataSize = frameCount * channelCount * bytesPerSample
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)
  const write = (offset: number, value: string) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)) }
  write(0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  write(8, 'WAVE')
  write(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channelCount, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * channelCount * bytesPerSample, true)
  view.setUint16(32, channelCount * bytesPerSample, true)
  view.setUint16(34, 16, true)
  write(36, 'data')
  view.setUint32(40, dataSize, true)
  const samples = new Int16Array(buffer, 44, frameCount * channelCount)
  for (let frame = 0, k = 0; frame < frameCount; frame++) {
    for (let channel = 0; channel < channelCount; channel++, k++) {
      const sample = Math.max(-1, Math.min(1, channels[channel][frame]))
      samples[k] = sample < 0 ? sample * 0x8000 : sample * 0x7fff
    }
  }
  return new Blob([buffer], { type: 'audio/wav' })
}

function abortError() {
  return new DOMException('Separação cancelada.', 'AbortError')
}

async function separateWithStemd(file: File, format: StemFormat, onProgress: StemProgress, signal?: AbortSignal): Promise<StemRunResult> {
  const health = await checkStemEngine()
  onProgress(0, 'Preparando áudio para o Stemd…')
  const pcm = await decodeAudioToPcm(file, p => onProgress(p * 0.1, 'Preparando áudio para o Stemd…'))
  if (signal?.aborted) throw abortError()
  const stemdStages: Record<string, string> = { queued: 'Stemd: na fila…', separating: 'Stemd separando a faixa…', encoding: 'Stemd gerando os arquivos…', done: 'Stemd: recebendo as faixas…' }
  const raw = await separateWithLocalEngine(pcm, file.name, format, (p, stage) => {
    onProgress(0.1 + p * 0.85, stemdStages[stage] || `Stemd: ${stage}`)
  }, signal)
  const base = safeBaseName(file.name)
  const stems = raw.map(stem => {
    const label = STEM_LABELS[stem.name] || stem.name
    return { name: stem.name, file: new File([stem.file], `${base} - ${label}.${format}`, { type: stem.file.type, lastModified: Date.now() }) }
  })
  onProgress(1, 'Concluído')
  return { engine: 'stemd', detail: `Stemd · ${health.model || health.model_id} · ${health.device || 'dispositivo local'}`, stems }
}

async function separateInBrowser(file: File, format: StemFormat, speed: StemSpeed, model: StemsModelId, accelerator: StemAccelerator, onProgress: StemProgress, signal?: AbortSignal): Promise<StemRunResult> {
  const caps = await detectStemsCapabilities()
  if (!caps.wasm) throw new Error('Este navegador não oferece WebAssembly, necessário para separar no dispositivo.')
  if (typeof Worker === 'undefined') throw new Error('Este navegador não oferece Web Workers, necessários para separar no dispositivo.')

  onProgress(0, 'Preparando áudio…')
  const { left, right, sampleRate } = await decodeAudioToFloat32(file, p => onProgress(p * 0.08, 'Preparando áudio…'))
  if (signal?.aborted) throw abortError()
  const seconds = left.length / sampleRate
  const native = await nativeAi()
  if (!native && caps.platform === 'ios' && model === 'scnet-large') model = 'scnet'
  const mobile = caps.platform === 'ios' || caps.platform === 'android'
  // Computers use the accelerator by default; phones only when the person picks it.
  const accelerated = accelerator === 'gpu' || (accelerator === 'auto' && !mobile)
  const limit = native ? 20 * 60 : browserLimitSeconds(caps.platform)
  if (seconds > limit) {
    throw new Error(`Esta faixa tem ${Math.ceil(seconds / 60)} min. Neste dispositivo, o motor de IA aceita até ${limit / 60} min por vez para não esgotar a memória. Corte a faixa ou use o Stemd no computador.`)
  }

  // With the native engine the worker only does pre/post-processing; keep its own runtime on the CPU path.
  // Safari on iPhone closes the page when WebGPU runs this model (seen on a real device), so iOS stays on the CPU.
  const device: StemsWorkerRequest['device'] = native || caps.platform === 'ios' ? 'wasm' : !caps.webgpu || accelerator === 'cpu' ? 'wasm' : 'webgpu'
  if (!native && accelerator === 'gpu' && !caps.webgpu) onProgress(0.08, 'Este navegador não oferece WebGPU; usando o processador…')
  const worker = new Worker(new URL('./stems.worker.ts', import.meta.url), { type: 'module', name: 'audiox-stems' })
  let usedDevice: StemsWorkerRequest['device'] = device
  let nativeAccelerator = ''
  let closeNative = () => {}
  const channel = native ? new MessageChannel() : null
  let lastFraction = 0.1
  // Phones slow down as they heat up, so estimate from the pace of the last few segments, not the first ones.
  const segmentTimes: number[] = []
  const remaining = (chunk: number, total: number) => {
    segmentTimes.push(performance.now())
    if (segmentTimes.length > 6) segmentTimes.shift()
    if (segmentTimes.length < 2) return ''
    const perSegment = (segmentTimes[segmentTimes.length - 1] - segmentTimes[0]) / (segmentTimes.length - 1)
    const minutes = Math.ceil((perSegment * (total - chunk + 1)) / 60000)
    return minutes <= 1 ? ' · menos de 1 min restante' : ` · cerca de ${minutes} min restantes`
  }
  let wakeLock: { release: () => Promise<void> } | null = null
  try {
    wakeLock = await (navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock?.request('screen') ?? null
  } catch {
    wakeLock = null
  }

  let result: Extract<StemsWorkerResponse, { type: 'done' }>
  try {
    result = await new Promise((resolve, reject) => {
      const onAbort = () => reject(abortError())
      if (signal?.aborted) return onAbort()
      signal?.addEventListener('abort', onAbort, { once: true })
      worker.onmessage = (event: MessageEvent<StemsWorkerResponse>) => {
        const message = event.data
        if (message.type === 'status') {
          if (message.device) usedDevice = message.device
          onProgress(lastFraction, message.message)
        } else if (message.type === 'progress') {
          lastFraction = 0.1 + 0.8 * (message.totalChunks > 0 ? (message.chunk - 1) / message.totalChunks : 0)
          onProgress(lastFraction, `Separando com IA · segmento ${message.chunk} de ${message.totalChunks}${remaining(message.chunk, message.totalChunks)}`)
        } else if (message.type === 'done') {
          resolve(message)
        } else if (message.type === 'error') {
          reject(new Error(message.message))
        }
      }
      worker.onerror = event => {
        event.preventDefault()
        reject(new Error(event.message || 'Não foi possível iniciar o motor de IA neste navegador.'))
      }
      if (channel) closeNative = serveNative(channel.port1, accelerated, name => { nativeAccelerator = name; onProgress(lastFraction, `Motor nativo ativo · ${name}`) })
      onProgress(0.1, native ? 'Carregando o modelo no motor nativo…' : 'Carregando o modelo de IA…')
      const request: StemsWorkerRequest = { type: 'run', left, right, sampleRate, device, step: speed === 'turbo' ? 0.75 : speed === 'fast' ? 0.5 : 0.25, model, partSeconds: caps.platform === 'desktop' ? 120 : caps.platform === 'ios' ? 30 : 45, nativePort: channel?.port2 }
      worker.postMessage(request, channel ? [left.buffer, right.buffer, channel.port2] : [left.buffer, right.buffer])
    })
  } finally {
    worker.terminate()
    closeNative()
    void wakeLock?.release().catch(() => undefined)
  }

  const base = safeBaseName(file.name)
  const stems: SeparatedStem[] = []
  for (const [index, stem] of result.stems.entries()) {
    if (signal?.aborted) throw abortError()
    const label = STEM_LABELS[stem.name] || stem.name
    onProgress(0.9 + 0.1 * (index / result.stems.length), `Gerando ${label} em ${format.toUpperCase()}…`)
    const wav = encodeWav(stem.channels, result.sampleRate)
    stem.channels.length = 0
    let blob: Blob = wav
    if (format === 'mp3') {
      const converted = await convertMedia(new File([wav], `${base}-${stem.name}.wav`, { type: 'audio/wav' }), 'mp3', {
        bitrate: '320', peakProtection: true, onProgress: () => undefined, onLog: () => undefined
      })
      blob = converted.blob
    }
    stems.push({ name: stem.name, file: new File([blob], `${base} - ${label}.${format}`, { type: format === 'mp3' ? 'audio/mpeg' : 'audio/wav', lastModified: Date.now() }) })
  }
  onProgress(1, 'Concluído')
  const deviceLabel = nativeAccelerator ? `motor nativo (${nativeAccelerator})` : result.device === 'webgpu' || usedDevice === 'webgpu' ? 'GPU (WebGPU)' : 'processador (WebAssembly)'
  return { engine: 'browser', detail: `${nativeAccelerator ? 'App' : 'Navegador'} · ${STEMS_MODELS[model].name.split(' · ')[0]} · ${deviceLabel}`, stems }
}

/** Separates a local file into vocals, drums, bass and other. Audio never leaves the device. */
export async function separateStems(
  file: File,
  options: { engine: StemEngineChoice; format: StemFormat; speed: StemSpeed; model: StemsModelId; accelerator: StemAccelerator; onProgress: StemProgress; signal?: AbortSignal }
): Promise<StemRunResult> {
  const { engine, format, speed, model, accelerator, onProgress, signal } = options
  if (engine === 'stemd') return separateWithStemd(file, format, onProgress, signal)
  if (engine === 'auto') {
    onProgress(null, 'Procurando o Stemd neste computador…')
    if (await detectStemd()) return separateWithStemd(file, format, onProgress, signal)
  }
  return separateInBrowser(file, format, speed, model, accelerator, onProgress, signal)
}
