import separate from '@audio/neural-separate'

export type StemsWorkerRequest = {
  type: 'run'
  left: Float32Array
  right: Float32Array
  sampleRate: number
  device: 'wasm' | 'webgpu'
  step: number
  wasmPaths: string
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
const scope = self as unknown as WorkerScope
const post = (message: StemsWorkerResponse, transfer: Transferable[] = []) => scope.postMessage(message, transfer)

scope.onmessage = async (event: MessageEvent<StemsWorkerRequest>) => {
  const request = event.data
  if (request?.type !== 'run') return
  const run = (device: 'wasm' | 'webgpu') => separate(
    { channelData: [request.left, request.right], sampleRate: request.sampleRate },
    {
      model: 'scnet',
      device,
      step: request.step,
      wasmPaths: request.wasmPaths,
      progress: ({ chunk, totalChunks }) => post({ type: 'progress', chunk, totalChunks })
    }
  )
  try {
    let device = request.device
    post({ type: 'status', device, message: device === 'webgpu' ? 'Iniciando o motor de IA na GPU (WebGPU)…' : 'Iniciando o motor de IA no processador (WebAssembly)…' })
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
