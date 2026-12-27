import { API } from '@/lib/auth'

export const CASE_MAX_BYTES = 50 * 1024 * 1024

/** Client-side checks, so a bad file is refused before any bytes are sent. Returns an error message or null. */
export function checkCaseFile(file: File): string | null {
  if (file.size > CASE_MAX_BYTES) return 'This file is larger than 50 MB. Trim the clip and try again.'
  if (!/\.(mp4|mov|m4v)$/i.test(file.name) && !file.type.startsWith('video/')) return 'Choose an MP4 or MOV video.'
  return null
}

/**
 * Send one case clip to the API. Progress is real bytes sent; `saving` turns on once every byte has
 * left the browser and the server is still writing the file to storage.
 */
export function uploadCaseFile(opts: {
  file: File
  name: string
  token: string
  onProgress: (percent: number, saving: boolean) => void
}): { done: Promise<{ key: string }>; abort: () => void } {
  const xhr = new XMLHttpRequest()
  const done = new Promise<{ key: string }>((resolve, reject) => {
    const form = new FormData()
    form.append('name', opts.name.trim() || opts.file.name)
    form.append('file', opts.file, opts.file.name)
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return
      const percent = Math.round((e.loaded / e.total) * 100)
      opts.onProgress(percent, percent >= 100)
    }
    xhr.onload = () => {
      let body: { key?: string; error?: { message?: string } } = {}
      try {
        body = JSON.parse(xhr.responseText || '{}')
      } catch {
        /* non-JSON response is reported below */
      }
      if (xhr.status >= 200 && xhr.status < 300 && body.key) resolve({ key: body.key })
      else
        reject(
          new Error(
            body.error?.message ??
              (xhr.status === 413 ? 'This file is too large for the server limit (50 MB).' : `Upload failed (HTTP ${xhr.status}).`),
          ),
        )
    }
    xhr.onerror = () => reject(new Error('Could not reach the server. Check the API is running.'))
    xhr.onabort = () => reject(new Error('Upload cancelled.'))
    xhr.open('POST', `${API}/violations/cases`)
    xhr.setRequestHeader('Authorization', `Bearer ${opts.token}`)
    xhr.send(form)
  })
  return { done, abort: () => xhr.abort() }
}
