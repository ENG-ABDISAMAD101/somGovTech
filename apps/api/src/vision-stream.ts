/** Bridge to the local vision-worker streaming session server. */

const DEFAULT_STREAM = 'http://127.0.0.1:8091'

export function visionStreamBase(): string {
  return String(process.env.VISION_STREAM_URL || DEFAULT_STREAM).replace(/\/$/, '')
}

export async function streamFetch(path: string, init?: RequestInit): Promise<Response> {
  const url = `${visionStreamBase()}${path.startsWith('/') ? path : `/${path}`}`
  const res = await fetch(url, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers || {}),
    },
  })
  return res
}

export function streamUnavailableError(err: unknown) {
  const message = err instanceof Error ? err.message : String(err)
  return {
    error: {
      code: 'STREAM_UNAVAILABLE',
      message: `Vision stream server unreachable at ${visionStreamBase()}. Start: cd apps/vision-worker && python -m vision_worker.stream. (${message})`,
    },
  }
}
