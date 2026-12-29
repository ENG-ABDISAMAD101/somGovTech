'use client'

import {
  FormEvent,
  KeyboardEvent,
  RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  ArrowUp,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  FileText,
  Layers,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Square,
  ThumbsDown,
  ThumbsUp,
  X,
} from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import { FancySelect } from '@somgov/ui'
import { useApi } from '@/lib/auth'
import { useI18n } from '@/lib/i18n'
import { TableSkeletonRows, type SkeletonColumn } from '@/components/skeletons'

type MinistryRow = {
  id: string
  name: string
  nameSo: string
  status: string
  documentCount: number
  chunkCount: number
  queryCount: number
  satisfaction: number | null
}

type ChatMsg = {
  id: string
  role: 'user' | 'assistant'
  text: string
  citations?: Array<{ documentId: string; documentTitle: string; section: string; page?: number }>
  messageId?: string
  streaming?: boolean
  error?: boolean
}

const SUGGESTIONS = [
  {
    title: 'Required documents',
    prompt: 'Waa maxay dukumentiyada loo baahan yahay?',
  },
  {
    title: 'Fees & payment',
    prompt: 'What are the fees and where do I pay?',
  },
  {
    title: 'Processing time',
    prompt: 'How long does processing take?',
  },
  {
    title: 'Where to apply',
    prompt: 'Where do citizens apply for this service in Mogadishu?',
  },
]

const STATUS_FILTERS = [
  { value: 'all', label: 'All status' },
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Inactive' },
]

function StatCard({
  label,
  value,
  icon: Icon,
  tone,
}: {
  label: string
  value: number | string
  icon: typeof Building2
  tone: 'white' | 'green' | 'amber' | 'blue' | 'rose'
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
        </div>
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/80 text-current">
          <Icon className="h-[18px] w-[18px]" strokeWidth={1.85} />
        </span>
      </div>
    </article>
  )
}

function uid() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
}

function revealText(
  full: string,
  onTick: (partial: string) => void,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve) => {
    let i = 0
    const step = () => {
      if (signal.aborted) {
        onTick(full)
        resolve()
        return
      }
      i = Math.min(full.length, i + Math.max(2, Math.floor(full.length / 80)))
      onTick(full.slice(0, i))
      if (i >= full.length) {
        resolve()
        return
      }
      window.setTimeout(step, 12)
    }
    step()
  })
}

function MinistryChat({
  ministry,
  onClose,
  api,
}: {
  ministry: MinistryRow
  onClose: () => void
  api: <T>(path: string, init?: RequestInit) => Promise<T>
}) {
  const qc = useQueryClient()
  const [conversationId, setConversationId] = useState<string | undefined>()
  const [messages, setMessages] = useState<ChatMsg[]>([])
  const [draft, setDraft] = useState('')
  const [generating, setGenerating] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [historyLoading, setHistoryLoading] = useState(true)
  const scrollRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const empty = !historyLoading && messages.length === 0

  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [])

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      setHistoryLoading(true)
      try {
        const res = await api<{
          conversationId: string | null
          messages: Array<{
            id: string
            role: 'user' | 'assistant'
            text: string
            citations?: ChatMsg['citations']
            messageId?: string
          }>
        }>(`/ai/ministries/${ministry.id}/chat`)
        if (cancelled) return
        if (res.conversationId) setConversationId(res.conversationId)
        setMessages(
          (res.messages || []).map((m) => ({
            id: String(m.id),
            role: m.role,
            text: m.text,
            citations: m.citations,
            messageId: m.messageId ? String(m.messageId) : String(m.id),
          })),
        )
      } catch {
        if (!cancelled) toast.error('Could not load chat history')
      } finally {
        if (!cancelled) {
          setHistoryLoading(false)
          requestAnimationFrame(() => textareaRef.current?.focus())
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [api, ministry.id])

  useEffect(() => {
    if (historyLoading) return
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages, generating, historyLoading])

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`
  }, [draft])

  function stopGenerating() {
    abortRef.current?.abort()
    abortRef.current = null
    setGenerating(false)
    setMessages((prev) =>
      prev.map((m) => (m.streaming ? { ...m, streaming: false } : m)),
    )
  }

  async function sendMessage(text: string, opts?: { regenerate?: boolean }) {
    const trimmed = text.trim()
    if (!trimmed || generating) return

    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setGenerating(true)
    setDraft('')

    if (opts?.regenerate) {
      setMessages((prev) => {
        const next = [...prev]
        while (next.length && next[next.length - 1]?.role === 'assistant') next.pop()
        if (next.length && next[next.length - 1]?.role === 'user') next.pop()
        return next
      })
    }

    const userId = uid()
    const asstLocalId = uid()
    setMessages((prev) => [
      ...prev,
      { id: userId, role: 'user', text: trimmed },
      { id: asstLocalId, role: 'assistant', text: '', streaming: true },
    ])

    try {
      const res = await api<{
        text: string
        citations?: ChatMsg['citations']
        conversationId: string
        messageId: string
      }>(`/ai/ministries/${ministry.id}/chat`, {
        method: 'POST',
        body: JSON.stringify({
          message: trimmed,
          ministryId: ministry.id,
          conversationId,
        }),
        signal: controller.signal,
      })

      if (controller.signal.aborted) return

      setConversationId(res.conversationId)
      await revealText(
        res.text,
        (partial) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === asstLocalId
                ? {
                    ...m,
                    text: partial,
                    citations: res.citations,
                    messageId: res.messageId,
                    streaming: true,
                  }
                : m,
            ),
          )
        },
        controller.signal,
      )

      setMessages((prev) =>
        prev.map((m) =>
          m.id === asstLocalId
            ? {
                ...m,
                text: res.text,
                citations: res.citations,
                messageId: res.messageId,
                streaming: false,
              }
            : m,
        ),
      )
      void qc.invalidateQueries({ queryKey: ['ai-ministries'] })
      void qc.invalidateQueries({ queryKey: ['ministry-stats'] })
    } catch (err) {
      if (controller.signal.aborted) return
      const message = err instanceof Error ? err.message : 'Chat failed'
      setMessages((prev) =>
        prev.map((m) =>
          m.id === asstLocalId
            ? {
                ...m,
                text: `Something went wrong. ${message}`,
                streaming: false,
                error: true,
              }
            : m,
        ),
      )
      toast.error(message)
    } finally {
      if (abortRef.current === controller) abortRef.current = null
      setGenerating(false)
      requestAnimationFrame(() => textareaRef.current?.focus())
    }
  }

  async function rate(messageId: string | undefined, rating: 'up' | 'down') {
    if (!messageId || !conversationId) return
    await api('/ai/feedback', {
      method: 'POST',
      body: JSON.stringify({ messageId, conversationId, rating }),
    })
    toast.success(rating === 'up' ? 'Marked helpful' : 'Marked not helpful')
  }

  function onComposerKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void sendMessage(draft)
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    void sendMessage(draft)
  }

  const lastUser = useMemo(
    () => [...messages].reverse().find((m) => m.role === 'user'),
    [messages],
  )

  const [mounted, setMounted] = useState(false)
  useEffect(() => {
    setMounted(true)
  }, [])

  const ui = (
    <div className="fixed inset-0 z-[100] flex flex-col bg-white text-[#0f172a]">
      <header className="relative z-10 flex h-14 shrink-0 items-center justify-between px-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-10 w-10 items-center justify-center rounded-full text-[#5d5d5d] transition hover:bg-[#f4f4f4]"
            aria-label="Close chat"
          >
            <X className="h-5 w-5" strokeWidth={1.75} />
          </button>
          <div className="min-w-0 sm:hidden">
            <p className="truncate text-sm font-semibold">{ministry.name}</p>
          </div>
        </div>

        <div className="pointer-events-none absolute inset-x-0 hidden items-center justify-center sm:flex">
          <div className="pointer-events-auto inline-flex max-w-[min(520px,70vw)] items-center gap-2 rounded-full border border-[#e5e5e5] bg-white px-3 py-1.5 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#111828] text-white">
              <Building2 className="h-3.5 w-3.5" strokeWidth={2} />
            </span>
            <span className="truncate text-sm font-medium">{ministry.name}</span>
            <span className="hidden text-xs text-[#8e8e8e] md:inline">· grounded KB</span>
          </div>
        </div>

        <div className="w-10" aria-hidden />
      </header>

      <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto">
        {historyLoading ? (
          // Question on the right, answer on the left, like the conversation itself
          <div className="mx-auto w-full max-w-3xl space-y-8 px-4 py-10" aria-busy="true" aria-label="Loading conversation">
            {[0, 1].map((i) => (
              <div key={i} className="space-y-5">
                <div className="skeleton ml-auto h-11 w-1/2 !rounded-3xl" />
                <div className="space-y-2.5">
                  <div className="skeleton h-3.5 w-11/12" />
                  <div className="skeleton h-3.5 w-4/5" />
                  <div className="skeleton h-3.5 w-2/3" />
                </div>
              </div>
            ))}
          </div>
        ) : empty ? (
          <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col items-center justify-center px-4 py-10">
            <h1 className="text-center text-[32px] font-semibold tracking-tight text-[#0d0d0d] sm:text-[36px]">
              How can I help?
            </h1>
            <p className="mt-3 max-w-md text-center text-[15px] leading-relaxed text-[#8e8e8e]">
              Ask anything about {ministry.name}. Answers stay grounded in this ministry&apos;s
              uploaded documents.
            </p>

            <form onSubmit={onSubmit} className="mt-8 w-full">
              <Composer
                draft={draft}
                setDraft={setDraft}
                generating={generating}
                ministryName={ministry.name}
                textareaRef={textareaRef}
                onKeyDown={onComposerKeyDown}
                onStop={stopGenerating}
              />
              <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s.title}
                    type="button"
                    onClick={() => void sendMessage(s.prompt)}
                    className="rounded-full border border-[#e5e5e5] bg-white px-3.5 py-2 text-[13px] font-medium text-[#0d0d0d] transition hover:bg-[#f9f9f9]"
                  >
                    {s.title}
                  </button>
                ))}
              </div>
              <p className="mt-4 text-center text-[11px] text-[#8e8e8e]">
                SOMGOV AI can make mistakes. Verify fees and requirements in official documents.
              </p>
            </form>
          </div>
        ) : (
          <div className="mx-auto w-full max-w-3xl px-4 pb-40 pt-4">
            <div className="space-y-6">
              {messages.map((m) => (
                <div key={m.id} className="group/msg">
                  {m.role === 'user' ? (
                    <div className="flex justify-end">
                      <div className="max-w-[85%] rounded-[22px] bg-[#f4f4f4] px-4 py-2.5 text-[15px] leading-relaxed text-[#0d0d0d] whitespace-pre-wrap">
                        {m.text}
                      </div>
                    </div>
                  ) : (
                    <div className="flex gap-3">
                      <span className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#111828] text-white">
                        <MessageSquare className="h-3.5 w-3.5" strokeWidth={2} />
                      </span>
                      <div className="min-w-0 flex-1 pt-0.5">
                        <p className="mb-1 text-xs font-medium text-[#8e8e8e]">SOMGOV AI</p>
                        {m.text ? (
                          <div
                            className={`prose prose-neutral max-w-none text-[15px] leading-7 prose-p:my-2.5 prose-ul:my-2 prose-li:my-0.5 ${
                              m.error ? 'text-[#b91c1c]' : 'text-[#0d0d0d]'
                            }`}
                          >
                            <ReactMarkdown>{m.text}</ReactMarkdown>
                            {m.streaming ? (
                              <span className="ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 animate-pulse rounded-sm bg-[#0d0d0d]" />
                            ) : null}
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5 py-2 text-[#8e8e8e]">
                            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#8e8e8e]" />
                            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#8e8e8e] [animation-delay:120ms]" />
                            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#8e8e8e] [animation-delay:240ms]" />
                          </div>
                        )}

                        {m.citations?.length && !m.streaming ? (
                          <div className="mt-3 flex flex-wrap gap-1.5">
                            {m.citations.map((c) => (
                              <span
                                key={`${c.documentId}-${c.section}`}
                                className="inline-flex items-center gap-1 rounded-full border border-[#e5e5e5] bg-white px-2.5 py-1 text-[11px] font-medium text-[#5d5d5d]"
                              >
                                <Layers className="h-3 w-3" />
                                {c.documentTitle} · {c.section}
                                {c.page ? ` · p.${c.page}` : ''}
                              </span>
                            ))}
                          </div>
                        ) : null}

                        {!m.streaming && m.text ? (
                          <div className="mt-2 flex items-center gap-0.5 opacity-100 transition sm:opacity-0 sm:group-hover/msg:opacity-100">
                            <button
                              type="button"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#8e8e8e] hover:bg-[#f4f4f4] hover:text-[#0d0d0d]"
                              title="Copy"
                              onClick={async () => {
                                await navigator.clipboard.writeText(m.text)
                                setCopiedId(m.id)
                                window.setTimeout(() => setCopiedId(null), 1500)
                              }}
                            >
                              {copiedId === m.id ? (
                                <Check className="h-3.5 w-3.5 text-[#15803d]" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#8e8e8e] hover:bg-[#f4f4f4] hover:text-[#0d0d0d]"
                              title="Helpful"
                              onClick={() => rate(m.messageId, 'up')}
                            >
                              <ThumbsUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#8e8e8e] hover:bg-[#f4f4f4] hover:text-[#0d0d0d]"
                              title="Not helpful"
                              onClick={() => rate(m.messageId, 'down')}
                            >
                              <ThumbsDown className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#8e8e8e] hover:bg-[#f4f4f4] hover:text-[#0d0d0d]"
                              title="Regenerate"
                              disabled={!lastUser || generating}
                              onClick={() => {
                                if (lastUser) void sendMessage(lastUser.text, { regenerate: true })
                              }}
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {!empty ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-white via-white to-transparent pb-3 pt-10">
          <form onSubmit={onSubmit} className="pointer-events-auto mx-auto w-full max-w-3xl px-4">
            <Composer
              draft={draft}
              setDraft={setDraft}
              generating={generating}
              ministryName={ministry.name}
              textareaRef={textareaRef}
              onKeyDown={onComposerKeyDown}
              onStop={stopGenerating}
            />
            <p className="mt-2 text-center text-[11px] text-[#8e8e8e]">
              SOMGOV AI can make mistakes. Verify fees, deadlines, and requirements in official
              documents. Esc to close.
            </p>
          </form>
        </div>
      ) : null}
    </div>
  )

  if (!mounted) return null
  return createPortal(ui, document.body)
}

function Composer({
  draft,
  setDraft,
  generating,
  ministryName,
  textareaRef,
  onKeyDown,
  onStop,
}: {
  draft: string
  setDraft: (v: string) => void
  generating: boolean
  ministryName: string
  textareaRef: RefObject<HTMLTextAreaElement | null>
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void
  onStop: () => void
}) {
  return (
    <div className="rounded-[28px] border border-[#e5e5e5] bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.02),0_8px_24px_rgba(0,0,0,0.06)]">
      <div className="flex items-end gap-2 px-3 py-2.5">
        <button
          type="button"
          className="mb-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[#5d5d5d] transition hover:bg-[#f4f4f4]"
          title="Knowledge base only"
          onClick={() =>
            toast.message('Grounded mode', {
              description: 'This chat only answers from this ministry documents.',
            })
          }
        >
          <Plus className="h-5 w-5" strokeWidth={1.75} />
        </button>

        <textarea
          ref={textareaRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          rows={1}
          placeholder={`Message ${ministryName}…`}
          className="max-h-[200px] min-h-[40px] flex-1 resize-none bg-transparent py-2 text-[15px] leading-6 text-[#0d0d0d] outline-none placeholder:text-[#8e8e8e]"
        />

        {generating ? (
          <button
            type="button"
            onClick={onStop}
            className="mb-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#0d0d0d] text-white transition hover:bg-[#2a2a2a]"
            title="Stop generating"
            aria-label="Stop generating"
          >
            <Square className="h-3.5 w-3.5 fill-current" />
          </button>
        ) : (
          <button
            type="submit"
            disabled={!draft.trim()}
            className="mb-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#0d83dd] text-white transition enabled:hover:bg-[#0672c4] disabled:bg-[#e5e5e5] disabled:text-[#b4b4b4]"
            title="Send message"
            aria-label="Send message"
          >
            <ArrowUp className="h-5 w-5" strokeWidth={2.25} />
          </button>
        )}
      </div>
    </div>
  )
}

const SKELETON_COLUMNS: SkeletonColumn[] = [
  { label: 'Ministry', kind: 'media' },
  { label: 'Documents', kind: 'text' },
  { label: 'Chunks', kind: 'text' },
  { label: 'Queries', kind: 'text' },
  { label: 'Satisfaction', kind: 'text' },
  { label: 'Status', kind: 'status' },
  { label: 'Actions', kind: 'actions', actions: 2 },
]

export default function MinistriesPage() {
  const { api } = useApi()
  const { t } = useI18n()
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('all')
  const [openId, setOpenId] = useState<string | null>(null)

  const stats = useQuery({
    queryKey: ['ministry-stats'],
    queryFn: () => api<any>('/ai/ministries/stats'),
  })

  const list = useQuery({
    queryKey: ['ai-ministries', q, status],
    queryFn: () => {
      const params = new URLSearchParams()
      if (q) params.set('q', q)
      if (status !== 'all') params.set('status', status)
      return api<{ ministries: MinistryRow[] }>(`/ai/ministries?${params}`)
    },
  })

  const openMinistry = useMemo(
    () => list.data?.ministries.find((m) => m.id === openId) || null,
    [list.data, openId],
  )

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-serif text-[40px] font-semibold leading-none tracking-tight text-[#0f172a]">
          {t('nav.ministries')}
        </h1>
        <p className="mt-3 max-w-xl text-[15px] text-[#64748b]">
          Test SOMGOV AI against each ministry knowledge base before citizens see answers on WhatsApp.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <StatCard label="Total ministries" value={stats.data?.total ?? 0} icon={Building2} tone="white" />
        <StatCard label="Active" value={stats.data?.active ?? 0} icon={CheckCircle2} tone="green" />
        <StatCard label="Documents" value={stats.data?.documents ?? 0} icon={FileText} tone="blue" />
        <StatCard label="Chats" value={stats.data?.chats ?? 0} icon={MessageSquare} tone="amber" />
        <StatCard
          label="Satisfaction"
          value={stats.data?.satisfaction == null ? '—' : `${stats.data.satisfaction}%`}
          icon={ThumbsUp}
          tone="white"
        />
      </div>

      <div className="rounded-2xl border border-[#e2e8f0] bg-white p-3 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94a3b8]" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search ministries…"
              className="h-10 w-full rounded-xl border border-[#e2e8f0] bg-[#F8FAFC] pl-9 pr-3 text-sm text-[#0f172a] outline-none transition placeholder:text-[#94a3b8] focus:border-[#cbd5e1] focus:bg-white"
            />
          </div>
          <FancySelect value={status} onValueChange={setStatus} options={STATUS_FILTERS} className="w-[150px]" />
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-[#e2e8f0] bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-left text-sm">
            <thead className="border-b border-[#e2e8f0] bg-[#F8FAFC] text-[12px] font-semibold uppercase tracking-[0.06em] text-[#64748b]">
              <tr>
                <th className="px-4 py-3">Ministry</th>
                <th className="px-4 py-3">Documents</th>
                <th className="px-4 py-3">Chunks</th>
                <th className="px-4 py-3">Queries</th>
                <th className="px-4 py-3">Satisfaction</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {(list.data?.ministries || []).map((m) => (
                <tr key={m.id} className="border-b border-[#f1f5f9] last:border-0 hover:bg-[#F8FAFC]/70">
                  <td className="px-4 py-3.5">
                    <div className="flex items-center gap-3">
                      <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#F1F5F9] text-[#64748b]">
                        <Building2 className="h-4 w-4" strokeWidth={1.75} />
                      </span>
                      <div className="min-w-0">
                        <div className="font-semibold text-[#0f172a]">{m.name}</div>
                        <div className="text-xs text-[#64748b]">{m.nameSo}</div>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3.5 font-medium text-[#0f172a]">{m.documentCount}</td>
                  <td className="px-4 py-3.5 text-[#64748b]">{m.chunkCount}</td>
                  <td className="px-4 py-3.5 text-[#64748b]">{m.queryCount}</td>
                  <td className="px-4 py-3.5 text-[#64748b]">
                    {m.satisfaction == null ? '—' : `${m.satisfaction}%`}
                  </td>
                  <td className="px-4 py-3.5">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#15803d]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#22c55e]" />
                      {m.status || 'active'}
                    </span>
                  </td>
                  <td className="px-4 py-3.5 text-right">
                    <button
                      type="button"
                      onClick={() => setOpenId(m.id)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-[10px] bg-[#111828] px-3 text-xs font-semibold text-white transition hover:bg-[#1a2233]"
                    >
                      <MessageSquare className="h-3.5 w-3.5" />
                      Open chat
                    </button>
                  </td>
                </tr>
              ))}
              {list.isLoading ? (
                <TableSkeletonRows columns={SKELETON_COLUMNS} />
              ) : !list.data?.ministries?.length ? (
                <tr>
                  <td colSpan={7} className="px-4 py-12 text-center text-[#94a3b8]">
                    No ministries match these filters.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>

      {openMinistry ? (
        <MinistryChat
          key={openMinistry.id}
          ministry={openMinistry}
          onClose={() => setOpenId(null)}
          api={api}
        />
      ) : null}
    </div>
  )
}
