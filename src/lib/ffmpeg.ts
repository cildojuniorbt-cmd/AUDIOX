import { FFmpeg } from '@ffmpeg/ffmpeg'
import { fetchFile } from '@ffmpeg/util'

let instance: FFmpeg | null = null
let loading: Promise<FFmpeg> | null = null
let logSink: ((message: string) => void) | undefined
let progressSink: ((value: number) => void) | undefined
let listenersAttached = false
let conversionQueue: Promise<unknown> = Promise.resolve()

const CORE_BASE = `${import.meta.env.BASE_URL}ffmpeg/`

const AUDIO_FORMATS = new Set(['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'wma', 'aiff', 'alac', 'ape', 'ac3', 'dts', 'amr', 'mp2'])
const VIDEO_FORMATS = new Set(['mp4', 'mkv', 'mov', 'avi', 'webm', 'wmv', 'flv', 'mpeg', 'mpg', 'm4v', '3gp', 'ts', 'mts', 'm2ts', 'vob', 'ogv', 'mxf', 'asf', 'dv', 'gif'])
// Containers whose default FFmpeg video encoder is H.264-compatible when reframing forces a re-encode.
const H264_FORMATS = new Set(['mp4', 'mov', 'm4v', 'mkv', '3gp', 'ts', 'mts', 'm2ts', 'flv'])
// Formats with strict frame-size rules (DV, MXF) are converted without reframing.
const NO_REFRAME_FORMATS = new Set(['dv', 'mxf'])
const FRAME_SIZES: Record<string, [number, number]> = { '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1080, 1080], '4:5': [1080, 1350], '4:3': [1440, 1080], '3:4': [1080, 1440] }
export type VideoOptions = { aspect: string; fit: 'blur' | 'crop' | 'contain'; rotation: '0' | '90' | '180' | '270' }
type ConversionOptions = { bitrate: string; peakProtection: boolean; videoOptions?: VideoOptions; onProgress: (value: number) => void; onLog: (message: string) => void }
const MIME_TYPES: Record<string, string> = {
  mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', m4a: 'audio/mp4',
  aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/ogg', aiff: 'audio/aiff',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  mkv: 'video/x-matroska', gif: 'image/gif'
}

export async function inspectEncoders(onLog?: (message: string) => void): Promise<string[]> {
  const ffmpeg = await getFFmpeg(onLog, undefined)
  const lines: string[] = []
  const previousSink = logSink
  logSink = message => { lines.push(message); onLog?.(message) }
  try {
    await ffmpeg.exec(['-hide_banner', '-encoders'])
    return lines.filter(line => /^\s*[VAS\.][A-Z\.]{5}\s+/.test(line)).map(line => line.trim())
  } finally {
    logSink = previousSink
  }
}

export async function getFFmpeg(onLog?: (message: string) => void, onProgress?: (value: number) => void) {
  if (!instance) instance = new FFmpeg()
  const ffmpeg = instance
  logSink = onLog
  progressSink = onProgress
  if (!listenersAttached) {
    ffmpeg.on('log', ({ message }) => logSink?.(message))
    ffmpeg.on('progress', ({ progress }) => progressSink?.(Math.max(0, Math.min(1, progress))))
    listenersAttached = true
  }
  if (!ffmpeg.loaded) {
    if (!loading) {
      loading = (async () => {
        const coreURL = new URL(`${CORE_BASE}ffmpeg-core.js`, window.location.href).href
        const wasmURL = new URL(`${CORE_BASE}ffmpeg-core.wasm`, window.location.href).href
        await ffmpeg.load({ coreURL, wasmURL })
        return ffmpeg
      })().catch(error => {
        loading = null
        throw error
      })
    }
    await loading
  }
  return ffmpeg
}

async function runConversion(
  file: File,
  format: string,
  options: ConversionOptions
) {
  if (!AUDIO_FORMATS.has(format) && !VIDEO_FORMATS.has(format)) {
    throw new Error('Formato de saída não reconhecido.')
  }
  if (file.size === 0) throw new Error('O arquivo está vazio.')
  if (file.size > 500 * 1024 * 1024) {
    throw new Error('Este arquivo ultrapassa o limite de 500 MB da versão web. Use um arquivo menor ou aguarde a versão desktop otimizada.')
  }

  const ffmpeg = await getFFmpeg(options.onLog, options.onProgress)
  const safeBase = file.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9-_]+/g, '_').slice(0, 70) || 'audiox_media'
  const extension = file.name.split('.').pop()?.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10) || 'bin'
  const token = crypto.randomUUID().replace(/-/g, '')
  const inputName = `input_${token}.${extension}`
  const outputName = `${safeBase} (AUDIOX).${format}`

  try {
    options.onProgress(0)
    options.onLog('Carregando arquivo na memória do processador...')
    await ffmpeg.writeFile(inputName, await fetchFile(file))
    const args = ['-y', '-i', inputName]
    if (AUDIO_FORMATS.has(format)) {
      args.push('-vn')
      if (format === 'mp3') {
        // A very gentle peak ceiling helps reduce encoder-induced overs on MP3 without normalizing or compressing the whole mix.
        if (options.peakProtection) args.push('-af', 'alimiter=limit=0.98:attack=5:release=50:level=0')
        args.push('-c:a', 'libmp3lame', '-b:a', `${options.bitrate}k`)
      } else if (format === 'wav') {
        // Explicitly select 16-bit little-endian PCM in a WAV container.
        args.push('-c:a', 'pcm_s16le', '-f', 'wav')
      }
    }
    if (VIDEO_FORMATS.has(format)) {
      const reframe = options.videoOptions && !NO_REFRAME_FORMATS.has(format) && (options.videoOptions.aspect !== 'original' || options.videoOptions.rotation !== '0')
      if (reframe && options.videoOptions) {
        const { aspect, fit, rotation } = options.videoOptions
        const rotate = rotation === '90' ? 'transpose=1' : rotation === '270' ? 'transpose=2' : rotation === '180' ? 'hflip,vflip' : ''
        if (aspect === 'original') {
          // Rotation only: keep the source framing and size.
          args.push('-vf', rotate)
        } else {
          const [width, height] = FRAME_SIZES[aspect] || FRAME_SIZES['16:9']
          const prefix = rotate ? `${rotate},` : ''
          if (fit === 'blur') {
            const graph = `[0:v]${prefix}split[bg][fg];[bg]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},boxblur=20:10[blurred];[fg]scale=${width}:${height}:force_original_aspect_ratio=decrease[sharp];[blurred][sharp]overlay=(W-w)/2:(H-h)/2[outv]`
            args.push('-filter_complex', graph, '-map', '[outv]')
            if (format !== 'gif') args.push('-map', '0:a?')
          } else {
            const scale = fit === 'crop'
              ? `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`
              : `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`
            args.push('-vf', `${prefix}${scale}`)
          }
        }
        // H.264 only where the container accepts it; other containers keep FFmpeg's default encoder for that format.
        if (H264_FORMATS.has(format)) args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-pix_fmt', 'yuv420p')
      }
      // FFmpeg's default WebM encoder (VP9) is impractically slow in single-thread WebAssembly; VP8 realtime is not.
      if (format === 'webm') args.push('-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '2M', '-c:a', 'libopus', '-b:a', '128k')
      if (format === 'gif') args.push('-an')
      if (['mp4', 'mov', 'm4v'].includes(format)) args.push('-movflags', '+faststart')
    }
    args.push(outputName)

    options.onLog(`Convertendo para ${format.toUpperCase()}...`)
    const code = await ffmpeg.exec(args)
    if (code !== 0) {
      throw new Error('O FFmpeg não concluiu esta conversão. Este formato pode exigir um codec que não está disponível nesta versão.')
    }

    const data = await ffmpeg.readFile(outputName)
    if (!(data instanceof Uint8Array) || data.length === 0) {
      throw new Error('A conversão terminou sem gerar um arquivo válido.')
    }
    options.onProgress(1)
    return {
      blob: new Blob([data as unknown as BlobPart], { type: MIME_TYPES[format] || 'application/octet-stream' }),
      filename: outputName
    }
  } finally {
    await ffmpeg.deleteFile(inputName).catch(() => undefined)
    await ffmpeg.deleteFile(outputName).catch(() => undefined)
  }
}

export function convertMedia(
  file: File,
  format: string,
  options: ConversionOptions
) {
  // FFmpeg.wasm uses a shared virtual filesystem; serialize jobs to avoid file and state collisions.
  const task = conversionQueue.then(() => runConversion(file, format, options))
  conversionQueue = task.catch(() => undefined)
  return task
}


export async function decodeAudioToPcm(file: File, onProgress?: (value: number) => void): Promise<Uint8Array> {
  if (!file.size) throw new Error('O arquivo de áudio está vazio.')
  if (file.size > 500 * 1024 * 1024) throw new Error('O arquivo ultrapassa o limite de 500 MB.')
  const task = conversionQueue.then(async () => {
    const ffmpeg = await getFFmpeg(undefined, onProgress)
    const token = crypto.randomUUID().replace(/-/g, '')
    const extension = file.name.split('.').pop()?.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'bin'
    const inputName = `stems_input_${token}.${extension}`
    const outputName = `stems_pcm_${token}.raw`
    try {
      onProgress?.(0)
      await ffmpeg.writeFile(inputName, await fetchFile(file))
      const code = await ffmpeg.exec(['-y', '-i', inputName, '-vn', '-ac', '2', '-ar', '44100', '-f', 's16le', '-acodec', 'pcm_s16le', outputName])
      if (code !== 0) throw new Error('Não foi possível decodificar este áudio para o formato exigido pelo motor de Stems.')
      const data = await ffmpeg.readFile(outputName)
      if (!(data instanceof Uint8Array) || data.length < 4096) throw new Error('O áudio convertido ficou vazio ou é curto demais para separar.')
      onProgress?.(1)
      return new Uint8Array(data)
    } finally {
      await ffmpeg.deleteFile(inputName).catch(() => undefined)
      await ffmpeg.deleteFile(outputName).catch(() => undefined)
    }
  })
  conversionQueue = task.catch(() => undefined)
  return task
}

/** Decodes any supported file to 44.1 kHz stereo float32 channels for the in-browser stems engine. */
export async function decodeAudioToFloat32(file: File, onProgress?: (value: number) => void): Promise<{ left: Float32Array; right: Float32Array; sampleRate: number }> {
  if (!file.size) throw new Error('O arquivo de áudio está vazio.')
  if (file.size > 500 * 1024 * 1024) throw new Error('O arquivo ultrapassa o limite de 500 MB.')
  const task = conversionQueue.then(async () => {
    const ffmpeg = await getFFmpeg(undefined, onProgress)
    const token = crypto.randomUUID().replace(/-/g, '')
    const extension = file.name.split('.').pop()?.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'bin'
    const inputName = `stems_input_${token}.${extension}`
    const outputName = `stems_f32_${token}.raw`
    try {
      onProgress?.(0)
      await ffmpeg.writeFile(inputName, await fetchFile(file))
      const code = await ffmpeg.exec(['-y', '-i', inputName, '-vn', '-ac', '2', '-ar', '44100', '-f', 'f32le', '-acodec', 'pcm_f32le', outputName])
      if (code !== 0) throw new Error('Não foi possível decodificar este áudio. Verifique se o arquivo contém uma faixa de áudio válida.')
      const data = await ffmpeg.readFile(outputName)
      if (!(data instanceof Uint8Array) || data.length < 44100 * 8) throw new Error('O áudio é curto demais para separar (mínimo de 1 segundo).')
      // Copy into a fresh, 4-byte aligned buffer before viewing it as float32.
      const interleaved = new Float32Array(data.slice(0, data.length - (data.length % 8)).buffer)
      const frames = interleaved.length / 2
      const left = new Float32Array(frames)
      const right = new Float32Array(frames)
      for (let i = 0, j = 0; i < frames; i++, j += 2) {
        left[i] = interleaved[j]
        right[i] = interleaved[j + 1]
      }
      onProgress?.(1)
      return { left, right, sampleRate: 44100 }
    } finally {
      await ffmpeg.deleteFile(inputName).catch(() => undefined)
      await ffmpeg.deleteFile(outputName).catch(() => undefined)
    }
  })
  conversionQueue = task.catch(() => undefined)
  return task
}
