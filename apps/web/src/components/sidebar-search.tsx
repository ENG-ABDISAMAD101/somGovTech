'use client'

import { usePathname, useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import { CornerDownLeft, Search, X, type LucideIcon } from 'lucide-react'

export type SearchItem = { href: string; label: string; section: string; icon: LucideIcon }

/** Other words people type for a page */
const KEYWORDS: Record<string, string> = {
  '/command': 'dashboard home overview',
  '/users': 'accounts officers',
  '/vehicles': 'plate car bajaj truck owner registry',
  '/tax': 'payment due unpaid',
  '/traffic': 'map video road monitoring',
  '/checkpoints': 'post due plates',
  '/cameras': 'cctv',
  '/camera-vision': 'cctv analysis',
  '/violations': 'cases crimes court upload',
  '/live': 'scan plate webcam',
  '/documents': 'files knowledge',
  '/ministries': 'government departments',
  '/whatsapp': 'message chat',
  '/audit': 'logs history',
}

function Highlight({ text, query }: { text: string; query: string }) {
  const at = text.toLowerCase().indexOf(query)
  if (!query || at < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, at)}
      <span className="font-semibold underline decoration-2 underline-offset-4">{text.slice(at, at + query.length)}</span>
      {text.slice(at + query.length)}
    </>
  )
}

/**
 * Page search at the top of the sidebar. While something is typed the results take the
 * place of the normal links. Ctrl/⌘ K focuses it, opening the sidebar if it is a rail.
 */
export function SidebarSearch({
  items,
  collapsed,
  width,
  onExpand,
  onDone,
  children,
}: {
  items: SearchItem[]
  collapsed: boolean
  width: number
  onExpand: () => void
  onDone: () => void
  children: React.ReactNode
}) {
  const router = useRouter()
  const pathname = usePathname()
  const input = useRef<HTMLInputElement>(null)
  const wantsFocus = useRef(false)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [shortcut, setShortcut] = useState('Ctrl K')

  const q = query.trim().toLowerCase()
  const results = q
    ? items.filter((item) => `${item.label} ${item.section} ${KEYWORDS[item.href] ?? ''}`.toLowerCase().includes(q))
    : []

  const open = useCallback(() => {
    if (input.current) return input.current.focus()
    wantsFocus.current = true
    onExpand()
  }, [onExpand])

  // The input only exists once the sidebar has opened
  useEffect(() => {
    if (!collapsed && wantsFocus.current) {
      wantsFocus.current = false
      input.current?.focus()
    }
    if (collapsed) setQuery('')
  }, [collapsed])

  useEffect(() => {
    if (/Mac|iPhone|iPad/.test(navigator.platform)) setShortcut('⌘K')
  }, [])

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!items.length || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return
      // Narrow screens have no sidebar; the header search takes over there
      if (!window.matchMedia('(min-width: 1024px)').matches) return
      event.preventDefault()
      open()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, items.length])

  useEffect(() => setIndex(0), [q])

  function finish() {
    setQuery('')
    input.current?.blur()
    onDone()
  }

  function go(href: string) {
    if (href !== pathname) router.push(href)
    finish()
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === 'Escape') {
      if (query) setQuery('')
      else finish()
      return
    }
    if (!results.length) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setIndex((current) => (current + step + results.length) % results.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      go(results[index]!.href)
    }
  }

  return (
    <>
      {items.length ? (
        <div className={`shrink-0 ${collapsed ? 'flex justify-center px-2 pb-1' : 'px-2.5 pb-2'}`} style={{ minWidth: width }}>
          {collapsed ? (
            <button
              type="button"
              onClick={open}
              className="flex h-10 w-10 items-center justify-center rounded-full text-[#6b7280] transition hover:bg-[#F3F4F6] hover:text-[#111827]"
              aria-label="Search pages"
              title={`Search (${shortcut})`}
            >
              <Search className="h-[18px] w-[18px]" strokeWidth={1.65} />
            </button>
          ) : (
            <div className="group relative">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#9ca3af] transition group-focus-within:text-[#111827]"
                strokeWidth={1.75}
              />
              <input
                ref={input}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={onKeyDown}
                placeholder="Search…"
                aria-label="Search pages"
                autoComplete="off"
                spellCheck={false}
                className="h-10 w-full rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] pl-9 pr-14 text-[13px] text-[#111827] outline-none transition placeholder:text-[#9ca3af] focus:border-[#111827] focus:bg-white"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('')
                    input.current?.focus()
                  }}
                  className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-[#6b7280] hover:bg-[#F3F4F6] hover:text-[#111827]"
                  aria-label="Clear search"
                >
                  <X className="h-3.5 w-3.5" strokeWidth={2} />
                </button>
              ) : (
                <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded-md border border-[#E5E7EB] bg-white px-1.5 py-0.5 font-sans text-[10px] font-medium text-[#9ca3af]">
                  {shortcut}
                </kbd>
              )}
            </div>
          )}
        </div>
      ) : null}

      <nav
        className={`sidebar-scroll flex-1 overflow-y-auto pb-3 pt-1 ${collapsed ? 'px-2' : 'px-2.5'}`}
        style={{ minWidth: width }}
      >
        {!q || collapsed ? (
          children
        ) : results.length ? (
          <>
            <ul className="flex flex-col gap-1">
              {results.map((item, i) => {
                const Icon = item.icon
                const selected = i === index
                return (
                  <li key={item.href}>
                    <button
                      type="button"
                      // Keep focus in the input so the arrow keys carry on working
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setIndex(i)}
                      onClick={() => go(item.href)}
                      ref={selected ? (node) => node?.scrollIntoView({ block: 'nearest' }) : undefined}
                      className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left"
                      style={
                        selected
                          ? { background: 'var(--nav-active)', color: 'var(--nav-active-text)' }
                          : { color: 'var(--nav-inactive)' }
                      }
                    >
                      <Icon className="h-[17px] w-[17px] shrink-0" strokeWidth={1.65} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13.5px]">
                          <Highlight text={item.label} query={q} />
                        </span>
                        <span className="block text-[10px] uppercase tracking-[0.1em] opacity-60">{item.section}</span>
                      </span>
                      {selected ? <CornerDownLeft className="h-3.5 w-3.5 shrink-0 opacity-70" strokeWidth={2} /> : null}
                    </button>
                  </li>
                )
              })}
            </ul>
            <p className="mt-3 px-3 text-[10.5px] text-[#9ca3af]">↑ ↓ move · Enter open · Esc clear</p>
          </>
        ) : (
          <div className="px-3 py-8 text-center">
            <Search className="mx-auto mb-2 h-5 w-5 text-[#9ca3af]" strokeWidth={1.65} />
            <p className="text-[13px] font-medium text-[#111827]">No page found</p>
            <p className="mt-1 break-words text-[11.5px] text-[#9ca3af]">Nothing matches “{query.trim()}”</p>
          </div>
        )}
      </nav>
    </>
  )
}
