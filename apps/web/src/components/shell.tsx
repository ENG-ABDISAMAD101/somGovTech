'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useMemo, useState } from 'react'
import {
  Car,
  Cctv,
  Eye,
  LayoutDashboard,
  LogOut,
  Menu,
  Map,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  ScanLine,
  ScrollText,
  Search,
  Shield,
  Sun,
  Users,
  X,
} from 'lucide-react'
import { hasPermission, type Permission, type Role } from '@somgov/shared'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n'
import { useTheme } from '@/lib/theme'
import { UserMenu } from '@/components/user-menu'
import { SidebarSearch } from '@/components/sidebar-search'
import { FictionalRegistryNotice } from '@/components/anpr-ui'

/** Light mode only for the demo. The dark-mode code is kept; set this and DARK_MODE_ENABLED (lib/theme-script.ts) to true to bring it back. */
const SHOW_THEME_TOGGLE = false

const ACTIVE = 'var(--nav-active)'
const ACTIVE_TEXT = 'var(--nav-active-text)'
const INACTIVE = 'var(--nav-inactive)'
const SECTION = 'var(--nav-section)'
const MAIN_BG = 'var(--main-bg)'
const SIDE_W = 248
const RAIL_W = 72

type NavItem = { href: string; key: string; permission: Permission; icon: typeof Car; hidden?: boolean }

const overview: NavItem[] = [{ href: '/command', key: 'nav.command', permission: 'report:read', icon: LayoutDashboard }]

const management: NavItem[] = [
  { href: '/vehicles', key: 'nav.vehicles', permission: 'vehicle:read', icon: Car },
  { href: '/tax', key: 'nav.tax', permission: 'tax:read', icon: ScrollText },
]

// Traffic, Camera Vision and the full-screen live view keep their routes but are hidden from the demo sidebar.
const operations: NavItem[] = [
  { href: '/anpr', key: 'nav.anpr', permission: 'camera:view', icon: ScanLine },
  { href: '/checkpoints', key: 'nav.checkpoints', permission: 'checkpoint:read', icon: Shield },
  { href: '/cameras', key: 'nav.cameras', permission: 'camera:view', icon: Cctv },
  { href: '/traffic', key: 'nav.traffic', permission: 'traffic:read', icon: Map, hidden: true },
  { href: '/camera-vision', key: 'nav.cameraVision', permission: 'camera:view', icon: Eye, hidden: true },
  { href: '/live', key: 'nav.live', permission: 'camera:view', icon: ScanLine, hidden: true },
]

const government: NavItem[] = [
  { href: '/users', key: 'nav.users', permission: 'user:manage', icon: Users },
  { href: '/audit', key: 'nav.audit', permission: 'audit:read', icon: ScrollText },
]

/** Officers whose job is one screen: they see that page and nothing else. */
const ONLY_PAGE: Partial<Record<Role, string>> = {
  TRAFFIC_USER: '/traffic',
  CHECKPOINT_USER: '/checkpoints',
}

function filterLinks(items: NavItem[], role: Role) {
  const only = ONLY_PAGE[role]
  return items.filter((link) => (only ? link.href === only : !link.hidden && hasPermission(role, link.permission)))
}

function NavGroup({
  label,
  items,
  pathname,
  t,
  collapsed,
}: {
  label: string
  items: NavItem[]
  pathname: string
  t: (key: string) => string
  collapsed: boolean
}) {
  if (!items.length) return null
  return (
    <div className={collapsed ? 'mb-3' : 'mb-5'}>
      {!collapsed ? (
        <p
          className="mb-1.5 px-3 text-[10px] font-semibold uppercase tracking-[0.12em]"
          style={{ color: SECTION }}
        >
          {label}
        </p>
      ) : (
        <div className="mx-auto mb-2 h-px w-6 bg-[#E5E7EB]" />
      )}
      <div className={`flex flex-col ${collapsed ? 'items-center gap-1' : 'gap-0.5'}`}>
        {items.map((link) => {
          const Icon = link.icon
          const active = pathname === link.href || pathname.startsWith(`${link.href}/`)
          const labelText = t(link.key)

          if (collapsed) {
            return (
              <Link
                key={link.href}
                href={link.href}
                title={labelText}
                className="flex h-10 w-10 items-center justify-center rounded-full transition"
                style={
                  active
                    ? { background: ACTIVE, color: ACTIVE_TEXT }
                    : { background: 'transparent', color: INACTIVE }
                }
                onMouseEnter={(event) => {
                  if (!active) event.currentTarget.style.background = 'var(--nav-hover)'
                }}
                onMouseLeave={(event) => {
                  if (!active) event.currentTarget.style.background = 'transparent'
                }}
              >
                <Icon className="h-[18px] w-[18px]" strokeWidth={1.65} />
              </Link>
            )
          }

          return (
            <Link
              key={link.href}
              href={link.href}
              className="flex items-center gap-2.5 rounded-full px-3 py-[8px] text-[13.5px] transition"
              style={
                active
                  ? { background: ACTIVE, color: ACTIVE_TEXT, fontWeight: 500 }
                  : { background: 'transparent', color: INACTIVE, fontWeight: 400 }
              }
              onMouseEnter={(event) => {
                if (!active) {
                  event.currentTarget.style.background = 'var(--nav-hover)'
                  event.currentTarget.style.color = 'var(--nav-hover-text)'
                }
              }}
              onMouseLeave={(event) => {
                if (!active) {
                  event.currentTarget.style.background = 'transparent'
                  event.currentTarget.style.color = INACTIVE
                }
              }}
            >
              <Icon
                className="h-[17px] w-[17px] shrink-0"
                strokeWidth={1.65}
                style={{ color: active ? ACTIVE_TEXT : INACTIVE }}
              />
              <span className="truncate">{labelText}</span>
            </Link>
          )
        })}
      </div>
    </div>
  )
}

export function Shell({ children }: { children: React.ReactNode }) {
  const { user, ready, logout } = useAuth()
  const { t } = useI18n()
  const pathname = usePathname()
  const router = useRouter()
  // Icons only unless this person has chosen to show the labels.
  const [collapsed, setCollapsedState] = useState(true)
  const setCollapsed = (next: boolean) => {
    setCollapsedState(next)
    localStorage.setItem('somgov-sidebar', next ? 'icons' : 'labels')
  }
  useEffect(() => {
    if (localStorage.getItem('somgov-sidebar') === 'labels') setCollapsedState(false)
  }, [])
  const only = user ? ONLY_PAGE[user.role] : undefined
  // A one-page officer who types another address is taken back to their page.
  const offLimits = Boolean(only && pathname !== only && !pathname.startsWith(`${only}/`))
  useEffect(() => {
    if (offLimits && only) router.replace(only)
  }, [offLimits, only, router])
  const [query, setQuery] = useState('')
  // Below lg the sidebar is hidden, so the same links open in a drawer
  const [menuOpen, setMenuOpen] = useState(false)
  useEffect(() => setMenuOpen(false), [pathname])
  const { dark, toggle: toggleTheme } = useTheme()
  // Dark colours apply to the signed-in console, not to the public pages
  useEffect(() => {
    document.documentElement.classList.add('console')
    return () => document.documentElement.classList.remove('console')
  }, [])
  const immersiveLive = pathname === '/live'

  useEffect(() => {
    if (!ready) return
    if (!user) router.replace('/login')
    if (user?.role === 'PUBLIC') router.replace('/')
  }, [ready, user, router])

  // Live camera needs max viewport — collapse the rail while on /live
  useEffect(() => {
    if (immersiveLive) setCollapsedState(true)
  }, [immersiveLive])

  const groups = useMemo(() => {
    if (!user) return { overview: [], management: [], operations: [], government: [] }
    return {
      overview: filterLinks(overview, user.role),
      management: filterLinks(management, user.role),
      operations: filterLinks(operations, user.role),
      government: filterLinks(government, user.role),
    }
  }, [user])

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        document.getElementById('shell-search')?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const pageTitle = useMemo(() => {
    const all = [...overview, ...management, ...operations, ...government]
    const hit = all.find((l) => pathname === l.href || pathname.startsWith(`${l.href}/`))
    return hit ? t(hit.key) : 'Dashboard'
  }, [pathname, t])

  const searchItems = [
    ...groups.overview.map((link) => ({ ...link, section: 'Overview' })),
    ...groups.management.map((link) => ({ ...link, section: 'Management' })),
    ...groups.operations.map((link) => ({ ...link, section: 'AI Operations' })),
    ...groups.government.map((link) => ({ ...link, section: 'Administration' })),
  ].map((link) => ({ href: link.href, icon: link.icon, section: link.section, label: t(link.key) }))

  if (!user || user.role === 'PUBLIC' || offLimits) {
    return <div className="min-h-screen" style={{ background: MAIN_BG }} />
  }

  const initials = user.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')

  const sideWidth = collapsed ? RAIL_W : SIDE_W

  function onSearch(event: React.FormEvent) {
    event.preventDefault()
    const q = query.trim().toLowerCase()
    if (!q) return
    if (q.includes('vehicle') || q.includes('plate')) router.push('/vehicles')
    else if (q.includes('tax')) router.push('/tax')
    else if (q.includes('traffic') || q.includes('map')) router.push('/traffic')
    else     if (q.includes('live') || q.includes('scan')) router.push('/live')
    else if (q.includes('camera') || q.includes('cctv')) router.push('/cameras')
    else if (q.includes('user')) router.push('/users')
    else router.push('/command')
  }

  return (
    <div className="min-h-screen text-[#111827]" style={{ background: MAIN_BG }}>
      <aside
        className="sg-sidebar fixed inset-y-0 left-0 z-30 hidden overflow-hidden border-r border-[#E5E7EB] bg-white lg:flex lg:flex-col"
        style={{ width: sideWidth, transition: 'width 180ms ease' }}
      >
        {/* Brand + collapse inside sidebar (hides labels → icon rail) */}
        <div
          className={`flex h-14 shrink-0 items-center ${collapsed ? 'justify-center px-2' : 'gap-2 px-3'}`}
          style={{ minWidth: sideWidth }}
        >
          <span
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[12px] font-bold"
            style={{ background: ACTIVE, color: ACTIVE_TEXT }}
          >
            SG
          </span>
          {!collapsed ? (
            <>
              <div className="min-w-0 flex-1 leading-[1.15]">
                <div className="truncate text-[13.5px] font-semibold text-[#111827]">SOMGOV</div>
                <div className="truncate text-[11px]" style={{ color: SECTION }}>
                  {t('app.city')}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCollapsed(true)}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[#6b7280] transition hover:bg-[#F3F4F6] hover:text-[#111827]"
                aria-label="Collapse sidebar"
                title="Hide labels"
              >
                <PanelLeftClose className="h-4 w-4" strokeWidth={1.65} />
              </button>
            </>
          ) : null}
        </div>

        <SidebarSearch
          items={only ? [] : searchItems}
          collapsed={collapsed}
          width={sideWidth}
          // Opening for a search is temporary: the saved icons/labels choice is untouched
          onExpand={() => setCollapsedState(false)}
          onDone={() => {
            if (immersiveLive || localStorage.getItem('somgov-sidebar') !== 'labels') setCollapsedState(true)
          }}
        >
          {collapsed ? (
            <div className="mb-3 flex justify-center">
              <button
                type="button"
                onClick={() => setCollapsed(false)}
                className="flex h-10 w-10 items-center justify-center rounded-full text-[#6b7280] transition hover:bg-[#F3F4F6] hover:text-[#111827]"
                aria-label="Expand sidebar"
                title="Show labels"
              >
                <PanelLeftOpen className="h-[18px] w-[18px]" strokeWidth={1.65} />
              </button>
            </div>
          ) : null}
          <NavGroup label="Overview" items={groups.overview} pathname={pathname} t={t} collapsed={collapsed} />
          <NavGroup label="Management" items={groups.management} pathname={pathname} t={t} collapsed={collapsed} />
          <NavGroup label="AI Operations" items={groups.operations} pathname={pathname} t={t} collapsed={collapsed} />
          <NavGroup label="Administration" items={groups.government} pathname={pathname} t={t} collapsed={collapsed} />
        </SidebarSearch>

        <div
          className={`mt-auto shrink-0 border-t border-[#E5E7EB] py-3 ${collapsed ? 'px-2' : 'px-3'}`}
          style={{ minWidth: sideWidth }}
        >
          {collapsed ? (
            <div className="flex flex-col items-center gap-2">
              <span
                className="flex h-9 w-9 items-center justify-center rounded-full bg-[#F3F4F6] text-[11px] font-semibold text-[#111827]"
                title={user.name}
              >
                {initials || 'U'}
              </span>
              <button
                type="button"
                onClick={logout}
                className="flex h-9 w-9 items-center justify-center rounded-full text-[#84888F] transition hover:bg-[#F3F4F6]"
                aria-label={t('action.logout')}
                title={t('action.logout')}
              >
                <LogOut className="h-4 w-4" strokeWidth={1.65} />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#F3F4F6] text-[11px] font-semibold text-[#111827]">
                {initials || 'U'}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium text-[#111827]">{user.name}</div>
                <div className="truncate text-[11px]" style={{ color: SECTION }}>
                  {user.role.replaceAll('_', ' ')}
                </div>
              </div>
              <button
                type="button"
                onClick={logout}
                className="rounded-md p-1.5 transition hover:bg-[#F3F4F6]"
                style={{ color: INACTIVE }}
                aria-label={t('action.logout')}
                title={t('action.logout')}
              >
                <LogOut className="h-4 w-4" strokeWidth={1.65} />
              </button>
            </div>
          )}
        </div>
      </aside>

      {immersiveLive ? (
        <button
          type="button"
          onClick={() => setMenuOpen(true)}
          className="fixed left-3 top-12 z-30 flex h-10 w-10 items-center justify-center rounded-full bg-black/70 text-white lg:hidden"
          aria-label="Open menu"
        >
          <Menu className="h-5 w-5" strokeWidth={1.75} />
        </button>
      ) : null}

      {menuOpen ? (
        <div className="fixed inset-0 z-40 lg:hidden" onKeyDown={(event) => event.key === 'Escape' && setMenuOpen(false)}>
          <button type="button" className="absolute inset-0 bg-black/50" onClick={() => setMenuOpen(false)} aria-label="Close menu" />
          <aside className="sg-sidebar absolute inset-y-0 left-0 flex w-[260px] max-w-[85vw] flex-col border-r border-[#E5E7EB] bg-white">
            <div className="flex h-14 shrink-0 items-center justify-between px-3">
              <span className="text-[13.5px] font-semibold text-[#111827]">SOMGOV</span>
              <button type="button" autoFocus onClick={() => setMenuOpen(false)} className="flex h-9 w-9 items-center justify-center rounded-full text-[#6b7280] hover:bg-[#F3F4F6]" aria-label="Close menu">
                <X className="h-4 w-4" />
              </button>
            </div>
            <nav className="min-h-0 flex-1 overflow-y-auto px-3 pb-4" onClick={() => setMenuOpen(false)}>
              <NavGroup label="Overview" items={groups.overview} pathname={pathname} t={t} collapsed={false} />
              <NavGroup label="Management" items={groups.management} pathname={pathname} t={t} collapsed={false} />
              <NavGroup label="AI Operations" items={groups.operations} pathname={pathname} t={t} collapsed={false} />
              <NavGroup label="Administration" items={groups.government} pathname={pathname} t={t} collapsed={false} />
            </nav>
          </aside>
        </div>
      ) : null}

      <div
        className={`transition-[padding] duration-200 ${
          immersiveLive ? 'h-[100dvh] overflow-hidden' : 'min-h-screen'
        } ${collapsed ? 'lg:pl-[72px]' : 'lg:pl-[248px]'}`}
      >
          {/* Header — hidden on immersive live camera */}
          {!immersiveLive ? (
            <header className="sticky top-0 z-20 border-b border-[#E5E7EB] bg-white">
              <div className="flex h-14 items-center gap-3 px-4 md:px-5">
                <button
                  type="button"
                  onClick={() => setMenuOpen(true)}
                  className="-ml-2 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[#111827] hover:bg-[#F3F4F6] lg:hidden"
                  aria-label="Open menu"
                  aria-expanded={menuOpen}
                >
                  <Menu className="h-5 w-5" strokeWidth={1.75} />
                </button>
                <Link
                  href={only ?? (hasPermission(user.role, 'report:read') ? '/command' : '/')}
                  className="inline-flex h-9 shrink-0 items-center gap-2 rounded-full px-3 text-[13px] font-semibold text-[#111827] transition hover:bg-[#F3F4F6]"
                >
                  <LayoutDashboard className="h-4 w-4 text-[#6b7280]" strokeWidth={1.75} />
                  {pageTitle}
                </Link>

                <form onSubmit={onSearch} hidden={Boolean(only)} className={only ? 'hidden' : "relative mx-auto hidden min-w-0 w-full max-w-[420px] flex-1 md:block lg:hidden"}>
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#9ca3af]"
                    strokeWidth={1.65}
                  />
                  <input
                    id="shell-search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Search pages…"
                    className="h-9 w-full rounded-full border border-[#E5E7EB] bg-white pl-9 pr-12 text-[13px] text-[#111827] outline-none placeholder:text-[#9ca3af] focus:border-[#d1d5db]"
                  />
                  <kbd className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 rounded border border-[#E5E7EB] bg-[#F9FAFB] px-1.5 py-0.5 font-sans text-[10px] font-medium text-[#9ca3af]">
                    ⌘K
                  </kbd>
                </form>

                <div className="ml-auto flex items-center gap-1.5">
                  {SHOW_THEME_TOGGLE ? <button
                    type="button"
                    onClick={(event) => toggleTheme(event)}
                    className="flex h-9 w-9 items-center justify-center rounded-full text-[#6b7280] transition hover:bg-[#F3F4F6] hover:text-[#111827]"
                    aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
                    title={dark ? 'Light mode' : 'Dark mode'}
                  >
                    <span key={String(dark)} className="theme-icon">
                      {dark ? <Sun className="h-[18px] w-[18px]" strokeWidth={1.65} /> : <Moon className="h-[18px] w-[18px]" strokeWidth={1.65} />}
                    </span>
                  </button> : null}

                  <UserMenu user={user} onlyPage={only} onLogout={logout} />
                </div>
              </div>
            </header>
          ) : null}

          {!immersiveLive ? <FictionalRegistryNotice compact /> : null}
          <main className={immersiveLive ? 'h-[100dvh] overflow-hidden p-0' : 'px-4 py-6 md:px-8 md:py-7'}>
            {children}
          </main>
      </div>
    </div>
  )
}
