// Stands in for '@audio/neural-runtime' (see the alias in vite.config.ts). In the browser it is the real runtime.
// Inside the installed app the stems worker is given a MessagePort to the main thread, which reaches the native
// ONNX Runtime engine (src-tauri/src/native_ai.rs); model loads and runs then go there instead of onnxruntime-web.
// Pre- and post-processing (STFT, segmenting, overlap-add) stay in @audio/neural-separate, unchanged.
import * as base from 'audiox-neural-runtime-base'
import { readModelFile } from './model-store'

type Tensor = { data: Float32Array | ArrayLike<number>; dims: number[]; type: string }
type Reply = { seq: number; ok: boolean; result?: unknown; error?: string }

export const tensor = base.tensor
export const backends = base.backends
export const fetchModel = base.fetchModel
export const fetchJson = base.fetchJson

let port: MessagePort | null = null
let seq = 0
const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()

/** Called by the stems worker when the app offers the native engine. */
export function attachNativePort(nativePort: MessagePort | null) {
  port = nativePort
  if (!port) return
  port.onmessage = (event: MessageEvent<Reply>) => {
    const { seq: id, ok, result, error } = event.data
    const waiter = pending.get(id)
    if (!waiter) return
    pending.delete(id)
    if (ok) waiter.resolve(result)
    else waiter.reject(new Error(error || 'motor nativo falhou'))
  }
}

function call<T>(op: string, payload: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> {
  if (!port) return Promise.reject(new Error('motor nativo indisponível'))
  const id = ++seq
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
    port!.postMessage({ seq: id, op, ...payload }, transfer)
  })
}

function encode(feeds: Record<string, Tensor>): Uint8Array {
  const meta: Array<{ name: string; dims: number[] }> = []
  const parts: Float32Array[] = []
  for (const [name, feed] of Object.entries(feeds)) {
    if (feed.type !== 'float32') throw new Error(`motor nativo: tensor ${name} do tipo ${feed.type} não suportado`)
    meta.push({ name, dims: Array.from(feed.dims) })
    parts.push(feed.data instanceof Float32Array ? feed.data : Float32Array.from(feed.data))
  }
  const metaBytes = new TextEncoder().encode(JSON.stringify(meta))
  const total = 4 + metaBytes.length + parts.reduce((sum, part) => sum + part.byteLength, 0)
  const body = new Uint8Array(total)
  new DataView(body.buffer).setUint32(0, metaBytes.length, true)
  body.set(metaBytes, 4)
  let offset = 4 + metaBytes.length
  for (const part of parts) {
    body.set(new Uint8Array(part.buffer, part.byteOffset, part.byteLength), offset)
    offset += part.byteLength
  }
  return body
}

function decode(buffer: ArrayBuffer): Record<string, Tensor> {
  const view = new DataView(buffer)
  const metaLength = view.getUint32(0, true)
  const meta: Array<{ name: string; dims: number[] }> = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, metaLength)))
  let offset = 4 + metaLength
  const out: Record<string, Tensor> = {}
  for (const { name, dims } of meta) {
    const count = dims.reduce((product, dim) => product * Math.max(0, dim), 1)
    // slice() copies into a fresh, 4-byte aligned buffer
    out[name] = { data: new Float32Array(buffer.slice(offset, offset + count * 4)), dims, type: 'float32' }
    offset += count * 4
  }
  return out
}

type Loaded = { id: number; inputs: string[]; outputs: string[]; accelerator: string }

type Session = {
  inputs: Array<{ name: string }>
  outputs: Array<{ name: string }>
  backend: string
  run(feeds: Record<string, Tensor>): Promise<Record<string, Tensor>>
  free(): void
}
// A long track is separated in parts, and each part asks for the model again: keep the native session between them.
// The main thread frees every session it opened when the separation ends (serveNative in stems-engine.ts).
const sessions = new Map<string, Promise<Session | null>>()

async function openNative(bytes: Uint8Array): Promise<Session | null> {
  let loaded: Loaded
  try {
    loaded = await call<Loaded>('load', { bytes: bytes.slice() })
  } catch {
    return null
  }
  return {
    inputs: loaded.inputs.map(name => ({ name })),
    outputs: loaded.outputs.map(name => ({ name })),
    backend: `native:${loaded.accelerator}`,
    async run(feeds) {
      const body = encode(feeds)
      try {
        return decode(await call<ArrayBuffer>('run', { id: loaded.id, body }))
      } catch (error) {
        if (loaded.accelerator === 'CPU') throw error
        // The accelerator took the model but failed to run it: reopen on the CPU and repeat this segment there.
        loaded = await call<Loaded>('load', { bytes: bytes.slice(), forceCpu: true })
        return decode(await call<ArrayBuffer>('run', { id: loaded.id, body }))
      }
    },
    free() { /* freed by the main thread at the end */ }
  }
}

export async function load(model: string | Uint8Array | ArrayBuffer, opts: Record<string, unknown> = {}) {
  const stored = typeof model === 'string' && (port || typeof caches === 'undefined') ? await readModelFile(model).catch(() => null) : null
  if (!port) return base.load(stored ?? model, opts)
  const bytes = stored ?? (typeof model === 'string' ? await base.fetchModel(model, opts) : model instanceof Uint8Array ? model : new Uint8Array(model))
  const key = typeof model === 'string' ? model : 'bytes'
  if (!sessions.has(key)) sessions.set(key, openNative(bytes))
  // If the native engine refuses the model, keep going on the browser runtime rather than failing the separation.
  return (await sessions.get(key)) ?? base.load(bytes, opts)
}
