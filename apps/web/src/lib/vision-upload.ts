/**
 * Upload for Camera Vision. Uploads only — no analysis is triggered.
 *
 * - Direct: S3/R2 parts and the events JSON are PUT straight to the presigned URLs from the create call.
 * - Relay: if the browser cannot reach storage directly (usually a bucket CORS rule that is not set up),
 *   the same bytes go through the API part endpoint. The UI reports which route is in use.
 * - Local storage (dev) has no presigned URLs, so it always uses the relay route.
 * - Progress is real bytes sent over the wire. Nothing is estimated or faked.
 */

export const CONCURRENCY = 2
/** A weak link drops requests; each part gets several tries before the upload stops. */
const MAX_ATTEMPTS = 8
const MAX_BACKOFF_MS = 15000
const PROGRESS_INTERVAL_MS = 120

export type UploadPlan = {
  uploadId: string
  partSize: number
  partCount: number
  mode: 'local' | 's3'
  parts: { partNumber: number; url: string | null; localPath: string }[]
  events: { url: string | null; localPath: string } | null
}

export type UploadProgress = {
  bytesSent: number
  totalBytes: number
  percent: number
  speedBps: number
  etaSec: number | null
  phase: 'uploading' | 'saving'
  /** True once any bytes went through the API because direct storage upload was blocked. */
  relay: boolean
}

type Api = <T>(path: string, init?: RequestInit & { rawBody?: BodyInit | null }) => Promise<T>

/** The request never got an HTTP response (blocked, CORS, offline). Safe to relay. */
class NetworkError extends Error {}

function putWithProgress(opts: {
  url: string
  blob: Blob
  headers: Record<string, string>
  signal?: AbortSignal
  onBytes?: (loaded: number) => void
}): Promise<{ status: number; etag: string; bodyText: string }> {
  const { url, blob, headers, signal, onBytes } = opts
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', url)
    for (const [key, value] of Object.entries(headers)) {
      if (value != null && value !== '') xhr.setRequestHeader(key, String(value))
    }

    const onAbort = () => {
      xhr.abort()
      reject(new DOMException('Upload aborted', 'AbortError'))
    }
    if (signal) {
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onBytes?.(event.loaded)
    }
    xhr.onload = () => {
      signal?.removeEventListener('abort', onAbort)
      const etag = (xhr.getResponseHeader('etag') || xhr.getResponseHeader('ETag') || '').replaceAll('"', '')
      resolve({ status: xhr.status, etag, bodyText: xhr.responseText || '' })
    }
    xhr.onerror = () => {
      signal?.removeEventListener('abort', onAbort)
      reject(new NetworkError('Network error during upload.'))
    }
    xhr.onabort = () => {
      signal?.removeEventListener('abort', onAbort)
      reject(new DOMException('Upload aborted', 'AbortError'))
    }
    xhr.send(blob)
  })
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Run tasks with at most `limit` in flight; the first failure aborts the rest. */
async function runPool(tasks: Array<() => Promise<void>>, limit: number, abort: AbortController) {
  let next = 0
  const worker = async () => {
    while (next < tasks.length) {
      const index = next++
      try {
        await tasks[index]()
      } catch (err) {
        abort.abort()
        throw err
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker))
}

export async function uploadVisionScene(opts: {
  api: Api
  token: string
  sceneId: string
  file: File
  eventsFile?: File | null
  plan: UploadPlan
  onProgress?: (p: UploadProgress) => void
  signal?: AbortSignal
  /** Parts already stored (part number to ETag). Pass the same map again to resume. */
  done?: Map<number, string>
}): Promise<void> {
  const { api, token, sceneId, file, eventsFile = null, plan, onProgress, signal, done = new Map() } = opts
  const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000'
  const totalBytes = file.size + (eventsFile?.size ?? 0)
  const sent = new Map<string, number>()
  const t0 = performance.now()
  let lastEmit = 0
  let relay = false
  let directWorked = done.size > 0

  const abort = new AbortController()
  const onOuterAbort = () => abort.abort()
  signal?.addEventListener('abort', onOuterAbort, { once: true })

  const emit = (force: boolean, phase: UploadProgress['phase'] = 'uploading') => {
    const now = performance.now()
    if (!force && now - lastEmit < PROGRESS_INTERVAL_MS) return
    lastEmit = now
    let bytesSent = 0
    for (const v of sent.values()) bytesSent += v
    const speedBps = bytesSent / Math.max(0.001, (now - t0) / 1000)
    const remain = Math.max(0, totalBytes - bytesSent)
    onProgress?.({
      bytesSent,
      totalBytes,
      percent: totalBytes ? Math.min(100, Math.floor((bytesSent / totalBytes) * 100)) : 100,
      speedBps,
      etaSec: speedBps > 0 ? remain / speedBps : null,
      phase,
      relay,
    })
  }

  /** PUT one body to one URL, retrying HTTP/transient failures. Returns the ETag. */
  async function putWithRetry(
    key: string,
    body: Blob,
    url: string,
    headers: Record<string, string>,
  ): Promise<{ etag: string; bodyText: string }> {
    let attempt = 0
    for (;;) {
      sent.set(key, 0)
      try {
        const res = await putWithProgress({
          url,
          blob: body,
          headers,
          signal: abort.signal,
          onBytes: (loaded) => {
            sent.set(key, loaded)
            emit(false)
          },
        })
        if (res.status < 200 || res.status >= 300) {
          let message = `Upload failed (${res.status})`
          try {
            const parsed = JSON.parse(res.bodyText || '{}') as { error?: { message?: string } }
            if (parsed.error?.message) message = parsed.error.message
          } catch {
            /* not JSON — keep generic message */
          }
          throw new Error(message)
        }
        sent.set(key, body.size)
        emit(true)
        return { etag: res.etag, bodyText: res.bodyText }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err
        attempt += 1
        // Storage that has never answered is probably blocked (CORS): give up early and relay.
        const limit = err instanceof NetworkError && !directWorked && url.startsWith('http') && !url.startsWith(API) ? 3 : MAX_ATTEMPTS
        if (attempt >= limit) throw err
        await sleep(Math.min(MAX_BACKOFF_MS, 500 * 2 ** attempt))
        if (abort.signal.aborted) throw new DOMException('Upload aborted', 'AbortError')
      }
    }
  }

  /** Direct to storage when presigned; falls back to the API relay if the browser cannot reach storage. */
  async function send(key: string, body: Blob, target: { url: string | null; localPath: string }): Promise<string> {
    const relayHeaders = { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' }
    const directHeaders = { 'content-type': 'application/octet-stream' }
    let result: { etag: string; bodyText: string } | null = null
    if (plan.mode === 's3' && target.url) {
      try {
        result = await putWithRetry(key, body, target.url, directHeaders)
        directWorked = true
      } catch (err) {
        // Once direct upload has worked, a failure is the connection, and relaying would only be slower.
        if (!(err instanceof NetworkError) || directWorked) throw err
        relay = true
        emit(true)
      }
    }
    if (!result) {
      result = await putWithRetry(key, body, `${API}${target.localPath}`, relayHeaders)
    }
    let etag = result.etag
    if (!etag && result.bodyText) {
      try {
        etag = (JSON.parse(result.bodyText) as { part?: { etag?: string } }).part?.etag || ''
      } catch {
        /* ignore */
      }
    }
    if (!etag && !key.startsWith('events')) {
      throw new Error(
        plan.mode === 's3' && !relay
          ? 'Storage did not return an ETag. The bucket CORS rule must expose the ETag header.'
          : 'API did not return an ETag for the uploaded part.',
      )
    }
    return etag
  }

  const partResults: { partNumber: number; etag: string }[] = []
  const tasks: Array<() => Promise<void>> = plan.parts.map((part) => async () => {
    if (abort.signal.aborted) throw new DOMException('Upload aborted', 'AbortError')
    const start = (part.partNumber - 1) * plan.partSize
    const blob = file.slice(start, Math.min(file.size, start + plan.partSize))
    let etag = done.get(part.partNumber)
    if (etag === undefined) {
      etag = await send(`part-${part.partNumber}`, blob, part)
      done.set(part.partNumber, etag)
    } else {
      sent.set(`part-${part.partNumber}`, blob.size)
    }
    partResults.push({ partNumber: part.partNumber, etag })
  })
  if (eventsFile) {
    if (!plan.events) throw new Error('Server did not prepare an events upload for this scene.')
    const eventsTarget = plan.events
    tasks.push(async () => {
      await send('events', eventsFile, eventsTarget)
    })
  }

  try {
    await runPool(tasks, CONCURRENCY, abort)
  } catch (err) {
    signal?.removeEventListener('abort', onOuterAbort)
    throw err
  }
  signal?.removeEventListener('abort', onOuterAbort)

  emit(true, 'saving')
  partResults.sort((a, b) => a.partNumber - b.partNumber)
  for (let attempt = 1; ; attempt += 1) {
    try {
      await api(`/vision/scenes/${sceneId}/upload/complete`, {
        method: 'POST',
        body: JSON.stringify({ parts: partResults }),
      })
      return
    } catch (err) {
      if (attempt >= 4) throw err
      await sleep(3000 * attempt)
    }
  }
}
