'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, Film, Loader2, Upload, Video, X } from 'lucide-react'
import { FancySelect, Modal } from '@somgov/ui'
import { useApi } from '@/lib/auth'
import { uploadVisionScene, type UploadPlan, type UploadProgress } from '@/lib/vision-upload'

export type VisionCameraOption = {
  id: string
  name: string
  code?: string
  district?: string
}

type Phase = 'form' | 'uploading' | 'done' | 'error'


function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(2)} GB`
}

function fmtEta(sec: number | null | undefined) {
  if (sec == null || !Number.isFinite(sec)) return '—'
  if (sec < 60) return `${Math.ceil(sec)}s`
  const m = Math.floor(sec / 60)
  const s = Math.ceil(sec % 60)
  return `${m}m ${s}s`
}

export function CreateVisionSceneModal({
  open,
  onOpenChange,
  cameras,
  onUploaded,
  onViewScene,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  cameras: VisionCameraOption[]
  /** Fired once storage confirmed the upload and processing is queued. */
  onUploaded: (sceneId: string) => void
  /** "View progress" after success. */
  onViewScene: (sceneId: string) => void
}) {
  const { api, token } = useApi()
  const [name, setName] = useState('')
  const [cameraId, setCameraId] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [phase, setPhase] = useState<Phase>('form')
  const [progress, setProgress] = useState<UploadProgress | null>(null)
  const [error, setError] = useState('')
  const [sceneId, setSceneId] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  /** Kept after a failure so "Upload" continues from the parts already stored. */
  const resumeRef = useRef<{ file: File; sceneId: string; plan: UploadPlan; done: Map<number, string> } | null>(null)
  const videoInputRef = useRef<HTMLInputElement>(null)

  const busy = phase === 'uploading'
  const cameraOptions = useMemo(
    () =>
      cameras.map((c) => ({
        value: c.id,
        label: (
          <span className="flex w-full items-center justify-between gap-3">
            <span className="truncate font-medium">{c.name}</span>
            <span className="shrink-0 text-[11px] uppercase tracking-wide text-[#94a3b8]">
              {c.code || c.district || c.id}
            </span>
          </span>
        ),
      })),
    [cameras],
  )

  // Reset only when the dialog opens. Depending on `cameras` would wipe a finished upload when the list reloads.
  useEffect(() => {
    if (!open) return
    setName('')
    setFile(null)
    setProgress(null)
    setError('')
    setSceneId(null)
    setPhase('form')
    resumeRef.current = null
  }, [open])

  useEffect(() => {
    if (!cameraId && cameras[0]?.id) setCameraId(cameras[0].id)
  }, [cameras, cameraId])

  const selectedCamera = cameras.find((c) => c.id === cameraId)

  function pickVideo(next: File | null | undefined) {
    if (!next) return
    const ok = next.type.startsWith('video/') || /\.(mp4|mov)$/i.test(next.name)
    if (!ok) {
      setError('Use an MP4 or MOV recording.')
      return
    }
    setError('')
    setFile(next)
    if (!name.trim()) {
      setName(next.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim())
    }
  }

  function requestClose(next: boolean) {
    if (!next && busy) return
    onOpenChange(next)
  }

  async function startUpload() {
    if (!file || !token || !cameraId) return
    setError('')
    setProgress(null)
    setPhase('uploading')
    abortRef.current = new AbortController()
    try {
      let job = resumeRef.current?.file === file ? resumeRef.current : null
      if (!job) {
        const created = await api<{ scene: { id: string }; upload: UploadPlan }>('/vision/scenes', {
          method: 'POST',
          body: JSON.stringify({
            name: name.trim() || file.name,
            cameraId,
            cameraName: selectedCamera?.name,
            fileName: file.name,
            fileSize: file.size,
            contentType: file.type || 'video/mp4',
            hasEvents: false,
            process: true,
          }),
        })
        job = { file, sceneId: created.scene.id, plan: created.upload, done: new Map() }
        resumeRef.current = job
      }
      setSceneId(job.sceneId)
      await uploadVisionScene({
        api,
        token,
        sceneId: job.sceneId,
        file,
        plan: job.plan,
        done: job.done,
        signal: abortRef.current.signal,
        onProgress: setProgress,
      })
      resumeRef.current = null
      setPhase('done')
      setProgress((prev) => (prev ? { ...prev, percent: 100, phase: 'saving' } : prev))
      onUploaded(job.sceneId)
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setPhase('form')
        setProgress(null)
        setError('Upload cancelled.')
        return
      }
      setPhase('error')
      const reason = err instanceof Error ? err.message : 'Upload failed'
      setError(`${reason.replace(/\.$/, '')}. Press Upload to continue where it stopped.`)
    }
  }

  function cancelUpload() {
    abortRef.current?.abort()
  }

  const percent = progress?.percent ?? (phase === 'done' ? 100 : 0)
  const uploadDisabled = !file || !cameraId

  return (
    <Modal
      open={open}
      onOpenChange={requestClose}
      title="Upload scene"
      bare
      className="w-[min(520px,calc(100%-2rem))]"
    >
      <div className="flex flex-col bg-white px-5 pb-5 pt-4">
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#94a3b8]">Camera Vision</p>
            <h2 className="mt-0.5 text-[22px] font-semibold leading-tight tracking-tight text-[#0a0a0a]">
              {phase === 'uploading' || phase === 'done' ? 'Uploading scene' : 'Upload scene'}
            </h2>
            <p className="mt-1 text-[13px] leading-snug text-[#9ca3af]">
              {phase === 'uploading' || phase === 'done'
                ? 'Keep this window open until the upload finishes.'
                : 'The original is stored unchanged. Vehicles are detected once, in the background.'}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => requestClose(false)}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#9ca3af] transition hover:bg-[#F4F4F5] hover:text-[#111827] disabled:opacity-40"
            aria-label="Close"
          >
            <X className="h-4 w-4" strokeWidth={1.85} />
          </button>
        </div>

        <div className="border-t border-[#EFEFEF]" />

        {phase === 'form' || phase === 'error' ? (
          <div className="mt-4 space-y-3">
            <label className="block space-y-1">
              <span className="text-[13px] font-medium text-[#52525b]">Scene name</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="h-11 w-full rounded-[12px] border border-[#E8E8E8] bg-white px-3.5 text-[15px] text-[#0a0a0a] outline-none transition placeholder:text-[#b0b0b0] focus:border-[#111827]"
                placeholder="KM4 evening sweep"
              />
            </label>

            <div className="space-y-1.5">
              <span className="text-[13px] font-medium text-[#52525b]">Camera</span>
              {cameraOptions.length ? (
                <FancySelect
                  value={cameraId}
                  onValueChange={setCameraId}
                  placeholder="Select camera"
                  options={cameraOptions}
                />
              ) : (
                <p className="rounded-[12px] border border-dashed border-[#E8E8E8] px-3 py-3 text-sm text-[#9ca3af]">
                  No cameras in registry. Add cameras under CCTV first.
                </p>
              )}
              {selectedCamera ? (
                <p className="text-[12px] text-[#94a3b8]">
                  {selectedCamera.district ? `${selectedCamera.district} · ` : ''}
                  {selectedCamera.code || selectedCamera.id}
                </p>
              ) : null}
            </div>

            <div
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') videoInputRef.current?.click()
              }}
              onClick={() => videoInputRef.current?.click()}
              onDragEnter={(e) => {
                e.preventDefault()
                setDragOver(true)
              }}
              onDragOver={(e) => {
                e.preventDefault()
                setDragOver(true)
              }}
              onDragLeave={(e) => {
                e.preventDefault()
                setDragOver(false)
              }}
              onDrop={(e) => {
                e.preventDefault()
                setDragOver(false)
                pickVideo(e.dataTransfer.files?.[0])
              }}
              className={`relative overflow-hidden rounded-[16px] border-2 border-dashed px-5 py-4 text-center transition ${
                dragOver
                  ? 'border-[#111827] bg-[#FAFAFA]'
                  : file
                    ? 'border-[#111827]/40 bg-[#FAFAFA]'
                    : 'border-[#E5E7EB] bg-white hover:border-[#CFCFCF]'
              }`}
            >
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#F4F4F5] text-[#52525b]">
                {file ? <Film className="h-5 w-5" strokeWidth={1.7} /> : <Upload className="h-5 w-5" strokeWidth={1.7} />}
              </div>
              <p className="mt-3 text-[15px] font-semibold text-[#0a0a0a]">{file ? file.name : 'Drop MP4 / MOV here'}</p>
              <p className="mt-1 text-[13px] text-[#9ca3af]">
                {file ? fmtBytes(file.size) : 'or click to choose a traffic recording · up to 30 minutes'}
              </p>
              <input
                ref={videoInputRef}
                type="file"
                accept="video/mp4,video/quicktime,.mp4,.mov"
                className="hidden"
                onChange={(e) => pickVideo(e.target.files?.[0] || null)}
              />
            </div>

            {error ? <p className="text-sm text-rose-600">{error}</p> : null}

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => requestClose(false)}
                className="flex h-12 flex-1 items-center justify-center rounded-full border border-[#E8E8E8] text-[15px] font-semibold text-[#52525b] transition hover:bg-[#F8FAFC]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={uploadDisabled}
                onClick={startUpload}
                className="flex h-12 flex-[1.4] items-center justify-center gap-2 rounded-full bg-[#111827] text-[15px] font-semibold text-white transition hover:bg-black disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Video className="h-4 w-4" strokeWidth={1.8} />
                Upload
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            <div className="rounded-[16px] border border-[#EFEFEF] bg-[#FAFAFA] p-3.5">
              <div className="flex items-start gap-3">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#111827] text-white">
                  {phase === 'done' ? (
                    <CheckCircle2 className="h-5 w-5" strokeWidth={1.7} />
                  ) : (
                    <Loader2 className="h-5 w-5 animate-spin" strokeWidth={1.7} />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px] font-semibold text-[#0a0a0a]">{name || file?.name}</p>
                  <p className="mt-0.5 text-[13px] text-[#9ca3af]">
                    {selectedCamera?.name || cameraId}
                    {file ? ` · ${fmtBytes(file.size)}` : ''}
                  </p>
                </div>
                <span className="rounded-full bg-white px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide text-[#52525b] ring-1 ring-[#E8E8E8]">
                  {phase === 'done' ? 'Queued' : progress?.phase === 'saving' ? 'Saving' : 'Uploading'}
                </span>
              </div>

              <div className="mt-4">
                <div className="mb-1.5 flex items-center justify-between text-[12px] text-[#64748b]">
                  <span>
                    {phase === 'done'
                      ? 'Uploaded — detection is queued'
                      : progress?.phase === 'saving'
                        ? 'Saving scene record…'
                        : 'Uploading to storage…'}
                  </span>
                  <span className="font-semibold text-[#0a0a0a]">{percent}%</span>
                </div>
                <div className="h-2.5 overflow-hidden rounded-full bg-[#E8E8E8]">
                  <div
                    className="h-full rounded-full bg-[#111827] transition-[width] duration-300 ease-out"
                    style={{ width: `${percent}%` }}
                  />
                </div>
                {progress ? (
                  <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[12px] text-[#94a3b8]">
                    <span>
                      {fmtBytes(progress.bytesSent)} / {fmtBytes(progress.totalBytes)}
                    </span>
                    {progress.speedBps > 0 ? (
                      <span>{(progress.speedBps / 1024 / 1024).toFixed(2)} MB/s</span>
                    ) : null}
                    {progress.phase === 'uploading' ? <span>ETA {fmtEta(progress.etaSec)}</span> : null}
                  </div>
                ) : null}
              </div>
            </div>

            {error ? <p className="text-sm text-rose-600">{error}</p> : null}

            <div className="flex gap-2 pt-1">
              {busy ? (
                <button
                  type="button"
                  onClick={cancelUpload}
                  className="flex h-12 flex-1 items-center justify-center rounded-full border border-[#E8E8E8] text-[15px] font-semibold text-[#52525b] transition hover:bg-[#F8FAFC]"
                >
                  Cancel upload
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => requestClose(false)}
                  className="flex h-12 flex-1 items-center justify-center rounded-full border border-[#E8E8E8] text-[15px] font-semibold text-[#52525b] transition hover:bg-[#F8FAFC]"
                >
                  Close
                </button>
              )}
              {phase === 'done' && sceneId ? (
                <button
                  type="button"
                  onClick={() => onViewScene(sceneId)}
                  className="flex h-12 flex-[1.4] items-center justify-center rounded-full bg-[#111827] text-[15px] font-semibold text-white transition hover:bg-black"
                >
                  View progress
                </button>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}
