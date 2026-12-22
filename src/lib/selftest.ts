// Runs only in builds made with VITE_SELFTEST=1 (.github/workflows/mobile-smoke.yml): drives the real pipeline inside
// the installed app and reports through stdout/logcat. Regular builds drop this file.
import { invoke } from '@tauri-apps/api/core'
import { nativeAi, separateStems, type StemAccelerator } from './stems-engine'
import { installModel, isModelInstalled } from './stems-model'

const log = (line: string) => invoke('selftest_log', { line }).catch(() => undefined)

function song(seconds: number): { file: File; mix: Int16Array } {
  const rate = 44100, frames = seconds * rate
  const mix = new Int16Array(frames * 2)
  for (let i = 0; i < frames; i++) {
    const t = i / rate, beat = t % 0.5
    const value = 0.3 * Math.sin(2 * Math.PI * 55 * t) + 0.4 * Math.sin(2 * Math.PI * 60 * beat) * Math.exp(-beat * 40)
      + 0.1 * Math.sin(2 * Math.PI * 330 * t) + 0.15 * Math.sin(2 * Math.PI * 440 * t + 3 * Math.sin(2 * Math.PI * 5 * t))
    mix[i * 2] = mix[i * 2 + 1] = Math.round(value * 30000)
  }
  const header = new DataView(new ArrayBuffer(44))
  const text = (at: number, s: string) => [...s].forEach((c, i) => header.setUint8(at + i, c.charCodeAt(0)))
  text(0, 'RIFF'); header.setUint32(4, 36 + mix.byteLength, true); text(8, 'WAVEfmt '); header.setUint32(16, 16, true)
  header.setUint16(20, 1, true); header.setUint16(22, 2, true); header.setUint32(24, rate, true); header.setUint32(28, rate * 4, true)
  header.setUint16(32, 4, true); header.setUint16(34, 16, true); text(36, 'data'); header.setUint32(40, mix.byteLength, true)
  return { file: new File([header.buffer, mix], 'teste.wav', { type: 'audio/wav' }), mix }
}

async function separate(accelerator: StemAccelerator, format: 'wav' | 'mp3', seconds: number) {
  const { file, mix } = song(seconds)
  const started = performance.now()
  let stage = ''
  const result = await separateStems(file, { engine: 'browser', format, speed: 'turbo', model: 'scnet', accelerator, onProgress: (_, s) => { if (s !== stage) { stage = s; void log(`stage ${accelerator} ${s}`) } } })
  let error = ''
  if (format === 'wav') {
    const sum = new Float64Array(mix.length)
    for (const stem of result.stems) new Int16Array(await stem.file.slice(44).arrayBuffer()).forEach((v, i) => { if (i < sum.length) sum[i] += v })
    let noise = 0, signal = 0
    mix.forEach((v, i) => { noise += (sum[i] - v) ** 2; signal += v * v })
    error = ` reconstruction_db=${(10 * Math.log10(noise / signal)).toFixed(1)}`
  }
  await log(`RESULT ${accelerator} ${format} seconds=${((performance.now() - started) / 1000).toFixed(1)} detail="${result.detail}" files=${result.stems.map(s => `${s.file.name}:${s.file.size}`).join('|')}${error}`)
  return result
}

export async function runSelfTest() {
  try {
    await log(`env ua="${navigator.userAgent}" origin=${location.origin} secure=${isSecureContext} caches=${typeof caches} subtle=${typeof crypto.subtle} native=${JSON.stringify(await nativeAi())}`)
    if (!(await isModelInstalled())) await installModel('scnet', () => undefined)
    await log(`model installed=${await isModelInstalled()}`)
    // The virtual Android phone translates ARM code and is very slow; the iPhone one can afford a two-part track and MP3.
    const android = /Android/.test(navigator.userAgent)
    const result = await separate('auto', 'wav', android ? 8 : 40)
    const link = document.createElement('a')
    link.href = URL.createObjectURL(result.stems[0].file)
    link.download = 'Vocais ação.wav'
    document.body.appendChild(link)
    window.addEventListener('audiox-notice', event => void log(`NOTICE ${(event as CustomEvent).detail}`))
    link.click()
    await log(`SAVE_REQUESTED size=${result.stems[0].file.size}`)
    await new Promise(resolve => setTimeout(resolve, 45000))
    if (!android) await separate('auto', 'mp3', 10)
    await log('DONE_MAIN')
    await separate('gpu', 'wav', 8)
    await log('DONE_ALL')
  } catch (error) {
    await log(`FAILED ${error instanceof Error ? `${error.message} ${error.stack}` : String(error)}`)
  }
}
