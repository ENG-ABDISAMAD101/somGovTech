'use client'

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  FileUp,
  FilterX,
  Layers,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { MINISTRIES } from '@somgov/shared'
import { FancySelect, Modal } from '@somgov/ui'
import { useApi } from '@/lib/auth'
import { useI18n } from '@/lib/i18n'
import { PageSkeleton, type SkeletonColumn } from '@/components/skeletons'

type DocRow = {
  id: string
  title: string
  ministryId: string
  ministryName?: string
  language: string
  fileType: string
  chunks: number
  status: string
  uploadedBy?: string
  createdAt: string
  source?: string
  processing?: { progressPct?: number; message?: string }
}

const MINISTRY_FILTERS = [
  { value: 'all', label: 'All ministries' },
  ...MINISTRIES.map((m) => ({ value: m.id, label: m.name })),
]

const STATUS_FILTERS = [
  { value: 'all', label: 'All status' },
  { value: 'UPLOADED', label: 'Uploaded' },
  { value: 'PROCESSING', label: 'Processing' },
  { value: 'INDEXED', label: 'Indexed' },
  { value: 'FAILED', label: 'Failed' },
]

const LANGUAGE_FILTERS = [
  { value: 'all', label: 'All languages' },
  { value: 'so', label: 'Somali' },
  { value: 'en', label: 'English' },
  { value: 'ar', label: 'Arabic' },
  { value: 'mixed', label: 'Mixed' },
]

const FILE_FILTERS = [
  { value: 'all', label: 'All types' },
  { value: 'pdf', label: 'PDF' },
  { value: 'docx', label: 'DOCX' },
  { value: 'txt', label: 'TXT' },
  { value: 'md', label: 'Markdown' },
  { value: 'csv', label: 'CSV' },
]

function StatCard({
  label,
  value,
  icon: Icon,
  tone,
  hint,
}: {
  label: string
  value: number | string
  icon: typeof FileText
  tone: 'white' | 'green' | 'amber' | 'blue' | 'rose'
  hint?: string
}) {
  const tones = {
    white: 'bg-white border-[#e2e8f0] text-[#0f172a]',
    green: 'bg-white border-[#e5e5e5] text-[#15803d]',
    amber: 'bg-white border-[#e5e5e5] text-[#b45309]',
    blue: 'bg-white border-[#e5e5e5] text-[#0a0a0a]',
    rose: 'bg-white border-[#e5e5e5] text-[#e11d48]',
  }
  return (
    <article className={`rounded-2xl border p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] ${tones[tone]}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[13px] font-medium text-[#64748b]">{label}</p>
          <p className="mt-3 text-[32px] font-semibold leading-none tracking-tight text-[#0f172a]">{value}</p>
          {hint ? <p className="mt-2 text-[11px] font-medium text-[#94a3b8]">{hint}</p> : null}
        </div>
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/80 text-current">
          <Icon className="h-[18px] w-[18px]" strokeWidth={1.85} />
        </span>
      </div>
    </article>
  )
}

function StatusPill({ status, progress }: { status: string; progress?: number }) {
  const key = status?.toUpperCase?.() || status
  if (key === 'INDEXED' || key === 'READY') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#15803d]">
        <span className="h-1.5 w-1.5 rounded-full bg-[#22c55e]" />
        Indexed
      </span>
    )
  }
  if (key === 'PROCESSING' || key === 'UPLOADED') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#b45309]">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#f59e0b]" />
        {key === 'UPLOADED' ? 'Uploaded' : 'Processing'}
        {typeof progress === 'number' ? ` ${progress}%` : ''}
      </span>
    )
  }
  if (key === 'FAILED') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#e11d48]">
        <span className="h-1.5 w-1.5 rounded-full bg-[#e11d48]" />
        Failed
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#64748b]">
      <span className="h-1.5 w-1.5 rounded-full bg-[#94a3b8]" />
      {status || '—'}
    </span>
  )
}

function FileThumb({ ext }: { ext?: string }) {
  const label = (ext || 'file').toUpperCase().slice(0, 4)
  const tone =
    label === 'PDF'
      ? 'bg-[#fff1f2] text-[#e11d48]'
      : label === 'DOCX'
        ? 'bg-[#eff6ff] text-[#1d4ed8]'
        : 'bg-[#F1F5F9] text-[#64748b]'
  return (
    <span className={`flex h-11 w-11 flex-col items-center justify-center rounded-xl ${tone}`}>
      <FileText className="h-4 w-4" strokeWidth={1.75} />
      <span className="mt-0.5 text-[8px] font-bold tracking-wide">{label}</span>
    </span>
  )
}

const SKELETON_COLUMNS: SkeletonColumn[] = [
  { label: 'Document', kind: 'media' },
  { label: 'Ministry', kind: 'text' },
  { label: 'Language', kind: 'pill' },
  { label: 'Chunks', kind: 'text' },
  { label: 'Status', kind: 'status' },
  { label: 'Uploaded', kind: 'text' },
  { label: 'Actions', kind: 'actions', actions: 3 },
]

function SkeletonDocuments() {
  const { t } = useI18n()
  return (
    <PageSkeleton
      title={t('nav.documents')}
      description="Official ministry knowledge for SOMGOV AI — answers stay grounded in uploaded documents only."
      action
      stats={4}
      extraStats={2}
      filters={4}
      columns={SKELETON_COLUMNS}
    />
  )
}

export default function DocumentsPage() {
  const { api, token } = useApi()
  const { t } = useI18n()
  const qc = useQueryClient()
  const fileInputRef = useRef<HTMLInputElement>(null)

  const [q, setQ] = useState('')
  const [debouncedQ, setDebouncedQ] = useState('')
  const [ministryId, setMinistryId] = useState('all')
  const [status, setStatus] = useState('all')
  const [language, setLanguage] = useState('all')
  const [fileType, setFileType] = useState('all')

  const [drawer, setDrawer] = useState(false)
  const [title, setTitle] = useState('')
  const [createMinistry, setCreateMinistry] = useState('min-finance')
  const [file, setFile] = useState<File | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [liveId, setLiveId] = useState<string | null>(null)

  useEffect(() => {
    const tmr = setTimeout(() => setDebouncedQ(q), 300)
    return () => clearTimeout(tmr)
  }, [q])

  const stats = useQuery({
    queryKey: ['doc-stats'],
    queryFn: () => api<any>('/ai/documents/stats'),
  })

  const docs = useQuery({
    queryKey: ['docs', debouncedQ, ministryId, status, language, fileType],
    queryFn: () => {
      const params = new URLSearchParams()
      if (debouncedQ) params.set('q', debouncedQ)
      if (ministryId !== 'all') params.set('ministryId', ministryId)
      if (status !== 'all') params.set('status', status)
      if (language !== 'all') params.set('language', language)
      if (fileType !== 'all') params.set('fileType', fileType)
      params.set('limit', '50')
      return api<{ documents: DocRow[] }>(`/ai/documents?${params}`)
    },
  })

  useEffect(() => {
    if (!liveId || !token) return
    const id = setInterval(() => {
      void qc.invalidateQueries({ queryKey: ['docs'] })
      void qc.invalidateQueries({ queryKey: ['doc-stats'] })
    }, 2500)
    return () => clearInterval(id)
  }, [liveId, token, qc])

  const createMut = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error('Choose a file to upload')
      const body = new FormData()
      body.set('title', title)
      body.set('ministryId', createMinistry)
      body.set('language', 'mixed')
      body.set('categoryTags', JSON.stringify(['guidance']))
      body.set('category', 'guidance')
      body.set('access', 'internal')
      body.set('source', 'recorded')
      body.set('file', file)
      return api<{ id: string }>('/ai/documents', { method: 'POST', body })
    },
    onSuccess: (res) => {
      toast.success('Knowledge document created')
      setDrawer(false)
      setLiveId(res.id)
      setTitle('')
      setFile(null)
      void qc.invalidateQueries({ queryKey: ['docs'] })
      void qc.invalidateQueries({ queryKey: ['doc-stats'] })
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'Upload failed'),
  })

  const reindex = useCallback(
    async (id: string) => {
      try {
        await api(`/ai/documents/${id}/reindex`, { method: 'POST' })
        setLiveId(id)
        toast.success('Re-index queued')
        void qc.invalidateQueries({ queryKey: ['docs'] })
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Re-index failed')
      }
    },
    [api, qc],
  )

  const remove = useCallback(
    async (id: string) => {
      if (!confirm('Delete this knowledge document?')) return
      try {
        await api(`/ai/documents/${id}`, { method: 'DELETE' })
        toast.success('Document deleted')
        void qc.invalidateQueries({ queryKey: ['docs'] })
        void qc.invalidateQueries({ queryKey: ['doc-stats'] })
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Delete failed')
      }
    },
    [api, qc],
  )

  const rows = docs.data?.documents ?? []

  const changeHint = useMemo(() => {
    const pct = stats.data?.changePct
    if (pct == null) return undefined
    const sign = pct > 0 ? '+' : ''
    return `${sign}${pct}% vs prior week`
  }, [stats.data?.changePct])

  function resetFilters() {
    setQ('')
    setMinistryId('all')
    setStatus('all')
    setLanguage('all')
    setFileType('all')
  }

  function acceptFile(f: File | null | undefined) {
    if (!f) return
    if (f.size > 50 * 1024 * 1024) {
      toast.error('File must be under 50MB')
      return
    }
    setFile(f)
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault()
    setDragOver(false)
    acceptFile(e.dataTransfer.files?.[0])
  }

  function openCreate() {
    setTitle('')
    setFile(null)
    setCreateMinistry('min-finance')
    if (fileInputRef.current) fileInputRef.current.value = ''
    setDrawer(true)
  }

  if (docs.isLoading && !docs.data) return <SkeletonDocuments />

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-serif text-[40px] font-semibold leading-none tracking-tight text-[#0f172a]">
            {t('nav.documents')}
          </h1>
          <p className="mt-3 max-w-xl text-[15px] text-[#64748b]">
            Official ministry knowledge for SOMGOV AI — answers stay grounded in uploaded documents only.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex h-10 items-center gap-2 rounded-[10px] bg-[#111828] px-4 text-sm font-semibold text-white transition hover:bg-[#1a2233]"
        >
          <Plus className="h-4 w-4" strokeWidth={2} />
          Create document
        </button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Total documents" value={stats.data?.total ?? 0} icon={FileText} tone="white" />
        <StatCard label="Indexed" value={stats.data?.indexed ?? 0} icon={CheckCircle2} tone="green" />
        <StatCard label="Processing" value={stats.data?.processing ?? 0} icon={Loader2} tone="amber" />
        <StatCard label="Failed" value={stats.data?.failed ?? 0} icon={AlertTriangle} tone="rose" />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <StatCard label="Total chunks" value={stats.data?.chunks ?? 0} icon={Layers} tone="blue" />
        <StatCard
          label="Queries this week"
          value={stats.data?.queriesThisWeek ?? 0}
          icon={MessageSquare}
          tone="white"
          hint={changeHint}
        />
      </div>

      <div className="rounded-2xl border border-[#e2e8f0] bg-white p-3 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94a3b8]" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search title, ministry, tags…"
              className="h-10 w-full rounded-xl border border-[#e2e8f0] bg-[#F8FAFC] pl-9 pr-3 text-sm text-[#0f172a] outline-none transition placeholder:text-[#94a3b8] focus:border-[#cbd5e1] focus:bg-white"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <FancySelect value={ministryId} onValueChange={setMinistryId} options={MINISTRY_FILTERS} className="w-[200px]" />
            <FancySelect value={status} onValueChange={setStatus} options={STATUS_FILTERS} className="w-[140px]" />
            <FancySelect value={language} onValueChange={setLanguage} options={LANGUAGE_FILTERS} className="w-[150px]" />
            <FancySelect value={fileType} onValueChange={setFileType} options={FILE_FILTERS} className="w-[130px]" />
            <button
              type="button"
              onClick={resetFilters}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[#e2e8f0] bg-white px-3 text-sm font-medium text-[#64748b] transition hover:bg-[#F8FAFC]"
            >
              <FilterX className="h-3.5 w-3.5" />
              Reset
            </button>
          </div>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-[#e2e8f0] bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[920px] text-left text-sm">
            <thead className="border-b border-[#e2e8f0] bg-[#F8FAFC] text-[12px] font-semibold uppercase tracking-[0.06em] text-[#64748b]">
              <tr>
                <th className="px-4 py-3">Document</th>
                <th className="px-4 py-3">Ministry</th>
                <th className="px-4 py-3">Language</th>
                <th className="px-4 py-3">Chunks</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Uploaded</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-16 text-center">
                    <FileUp className="mx-auto mb-3 h-10 w-10 text-[#cbd5e1]" strokeWidth={1.5} />
                    <p className="font-medium text-[#0f172a]">No knowledge documents yet</p>
                    <p className="mt-1 text-sm text-[#94a3b8]">Upload a PDF, DOCX, or text file to ground SOMGOV AI.</p>
                    <button
                      type="button"
                      onClick={openCreate}
                      className="mt-4 inline-flex h-10 items-center gap-2 rounded-[10px] bg-[#111828] px-4 text-sm font-semibold text-white"
                    >
                      <Plus className="h-4 w-4" />
                      Create document
                    </button>
                  </td>
                </tr>
              ) : (
                rows.map((row) => (
                  <tr key={row.id} className="border-b border-[#f1f5f9] last:border-0 hover:bg-[#F8FAFC]/70">
                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-3">
                        <FileThumb ext={row.fileType} />
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-[#0f172a]">{row.title}</div>
                          <div className="mt-0.5 text-[11px] uppercase tracking-[0.08em] text-[#94a3b8]">
                            {(row.fileType || 'text').toUpperCase()}
                            {row.source ? ` · ${row.source}` : ''}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <span className="inline-flex max-w-[200px] truncate rounded-full bg-[#F1F5F9] px-2.5 py-1 text-xs font-medium text-[#334155]">
                        {row.ministryName || row.ministryId}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-[#64748b]">{(row.language || 'mixed').toUpperCase()}</td>
                    <td className="px-4 py-3.5 font-medium text-[#0f172a]">{row.chunks ?? 0}</td>
                    <td className="px-4 py-3.5">
                      <StatusPill status={row.status} progress={row.processing?.progressPct} />
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="text-[#0f172a]">{row.uploadedBy || '—'}</div>
                      <div className="text-xs text-[#94a3b8]">
                        {row.createdAt ? new Date(row.createdAt).toLocaleDateString() : '—'}
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => reindex(row.id)}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#e2e8f0] bg-white text-[#0f172a] transition hover:bg-[#F8FAFC]"
                          title="Re-index"
                          aria-label="Re-index"
                        >
                          <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.85} />
                        </button>
                        <button
                          type="button"
                          onClick={() => remove(row.id)}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#ffe4e6] bg-[#fff1f2] text-[#e11d48] transition hover:bg-[#ffe4e6]"
                          title="Delete"
                          aria-label="Delete"
                        >
                          <Trash2 className="h-3.5 w-3.5" strokeWidth={1.85} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between border-t border-[#e2e8f0] px-4 py-3 text-xs text-[#64748b]">
          <span>Showing {rows.length} documents</span>
        </div>
      </div>

      <Modal
        open={drawer}
        onOpenChange={(open) => {
          setDrawer(open)
          if (!open) {
            setFile(null)
            if (fileInputRef.current) fileInputRef.current.value = ''
          }
        }}
        title="Create knowledge document"
        light
        scrollable={false}
        className="w-[min(480px,calc(100%-2rem))]"
      >
        <form
          className="space-y-5"
          onSubmit={(e: FormEvent) => {
            e.preventDefault()
            if (!title.trim()) {
              toast.error('Enter a document title')
              return
            }
            if (!file) {
              toast.error('Upload a file')
              return
            }
            createMut.mutate()
          }}
        >
          <label className="block space-y-1.5">
            <span className="text-[13px] font-medium text-[#334155]">Document title</span>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              className="h-11 w-full rounded-xl border border-[#e2e8f0] bg-[#F8FAFC] px-3.5 text-sm outline-none transition focus:border-[#cbd5e1] focus:bg-white"
              placeholder="e.g. Vehicle tax guidance 2026"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-[13px] font-medium text-[#334155]">Ministry</span>
            <FancySelect
              value={createMinistry}
              onValueChange={setCreateMinistry}
              options={MINISTRIES.map((m) => ({ value: m.id, label: m.name }))}
              className="w-full"
            />
          </label>

          <div>
            <span className="mb-1.5 block text-[13px] font-medium text-[#334155]">File</span>
            <button
              type="button"
              onDragOver={(e) => {
                e.preventDefault()
                setDragOver(true)
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={onDrop}
              onClick={() => fileInputRef.current?.click()}
              className={`group relative flex w-full flex-col items-center justify-center overflow-hidden rounded-2xl border px-5 py-8 text-center transition ${
                dragOver
                  ? 'border-[#111828] bg-[#111828]/[0.03] ring-2 ring-[#111828]/10'
                  : file
                    ? 'border-[#dcfce7] bg-[#f0fdf4]'
                    : 'border-dashed border-[#cbd5e1] bg-[linear-gradient(180deg,#F8FAFC_0%,#FFFFFF_100%)] hover:border-[#94a3b8]'
              }`}
            >
              <input
                ref={fileInputRef}
                className="hidden"
                type="file"
                accept=".pdf,.docx,.txt,.md,.csv,.png,.jpg,.jpeg,.webp"
                onChange={(e) => acceptFile(e.target.files?.[0])}
              />
              {file ? (
                <>
                  <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white shadow-[0_1px_2px_rgba(15,23,42,0.06)] ring-1 ring-[#dcfce7]">
                    <FileText className="h-5 w-5 text-[#15803d]" strokeWidth={1.75} />
                  </span>
                  <p className="mt-3 max-w-full truncate text-sm font-semibold text-[#0f172a]">{file.name}</p>
                  <p className="mt-1 text-xs text-[#64748b]">
                    {(file.size / 1024 / 1024).toFixed(2)} MB · ready to upload
                  </p>
                  <span
                    role="button"
                    tabIndex={0}
                    onClick={(e) => {
                      e.stopPropagation()
                      setFile(null)
                      if (fileInputRef.current) fileInputRef.current.value = ''
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.stopPropagation()
                        setFile(null)
                      }
                    }}
                    className="mt-3 inline-flex items-center gap-1 rounded-full bg-white px-3 py-1 text-xs font-medium text-[#64748b] ring-1 ring-[#e2e8f0] hover:text-[#e11d48]"
                  >
                    <X className="h-3 w-3" />
                    Remove
                  </span>
                </>
              ) : (
                <>
                  <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-white shadow-[0_8px_24px_rgba(15,23,42,0.06)] ring-1 ring-[#e2e8f0] transition group-hover:scale-[1.03]">
                    <Upload className="h-6 w-6 text-[#0f172a]" strokeWidth={1.6} />
                  </span>
                  <p className="mt-4 text-sm font-semibold text-[#0f172a]">
                    {dragOver ? 'Drop to attach' : 'Drag & drop your file'}
                  </p>
                  <p className="mt-1 text-xs text-[#94a3b8]">or click to browse · PDF, DOCX, TXT, CSV · max 50MB</p>
                  <span className="mt-4 inline-flex h-9 items-center rounded-[10px] bg-[#111828] px-3.5 text-xs font-semibold text-white">
                    Choose file
                  </span>
                </>
              )}
            </button>
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setDrawer(false)}
              className="inline-flex h-10 items-center rounded-[10px] border border-[#e2e8f0] px-4 text-sm font-semibold text-[#64748b] hover:bg-[#F8FAFC]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={createMut.isPending || !file}
              className="inline-flex h-10 items-center gap-2 rounded-[10px] bg-[#111828] px-4 text-sm font-semibold text-white disabled:opacity-50"
            >
              {createMut.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              {createMut.isPending ? 'Creating…' : 'Create document'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
