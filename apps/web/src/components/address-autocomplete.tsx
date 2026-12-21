'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { Check, Loader2, MapPin, Search } from 'lucide-react'
import { useApi } from '@/lib/auth'
import type { MogadishuPlace } from '@/lib/mogadishu-places'

type Props = {
  value: string
  selectedId?: string | null
  onQueryChange: (query: string) => void
  onSelect: (place: MogadishuPlace) => void
  placeholder?: string
  autoFocus?: boolean
}

export function AddressAutocomplete({
  value,
  selectedId,
  onQueryChange,
  onSelect,
  placeholder = 'Search map',
  autoFocus,
}: Props) {
  const { api } = useApi()
  const listId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [results, setResults] = useState<MogadishuPlace[]>([])
  const [loading, setLoading] = useState(false)
  const [searched, setSearched] = useState(false)

  useEffect(() => {
    function onDoc(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [])

  useEffect(() => {
    const q = value.trim()
    if (q.length < 2) {
      setResults([])
      setLoading(false)
      setSearched(false)
      return
    }

    const controller = new AbortController()
    setLoading(true)
    setSearched(false)
    const timer = window.setTimeout(async () => {
      try {
        const body = await api<{ places: MogadishuPlace[] }>(
          `/geo/search?q=${encodeURIComponent(q)}`,
        )
        if (controller.signal.aborted) return
        setResults(body.places ?? [])
        setActiveIndex(0)
        setOpen(true)
      } catch {
        if (!controller.signal.aborted) setResults([])
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false)
          setSearched(true)
        }
      }
    }, 280)

    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [value, api])

  function pick(place: MogadishuPlace) {
    onSelect(place)
    setOpen(false)
  }

  return (
    <div ref={rootRef} className="relative">
      <div className="relative">
        <Search
          className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#b0b0b0]"
          strokeWidth={1.85}
        />
        <input
          value={value}
          onChange={(event) => {
            onQueryChange(event.target.value)
            setOpen(true)
          }}
          onFocus={() => {
            if (results.length || searched) setOpen(true)
          }}
          onKeyDown={(event) => {
            if (!open && (event.key === 'ArrowDown' || event.key === 'Enter')) {
              setOpen(true)
              return
            }
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              setActiveIndex((i) => Math.min(i + 1, Math.max(results.length - 1, 0)))
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              setActiveIndex((i) => Math.max(i - 1, 0))
            } else if (event.key === 'Enter' && open && results[activeIndex]) {
              event.preventDefault()
              pick(results[activeIndex])
            } else if (event.key === 'Escape') {
              setOpen(false)
            }
          }}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          autoComplete="off"
          autoFocus={autoFocus}
          placeholder={placeholder}
          className="h-12 w-full rounded-[12px] border border-[#E8E8E8] bg-white pl-10 pr-10 text-[15px] text-[#0a0a0a] outline-none transition placeholder:text-[#b0b0b0] focus:border-[#111827]"
        />
        {loading ? (
          <Loader2 className="absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-[#9ca3af]" />
        ) : null}
      </div>

      {open && results.length > 0 ? (
        <ul
          id={listId}
          role="listbox"
          className="absolute z-30 mt-2 max-h-64 w-full overflow-auto rounded-[14px] border border-[#E8E8E8] bg-white py-1.5 shadow-[0_12px_40px_rgba(0,0,0,0.08)]"
        >
          {results.map((place, index) => {
            const active = index === activeIndex
            const selected = place.id === selectedId
            return (
              <li key={place.id} role="option" aria-selected={selected}>
                <button
                  type="button"
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => pick(place)}
                  className={`flex w-full items-start gap-3 px-3.5 py-2.5 text-left transition ${
                    active ? 'bg-[#F4F4F5]' : 'bg-white'
                  }`}
                >
                  <span
                    className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
                      selected ? 'bg-[#111827] text-white' : 'bg-[#F4F4F5] text-[#52525b]'
                    }`}
                  >
                    {selected ? (
                      <Check className="h-3.5 w-3.5" strokeWidth={2.2} />
                    ) : (
                      <MapPin className="h-3.5 w-3.5" strokeWidth={1.85} />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[14px] font-medium text-[#0a0a0a]">{place.label}</span>
                    <span className="mt-0.5 block truncate text-[12px] text-[#9ca3af]">
                      {place.address}
                    </span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      ) : null}

      {open && !loading && searched && value.trim().length >= 2 && results.length === 0 ? (
        <div className="absolute z-30 mt-2 w-full rounded-[14px] border border-[#E8E8E8] bg-white px-3.5 py-3 text-[13px] text-[#9ca3af] shadow-[0_12px_40px_rgba(0,0,0,0.08)]">
          No map match in Mogadishu. Try another spelling or nearby landmark.
        </div>
      ) : null}
    </div>
  )
}
