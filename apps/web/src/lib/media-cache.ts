/**
 * Keeps processed recordings in the browser so a repeat visit plays without waiting for the
 * network. Entries are per signed-in user and everything is removed on sign-out.
 * Only available on https or localhost; elsewhere every call just misses.
 */
const NAME = 'somgov-media-v1'
const LIST_PREFIX = 'somgov-list:'
const MAX_VIDEOS = 6

const supported = () => typeof caches !== 'undefined'
const address = (userId: string, sceneId: string, version: string, kind: string) =>
  `https://media.somgov.invalid/${encodeURIComponent(userId)}/${encodeURIComponent(sceneId)}/${encodeURIComponent(version)}/${kind}`

export type MediaKey = { userId: string; sceneId: string; version: string; kind: 'video' | 'poster' | 'tracks' }

export async function readCached(key: MediaKey): Promise<Blob | null> {
  if (!supported()) return null
  try {
    const hit = await (await caches.open(NAME)).match(address(key.userId, key.sceneId, key.version, key.kind))
    return hit ? await hit.blob() : null
  } catch {
    return null
  }
}

export async function writeCached(key: MediaKey, blob: Blob) {
  if (!supported()) return
  try {
    const cache = await caches.open(NAME)
    const url = address(key.userId, key.sceneId, key.version, key.kind)
    // Drop older versions of the same file, then the oldest videos beyond the limit
    const entries = await cache.keys()
    for (const entry of entries) {
      if (entry.url !== url && entry.url.includes(`/${encodeURIComponent(key.sceneId)}/`) && entry.url.endsWith(`/${key.kind}`)) {
        await cache.delete(entry)
      }
    }
    if (key.kind === 'video') {
      const videos = (await cache.keys()).filter((entry) => entry.url.endsWith('/video') && entry.url !== url)
      for (const old of videos.slice(0, Math.max(0, videos.length - (MAX_VIDEOS - 1)))) await cache.delete(old)
    }
    await cache.put(url, new Response(blob, { headers: { 'Content-Type': blob.type } }))
  } catch {
    // A full disk or a private window: playback still works from the network
  }
}

/** Download a whole file once and keep it. */
export async function downloadToCache(key: MediaKey, url: string, signal: AbortSignal) {
  if (!supported()) return
  try {
    const response = await fetch(url, { signal })
    if (response.status !== 200) return
    await writeCached(key, await response.blob())
  } catch {
    // Left the page or lost the connection; the next visit tries again
  }
}

export function readList<T>(name: string, userId: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(`${LIST_PREFIX}${userId}:${name}`) ?? 'null') as T | null
  } catch {
    return null
  }
}

export function writeList(name: string, userId: string, value: unknown) {
  try {
    localStorage.setItem(`${LIST_PREFIX}${userId}:${name}`, JSON.stringify(value))
  } catch {
    // Storage blocked or full
  }
}

export function clearMediaCache() {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(LIST_PREFIX)) localStorage.removeItem(key)
    if (supported()) void caches.delete(NAME)
  } catch {
    // Nothing to clear
  }
}
