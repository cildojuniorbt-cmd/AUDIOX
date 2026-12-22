import { invoke, isTauri } from '@tauri-apps/api/core'

/** Base64 pieces are a multiple of 3 bytes, so each one decodes on its own. */
const PIECE = 3 * 512 * 1024
const androidApp = /Android/i.test(navigator.userAgent)
let rawBodies = !androidApp

function toBase64(bytes: Uint8Array): string {
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(text)
}

/**
 * Calls an app command with a binary body. Android's WebView cannot pass one, so there the bytes go first as base64
 * pieces; the same path is the fallback if a platform turns out to refuse raw bodies.
 */
export async function invokeBinary<T>(command: string, bytes: Uint8Array, headers: Record<string, string> = {}): Promise<T> {
  if (rawBodies) {
    try {
      return await invoke<T>(command, bytes, { headers })
    } catch (error) {
      if (!String(error).includes('BINARY_BODY_UNSUPPORTED')) throw error
      rawBodies = false
    }
  }
  const id = crypto.randomUUID()
  try {
    for (let i = 0; i < bytes.length; i += PIECE) await invoke('upload_chunk', { id, data: toBase64(bytes.subarray(i, i + PIECE)) })
    return await invoke<T>(command, {}, { headers: { ...headers, 'x-upload': id } })
  } catch (error) {
    void invoke('upload_discard', { id }).catch(() => undefined)
    throw error
  }
}

/** Saves through the system dialog. Resolves to false when the person cancels. */
export async function saveToDevice(blob: Blob, name: string): Promise<boolean> {
  const fileName = toBase64(new TextEncoder().encode(name))
  return invokeBinary<boolean>('save_file', new Uint8Array(await blob.arrayBuffer()), { 'x-file-name': fileName })
}

/**
 * In the installed apps a download link does nothing useful (the WebView has no download manager), so every
 * `<a download>` of a generated file is saved through the system dialog instead.
 */
export function installAppDownloads(show: (message: string) => void): () => void {
  const notify = (message: string) => { show(message); window.dispatchEvent(new CustomEvent('audiox-notice', { detail: message })) }
  if (!isTauri()) return () => undefined
  const onClick = (event: MouseEvent) => {
    const link = (event.target as Element | null)?.closest?.('a[download]') as HTMLAnchorElement | null
    if (!link || !link.href.startsWith('blob:')) return
    event.preventDefault()
    const name = link.download
    // Start reading right away: some callers revoke the blob URL shortly after the click.
    fetch(link.href)
      .then(response => response.blob())
      .then(blob => saveToDevice(blob, name))
      .then(saved => notify(saved ? `Arquivo salvo: ${name}` : 'Salvamento cancelado. O arquivo continua na Biblioteca do AUDIOX.'))
      .catch(error => notify(`Não foi possível salvar ${name}: ${error instanceof Error ? error.message : String(error)}`))
  }
  document.addEventListener('click', onClick, true)
  return () => document.removeEventListener('click', onClick, true)
}
