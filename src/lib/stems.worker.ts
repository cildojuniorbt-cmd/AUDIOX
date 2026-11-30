import separate from '@audio/neural-separate'
import { env as ortEnv } from 'onnxruntime-web/wasm'

export type StemsWorkerRequest = {
  type: 'run'
  left: Float32Array
  right: Float32Array
  sampleRate: number
  device: 'wasm' | 'webgpu'
  step: number
  /** long tracks run in parts of this many seconds, crossfaded, so memory stays bounded by the part, not the track */
  partSeconds: number
  /** WebAssembly threads; above 1 only when the page is cross-origin isolated */
  threads: number
}

export type StemsWorkerResponse =
  | { type: 'status'; message: string; device?: 'wasm' | 'webgpu' }
  | { type: 'progress'; chunk: number; totalChunks: number }
  | { type: 'done'; sampleRate: number; device: 'wasm' | 'webgpu'; stems: Array<{ name: string; channels: Float32Array[] }> }
  | { type: 'error'; message: string }

type WorkerScope = {
  postMessage: (message: unknown, transfer: Transferable[]) => void
  onmessage: ((event: MessageEvent<StemsWorkerRequest>) => void) | null
}
const scope = self as unknown as WorkerScope & { name?: string }
// ONNX Runtime starts its WebAssembly threads from this same script, named 'em-pthread…'; those workers belong to
// the runtime (which already installed its own message handler on import), so this file must not take them over.
const isRuntimeThread = typeof scope.name === 'string' && scope.name.startsWith('em-pthread')
const post = (message: StemsWorkerResponse, transfer: Transferable[] = []) => scope.postMessage(message, transfer)

if (!isRuntimeThread) scope.onmessage = async (event: MessageEvent<StemsWorkerRequest>) => {
  const request = event.data
  if (request?.type !== 'run') return
  const { left, right, sampleRate } = request
  // Same module instance @audio/neural-runtime imports, so the setting applies to its sessions.
  ortEnv.wasm.numThreads = request.threads
  const frames = left.length
  const part = Math.max(20, request.partSeconds) * sampleRate
  const overlap = 4 * sampleRate
  const starts: number[] = []
  for (let start = 0; start < frames; start += part) starts.push(start)
  // A short tail is merged into the previous part instead of running on its own.
  if (starts.length > 1 && frames - starts[starts.length - 1] < overlap * 2) starts.pop()

  const separatePart = (device: 'wasm' | 'webgpu', a: number, b: number, partIndex: number, perPart: { value: number }) => separate(
    { channelData: [left.subarray(a, b), right.subarray(a, b)], sampleRate },
    {
      model: 'scnet',
      device,
      step: request.step,
      progress: ({ chunk, totalChunks }) => {
        if (partIndex === 0) perPart.value = totalChunks
        const per = Math.max(perPart.value, 1)
        post({ type: 'progress', chunk: Math.min(partIndex * per + chunk, starts.length * per), totalChunks: starts.length * per })
      }
    }
  )

  const run = async (device: 'wasm' | 'webgpu') => {
    const perPart = { value: 1 }
    if (starts.length === 1) {
      const result = await separatePart(device, 0, frames, 0, perPart)
      return { sampleRate: result.sampleRate, stems: result.stems }
    }
    // Parts overlap by 2 × overlap; complementary linear ramps make the weights sum to one there.
    const stems: Record<string, Float32Array[]> = {}
    for (let k = 0; k < starts.length; k++) {
      const a = Math.max(0, starts[k] - overlap)
      const end = k + 1 < starts.length ? starts[k + 1] : frames
      const b = Math.min(frames, end + overlap)
      const result = await separatePart(device, a, b, k, perPart)
      for (const [name, channels] of Object.entries(result.stems)) {
        const target = stems[name] ??= [new Float32Array(frames), new Float32Array(frames)]
        for (let c = 0; c < 2; c++) {
          const source = channels[Math.min(c, channels.length - 1)]
          for (let i = 0; i < source.length; i++) {
            const g = a + i
            let w = 1
            if (k > 0 && g < a + 2 * overlap) w = (g - a) / (2 * overlap)
            if (k + 1 < starts.length && g >= b - 2 * overlap) w = Math.min(w, (b - g) / (2 * overlap))
            target[c][g] += source[i] * w
          }
        }
      }
    }
    return { sampleRate, stems }
  }
  try {
    let device = request.device
    post({ type: 'status', device, message: device === 'webgpu' ? 'Iniciando o motor de IA na GPU (WebGPU)…' : `Iniciando o motor de IA no processador (${request.threads > 1 ? `${request.threads} núcleos` : '1 núcleo'})…` })
    let result
    try {
      result = await run(device)
    } catch (error) {
      if (device !== 'webgpu') throw error
      // WebGPU varies by driver and browser; WebAssembly is the universal fallback.
      device = 'wasm'
      post({ type: 'status', device, message: 'A GPU não aceitou o modelo. Continuando no processador (WebAssembly)…' })
      result = await run(device)
    }
    const order = ['vocals', 'drums', 'bass', 'other']
    const rank = (name: string) => { const index = order.indexOf(name); return index < 0 ? order.length : index }
    const stems = Object.entries(result.stems)
      .sort(([a], [b]) => rank(a) - rank(b))
      .map(([name, channels]) => ({ name, channels }))
    const transfer = stems.flatMap(stem => stem.channels.map(channel => channel.buffer as ArrayBuffer))
    post({ type: 'done', sampleRate: result.sampleRate, device, stems }, transfer)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const friendly = /memory|allocation|out of bounds|RangeError/i.test(message)
      ? 'O dispositivo ficou sem memória durante a separação. Feche outros apps/abas, use uma faixa mais curta ou o perfil Rápido.'
      : `O motor de IA falhou: ${message}`
    post({ type: 'error', message: friendly })
  }
}
