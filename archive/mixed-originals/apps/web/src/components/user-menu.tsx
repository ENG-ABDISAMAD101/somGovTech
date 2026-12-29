'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { LayoutDashboard, LogOut, MessageCircle } from 'lucide-react'
import { hasPermission, type AuthUser } from '@somgov/shared'

function initialsOf(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? '')
      .join('') || 'U'
  )
}

/** Avatar button in the header: who is signed in, and the places they can go from anywhere. */
export function UserMenu({ user, onlyPage, onLogout }: { user: AuthUser; onlyPage?: string; onLogout: () => void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const pathname = usePathname()

  useEffect(() => setOpen(false), [pathname])

  useEffect(() => {
    if (!open) return
    box.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
    const outside = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false)
    }
    const keys = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        button.current?.focus()
        return
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      event.preventDefault()
      const items = [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
      const at = items.indexOf(document.activeElement as HTMLElement)
      items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus()
    }
    window.addEventListener('pointerdown', outside)
    window.addEventListener('keydown', keys)
    return () => {
      window.removeEventListener('pointerdown', outside)
      window.removeEventListener('keydown', keys)
    }
  }, [open])

  // A one-page officer's dashboard is their page, and they have nowhere else to go
  const links = [
    { href: onlyPage ?? '/command', label: 'Dashboard', icon: LayoutDashboard, show: Boolean(onlyPage) || hasPermission(user.role, 'report:read') },
    { href: '/whatsapp', label: 'WhatsApp', icon: MessageCircle, show: !onlyPage && hasPermission(user.role, 'assistant:use') },
  ].filter((link) => link.show)

  const item = 'flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-[13.5px] font-medium outline-none transition'

  return (
    <div ref={box} className="relative">
      <button
        ref={button}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Account menu for ${user.name}`}
        className="flex rounded-full p-0.5 transition hover:opacity-80"
      >
        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#111827] text-[12px] font-semibold text-white">
          {initialsOf(user.name)}
        </span>
      </button>

      {open ? (
        <div
          role="menu"
          className="menu-pop absolute right-0 top-[calc(100%+8px)] z-40 w-72 overflow-hidden rounded-2xl border border-[#E5E7EB] bg-white shadow-[0_24px_60px_-20px_rgba(15,23,42,0.35)]"
        >
          <div className="flex items-center gap-3 border-b border-[#E5E7EB] px-4 py-4">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#111827] text-[13px] font-semibold text-white">
              {initialsOf(user.name)}
            </span>
            <div className="min-w-0">
              <p className="truncate text-[14px] font-semibold text-[#111827]">{user.name}</p>
              <p className="truncate text-[12px] text-[#6b7280]" title={user.email}>
                {user.email}
              </p>
              <span className="mt-1 inline-block rounded-full bg-[#F3F4F6] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-[#111827]">
                {user.role.replaceAll('_', ' ')}
              </span>
            </div>
          </div>
          <div className="p-1.5">
            {links.map(({ href, label, icon: Icon }) => (
              <Link key={href} href={href} role="menuitem" onClick={() => setOpen(false)} className={`${item} text-[#111827] hover:bg-[#F3F4F6] focus-visible:bg-[#F3F4F6]`}>
                <Icon className="h-4 w-4 text-[#6b7280]" strokeWidth={1.75} />
                {label}
              </Link>
            ))}
            <div className="my-1.5 h-px bg-[#E5E7EB]" />
            <button type="button" role="menuitem" onClick={onLogout} className={`${item} text-[#e11d48] hover:bg-[#fff1f2] focus-visible:bg-[#fff1f2]`}>
              <LogOut className="h-4 w-4" strokeWidth={1.75} />
              Log out
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
