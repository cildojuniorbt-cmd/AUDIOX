/**
 * Where the AI model file lives: the Cache API (under the key @audio/neural-separate reads), or IndexedDB in a
 * WebView that does not offer the Cache API to the app's own address.
 */
const CACHE_NAME = 'audio-neural'

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('audiox-models', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('files')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function inDatabase<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database()
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction('files', mode)
      const request = action(transaction.objectStore('files'))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    db.close()
  }
}

const hasCache = () => typeof caches !== 'undefined'

export async function hasModelFile(url: string): Promise<boolean> {
  if (hasCache()) return !!(await (await caches.open(CACHE_NAME)).match(url))
  return (await inDatabase('readonly', store => store.count(url))) > 0
}

export async function readModelFile(url: string): Promise<Uint8Array | null> {
  if (hasCache()) {
    const hit = await (await caches.open(CACHE_NAME)).match(url)
    return hit ? new Uint8Array(await hit.arrayBuffer()) : null
  }
  const value = await inDatabase<ArrayBuffer | undefined>('readonly', store => store.get(url))
  return value ? new Uint8Array(value) : null
}

export async function writeModelFile(url: string, bytes: Uint8Array): Promise<void> {
  const copy = bytes.slice()
  if (hasCache()) {
    const cache = await caches.open(CACHE_NAME)
    await cache.put(url, new Response(copy, { headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(copy.length) } }))
    return
  }
  await inDatabase('readwrite', store => store.put(copy.buffer, url))
}

export async function deleteModelFile(url: string): Promise<void> {
  if (hasCache()) await (await caches.open(CACHE_NAME)).delete(url)
  else await inDatabase('readwrite', store => store.delete(url))
}
