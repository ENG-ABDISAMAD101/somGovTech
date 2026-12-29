'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { ImageUp, Loader2, ScanLine } from 'lucide-react'
import { useApi } from '@/lib/auth'
import { HERO_BG, OUTCOME, ReviewReasons, STATUS_NOTE, heroFor, money, type TaxSummaryLike } from '@/components/anpr-ui'

type Verification = { outcome?: string; reasons?: string[]; taxMeaning?: string | null; candidateOnly?: boolean }
type Detection = {
  plate?: string
  rawText?: string | null
  ocrConfidence?: number | null
  ocrConfidenceMeasured?: boolean
  detectionConfidence?: number | null
  bbox?: { x: number; y: number; w: number; h: number }
  manualReview?: boolean
  reviewReasons?: string[]
  found?: boolean
  vehicle?: { id: string; plate?: { raw?: string }; category?: string; color?: string; district?: string; taxSummary?: TaxSummaryLike; owner?: { name?: string } | null } | null
  verification?: Verification
}
type Result = {
  detectionStatus?: string
  systemError?: boolean
  manualReview?: boolean
  reviewReasons?: string[]
  detections?: Detection[]
  plateBoxes?: Array<{ bbox?: { x: number; y: number; w: number; h: number }; detectionConfidence?: number | null }>
  verification?: Verification
  notice?: string
  note?: string
}

const pct = (n?: number | null) => (typeof n === 'number' ? `${Math.round(n * 100)}%` : 'not measured')

export default function AnprPage() {
  const { api } = useApi()
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<Result | null>(null)
  const [error, setError] = useState<{ status?: number; message: string } | null>(null)
  const [ms, setMs] = useState<number | null>(null)
  const [drag, setDrag] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])

  const pick = useCallback((next: File | null | undefined) => {
    if (!next) return
    setFile(next); setResult(null); setError(null); setMs(null)
    setPreview((old) => { if (old) URL.revokeObjectURL(old); return URL.createObjectURL(next) })
  }, [])

  async function run() {
    if (!file) return
    setBusy(true); setError(null); setResult(null)
    const started = performance.now()
    try {
      const form = new FormData()
      form.append('frame', file)
      setResult(await api<Result>('/live/plate-ocr', { method: 'POST', body: form }))
      setMs(Math.round(performance.now() - started))
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Request failed'
      setError({ message })
    } finally {
      setBusy(false)
    }
  }

  const detections = result?.detections ?? []
  const status = result?.detectionStatus
  const boxes = result?.plateBoxes ?? []

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-[#0B1F3A]">ANPR Center</h1>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border-2 border-emerald-600 bg-emerald-50 p-3">
            <p className="text-sm font-semibold text-[#0B1F3A]">Image recognition</p>
            <p className="text-xs text-slate-600">You are here. Upload a still image.</p>
          </div>
          <Link href="/live" className="rounded-xl border border-slate-200 bg-white p-3 hover:border-emerald-600">
            <p className="text-sm font-semibold text-[#0B1F3A]">Live camera</p>
            <p className="text-xs text-slate-600">Open the live camera view (preliminary reads only).</p>
          </Link>
          <div className="rounded-xl border border-slate-200 bg-slate-100 p-3 opacity-90" aria-disabled="true">
            <p className="text-sm font-semibold text-slate-700">Video analysis <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">Temporarily unavailable</span></p>
            <p className="text-xs text-slate-600">The video processing worker is not running, so uploaded recordings are not analysed.</p>
          </div>
        </div>
        <p className="mt-3 text-sm text-slate-600">Upload a still image. The plate is located, read, and compared with the fictional demo registry. Results are preliminary observations for a person to verify.</p>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div
            onDragOver={(e) => { e.preventDefault(); setDrag(true) }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); setDrag(false); pick(e.dataTransfer.files?.[0]) }}
            onClick={() => input.current?.click()}
            className={`flex min-h-[260px] cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-3 text-center transition ${drag ? 'border-emerald-600 bg-emerald-50' : 'border-slate-300 bg-slate-50 hover:border-emerald-600'}`}
          >
            {preview ? (
              <div className="relative">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={preview} alt="Selected frame" className="max-h-[360px] rounded-lg object-contain" />
                {boxes.map((box, i) => box.bbox ? (
                  <span key={i} className="pointer-events-none absolute rounded-sm border-2 border-emerald-500" style={{ left: `${box.bbox.x * 100}%`, top: `${box.bbox.y * 100}%`, width: `${box.bbox.w * 100}%`, height: `${box.bbox.h * 100}%` }} />
                ) : null)}
              </div>
            ) : (
              <>
                <ImageUp className="h-9 w-9 text-slate-400" strokeWidth={1.5} />
                <p className="text-sm font-medium text-[#0B1F3A]">Drop an image here or click to choose</p>
                <p className="text-xs text-slate-500">JPEG or PNG. Use authorized or fictional test images only.</p>
              </>
            )}
            <input ref={input} type="file" accept="image/*" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
          </div>
          <div className="mt-3 flex items-center justify-between gap-3">
            <p className="truncate text-xs text-slate-500">{file ? file.name : 'No image selected'}</p>
            <button type="button" disabled={!file || busy} onClick={() => void run()} className="inline-flex h-10 items-center gap-2 rounded-full bg-[#047857] px-5 text-sm font-semibold text-white transition hover:bg-[#065f46] disabled:cursor-not-allowed disabled:opacity-50">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ScanLine className="h-4 w-4" />}
              {busy ? 'Reading…' : 'Run recognition'}
            </button>
          </div>
          <p className="mt-2 text-xs text-slate-500">Each request is written to the audit log. The image itself is not stored.</p>
        </section>

        <section className="space-y-3" aria-live="polite">
          {busy ? <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600 shadow-sm">Detecting plates and reading text. This can take a few seconds on this machine.</div> : null}

          {error ? (
            <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900">
              <p className="font-semibold">System error — no reading was produced</p>
              <p className="mt-1">{/CV_DOWN|503|unavailable/i.test(error.message) ? 'The recognition service is unavailable. Nothing was simulated.' : error.message}</p>
              <p className="mt-1 text-xs">This says nothing about the vehicle.</p>
            </div>
          ) : null}

          {result && !detections.length ? (
            <div className={`rounded-2xl border p-4 text-sm shadow-sm ${result.systemError ? 'border-rose-200 bg-rose-50 text-rose-900' : 'border-slate-200 bg-white text-slate-700'}`}>
              <p className="font-semibold">{result.systemError ? 'System problem' : 'No plate reading'}{status ? <span className="ml-2 font-normal text-xs opacity-70">({status.replace(/_/g, ' ')})</span> : null}</p>
              <p className="mt-1">{(status && STATUS_NOTE[status]) || result.notice || 'Nothing could be read from this image.'}</p>
              {boxes.length ? <p className="mt-1 text-xs">{boxes.length} possible plate region(s) were located but no text was read.</p> : null}
              <p className="mt-2 text-xs opacity-80">An empty result is never evidence that a vehicle is unregistered.</p>
            </div>
          ) : null}

          {detections.map((d, index) => {
            const outcome = OUTCOME[d.verification?.outcome ?? 'manual_review'] ?? OUTCOME.manual_review
            const reasons = [...new Set([...(d.reviewReasons ?? []), ...(d.verification?.reasons ?? [])])].filter((r) => r !== 'no_exact_record_in_registry' || d.verification?.outcome === 'no_registry_match')
            const sum = d.vehicle?.taxSummary
            const hero = heroFor(d.verification?.outcome, sum)
            return (
              <article key={index} className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                <div className={`flex flex-wrap items-center justify-between gap-2 px-4 py-3 ${HERO_BG[hero.tone]}`}>
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wider opacity-80">Plate {index + 1} of {detections.length} · tax payment</p>
                    <p className="text-2xl font-bold">{hero.label}</p>
                  </div>
                  <p className="font-mono text-2xl font-bold tracking-[0.12em]">{d.plate || '—'}</p>
                </div>
                <div className="p-4">
                  <p className="text-xs text-slate-600">{outcome.label}. {outcome.hint}</p>
                  {reasons.length ? <div className="mt-2"><ReviewReasons reasons={reasons} /></div> : null}

                  {d.vehicle ? (
                    <div className="mt-3 space-y-3">
                      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
                        <div><dt className="text-xs text-slate-500">Vehicle</dt><dd className="font-semibold text-[#0B1F3A]">{d.vehicle.plate?.raw} · {d.vehicle.category}{d.vehicle.color ? ` · ${d.vehicle.color}` : ''}</dd></div>
                        <div><dt className="text-xs text-slate-500">Owner</dt><dd className="font-semibold text-[#0B1F3A]">{d.vehicle.owner?.name ?? 'Not shown for this role'}</dd></div>
                        <div><dt className="text-xs text-slate-500">District</dt><dd className="font-semibold text-[#0B1F3A]">{d.vehicle.district ?? '—'}</dd></div>
                      </dl>
                      <dl className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 text-sm sm:grid-cols-4">
                        <div><dt className="text-xs text-slate-500">Assessed</dt><dd className="text-lg font-bold text-[#0B1F3A]">{money(sum?.totalAssessed)}</dd></div>
                        <div><dt className="text-xs text-slate-500">Verified paid</dt><dd className="text-lg font-bold text-emerald-700">{money(sum?.totalVerified ?? sum?.totalPaid)}</dd></div>
                        <div><dt className="text-xs text-slate-500">Outstanding</dt><dd className="text-lg font-bold text-rose-700">{money(sum?.outstandingBalance)}</dd></div>
                        <div><dt className="text-xs text-slate-500">Next due</dt><dd className="text-lg font-bold text-[#0B1F3A]">{sum?.nextDueAt ? String(sum.nextDueAt).slice(0, 10) : '—'}</dd></div>
                      </dl>
                      {sum?.pendingVerificationCount ? <p className="text-xs text-amber-800">{money(sum.pendingVerificationAmount)} recorded and awaiting verification. It is not counted as paid.</p> : null}
                      {sum?.overdueCount ? <p className="text-xs text-rose-800">{sum.overdueCount} assessment(s) past due date · {money(sum.overdueAmount)}</p> : null}
                      <p className="text-xs text-slate-500">Licence status is shown separately on the vehicle record. <Link href={`/vehicles/${d.vehicle.id}`} className="font-semibold text-[#047857] hover:underline">Open record</Link></p>
                    </div>
                  ) : (
                    <p className="mt-3 text-sm text-slate-600">{d.verification?.outcome === 'no_registry_match' ? 'No record in the fictional demo registry. This is not proof of non-registration.' : 'No registry information is available for this reading.'}</p>
                  )}

                  <details className="mt-3 rounded-lg border border-slate-200 text-sm">
                    <summary className="cursor-pointer px-3 py-2 font-semibold text-slate-700">Reading details</summary>
                    <dl className="grid grid-cols-2 gap-3 px-3 pb-3">
                      <div className="col-span-2"><dt className="text-xs text-slate-500">Raw OCR text (exactly as read)</dt><dd className="mt-0.5 whitespace-pre-wrap rounded-lg bg-slate-50 px-3 py-2 font-mono text-[13px] text-slate-800">{d.rawText ?? '—'}</dd></div>
                      <div><dt className="text-xs text-slate-500">Registration candidate</dt><dd className="font-mono font-semibold text-[#0B1F3A]">{d.plate || '—'}</dd></div>
                      <div />
                      <div><dt className="text-xs text-slate-500">OCR confidence</dt><dd className="font-semibold text-[#0B1F3A]">{d.ocrConfidenceMeasured === false ? 'not measured' : pct(d.ocrConfidence)}</dd></div>
                      <div><dt className="text-xs text-slate-500">Plate-detection confidence</dt><dd className="font-semibold text-[#0B1F3A]">{pct(d.detectionConfidence)}</dd></div>
                    </dl>
                  </details>
                  <p className="mt-2 text-xs text-slate-500">Preliminary candidate match against a fictional registry. A person must confirm. No reminder or enforcement action is triggered.</p>
                </div>
              </article>
            )
          })}

          {result && detections.length ? (
            <p className="px-1 text-xs text-slate-500">Status: {status?.replace(/_/g, ' ')}{ms ? ` · ${ms} ms` : ''} · Detections do not establish a violation.</p>
          ) : null}
        </section>
      </div>
    </div>
  )
}
