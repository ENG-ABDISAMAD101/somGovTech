'use client'

import { useEffect, useState } from 'react'
import { Upload, X } from 'lucide-react'
import { checkCaseFile } from '@/lib/case-upload'

/**
 * Collects one case clip. The page starts the upload and plays the local file straight away,
 * so the dialog closes as soon as a file is chosen. Separate from Camera Vision: no traffic scene is created.
 */
export function CaseUploadDialog({
  open,
  onOpenChange,
  onStart,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onStart: (file: File, name: string) => void
}) {
  const [name, setName] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) {
      setFile(null)
      setName('')
      setError('')
    }
  }, [open])

  function pick(next: File | null) {
    setError('')
    if (!next) return
    const problem = checkCaseFile(next)
    if (problem) {
      setError(problem)
      return
    }
    setFile(next)
    if (!name.trim()) setName(next.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim())
  }

  function send() {
    if (!file) return
    onStart(file, name)
    onOpenChange(false)
  }

  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" role="dialog" aria-modal="true" aria-label="Upload case footage">
      <div className="w-full max-w-lg rounded-3xl bg-white p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#8B8F96]">Violation finder</p>
            <h2 className="mt-1 font-serif text-2xl text-[#111827]">Upload case footage</h2>
            <p className="mt-1 text-sm text-[#6b7280]">
              Stored unchanged, kept apart from traffic scenes. The clip plays as soon as you choose it. Nothing is analysed until you run a scan.
            </p>
          </div>
          <button type="button" onClick={() => onOpenChange(false)} className="rounded-full p-1 text-[#6b7280] hover:bg-slate-100" aria-label="Close">
            <X className="h-5 w-5" aria-hidden />
          </button>
        </div>

        <div className="mt-5 flex flex-col gap-4">
          <label className="flex flex-col gap-1.5 text-sm font-medium text-[#111827]">
            Case name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Checkpoint 3 · 12 March"
              className="h-11 rounded-2xl border border-[#E5E7EB] bg-[#F7F8FA] px-4 text-base outline-none focus:border-[#0f172a] focus:bg-white focus:ring-4 focus:ring-[#0f172a]/10"
            />
          </label>

          <div
            onDragOver={(e) => {
              e.preventDefault()
              setDragOver(true)
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault()
              setDragOver(false)
              pick(e.dataTransfer.files?.[0] ?? null)
            }}
            className={`flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed p-6 text-center transition ${
              dragOver ? 'border-[#0f172a] bg-[#f8fafc]' : 'border-[#d1d5db]'
            }`}
          >
            <Upload className="h-6 w-6 text-[#6b7280]" aria-hidden />
            {file ? (
              <p className="text-sm font-medium text-[#111827]">
                {file.name} · {(file.size / 1024 / 1024).toFixed(1)} MB
              </p>
            ) : (
              <p className="text-sm text-[#374151]">Drop an MP4 or MOV here</p>
            )}
            <label className="cursor-pointer text-xs font-semibold text-[#0f172a] underline-offset-4 hover:underline">
              {file ? 'Choose another file' : 'Choose a file'}
              <input
                type="file"
                accept="video/mp4,video/quicktime,.mp4,.mov,.m4v"
                className="sr-only"
                onChange={(e) => pick(e.target.files?.[0] ?? null)}
              />
            </label>
          </div>

          {error ? <p className="text-sm text-rose-600">{error}</p> : null}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="h-10 rounded-full border border-[#E5E7EB] px-4 text-sm font-semibold text-[#374151] hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={send}
              disabled={!file}
              className="h-10 rounded-full bg-[#0f172a] px-5 text-sm font-semibold text-white hover:bg-[#1e293b] disabled:cursor-not-allowed disabled:opacity-40"
            >
              Upload case
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
