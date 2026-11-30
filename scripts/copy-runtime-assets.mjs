// Copies the browser runtimes AUDIOX serves itself, so they work offline after first use and need no CDN:
// FFmpeg.wasm (conversion) into public/ffmpeg and ONNX Runtime Web's WebAssembly binaries (stems) into public/ort.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ffmpegSource = resolve('node_modules/@ffmpeg/core/dist/esm')
const ffmpegDestination = resolve('public/ffmpeg')
mkdirSync(ffmpegDestination, { recursive: true })
cpSync(ffmpegSource, ffmpegDestination, { recursive: true })
console.log('FFmpeg core copied to public/ffmpeg')

const ortSource = resolve('node_modules/onnxruntime-web/dist')
const ortDestination = resolve('public/ort')
if (!existsSync(ortSource)) throw new Error('onnxruntime-web is not installed; run npm install')
rmSync(ortDestination, { recursive: true, force: true })
mkdirSync(ortDestination, { recursive: true })
const ortFiles = readdirSync(ortSource).filter(name => /^ort-wasm.*\.(?:wasm|mjs)$/.test(name))
if (!ortFiles.length) throw new Error('No ONNX Runtime Web WebAssembly files found in onnxruntime-web/dist')
for (const name of ortFiles) cpSync(join(ortSource, name), join(ortDestination, name))
console.log(`ONNX Runtime Web copied to public/ort (${ortFiles.join(', ')})`)
