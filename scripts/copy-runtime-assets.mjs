// Copies FFmpeg.wasm into public/ffmpeg so AUDIOX serves it itself (no CDN, offline after first use).
// ONNX Runtime Web needs no copy: its bundled builds reference their .wasm with new URL(..., import.meta.url),
// which Vite emits into dist/assets.
import { cpSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

const ffmpegSource = resolve('node_modules/@ffmpeg/core/dist/esm')
const ffmpegDestination = resolve('public/ffmpeg')
mkdirSync(ffmpegDestination, { recursive: true })
cpSync(ffmpegSource, ffmpegDestination, { recursive: true })
console.log('FFmpeg core copied to public/ffmpeg')
