'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useMemo, useState } from 'react'
import {
  ArrowUpRight,
  Building2,
  Car,
  Cctv,
  Eye,
  FileText,
  LayoutDashboard,
  LogOut,
  Map,
  MessageCircle,
  Radio,
  ShieldCheck,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Route,
  ScanLine,
  ScrollText,
  Search,
  ScanSearch,
  Shield,
  Sun,
  Users,
} from 'lucide-react'
import { hasPermission, type Permission, type Role } from '@somgov/shared'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n'

const ACTIVE = '#111828'
const INACTIVE = '#84888F'
const SECTION = '#8B8F96'
const MAIN_BG = '#F7F8FA'
const SIDE_W = 248
const RAIL_W = 72

type NavItem = { href: string; key: string; permission: Permission; icon: typeof Car }

const overview: NavItem[] = [
  { href: '/command', key: 'nav.command', permission: 'report:read', icon: LayoutDashboard },
  { href: '/users', key: 'nav.users', permission: 'user:manage', icon: Users },
  { href: '/reports', key: 'nav.reports', permission: 'report:read', icon: ScrollText },
]

const operations: NavItem[] = [
  { href: '/vehicles', key: 'nav.vehicles', permission: 'vehicle:read', icon: Car },
  { href: '/tax', key: 'nav.tax', permission: 'tax:read', icon: ScrollText },
  { href: '/traffic', key: 'nav.traffic', permission: 'traffic:read', icon: Map },
  { href: '/demo-traffic', key: 'nav.demoTraffic', permission: 'traffic:read', icon: Route },
  { href: '/checkpoints', key: 'nav.checkpoints', permission: 'checkpoint:read', icon: Shield },
  { href: '/cameras', key: 'nav.cameras', permission: 'camera:view', icon: Cctv },
  { href: '/camera-vision', key: 'nav.cameraVision', permission: 'camera:view', icon: Eye },
  { href: '/violations', key: 'nav.violations', permission: 'camera:view', icon: ScanSearch },
  { href: '/live', key: 'nav.live', permission: 'camera:view', icon: ScanLine },
  { href: '/carla-cctv', key: 'nav.carlaCctv', permission: 'camera:view', icon: Cctv },
]

const government: NavItem[] = [
  { href: '/documents', key: 'nav.documents', permission: 'document:read', icon: FileText },
  { href: '/ministries', key: 'nav.ministries', permission: 'assistant:use', icon: Building2 },
  { href: '/whatsapp', key: 'nav.whatsapp', permission: 'assistant:use', icon: MessageCircle },
  { href: '/checkpoint-admin', key: 'nav.checkpointAdmin', permission: 'user:manage', icon: ShieldCheck },
  { href: '/checkpoint-monitor', key: 'nav.checkpointMonitor', permission: 'checkpoint:operate', icon: Radio },
  { href: '/audit', key: 'nav.audit', permission: 'audit:read', icon: ScrollText },
]

function filterLinks(items: NavItem[], role: Role) {
  return items.filter((link) => hasPermission(role, link.permission))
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
                    ? { background: ACTIVE, color: '#ffffff' }
                    : { background: 'transparent', color: INACTIVE }
                }
                onMouseEnter={(event) => {
                  if (!active) event.currentTarget.style.background = '#F3F4F6'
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
                  ? { background: ACTIVE, color: '#ffffff', fontWeight: 500 }
                  : { background: 'transparent', color: INACTIVE, fontWeight: 400 }
              }
              onMouseEnter={(event) => {
                if (!active) {
                  event.currentTarget.style.background = '#F3F4F6'
                  event.currentTarget.style.color = '#111827'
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
                style={{ color: active ? '#ffffff' : INACTIVE }}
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
  const [collapsed, setCollapsed] = useState(false)
  const [query, setQuery] = useState('')
  const [darkUi, setDarkUi] = useState(false)
  const immersiveLive = pathname === '/live'

  useEffect(() => {
    if (!ready) return
    if (!user) router.replace('/login')
    if (user?.role === 'PUBLIC') router.replace('/')
  }, [ready, user, router])

  useEffect(() => {
    const saved = localStorage.getItem('somgov-console-theme')
    if (saved === 'dark') setDarkUi(true)
  }, [])

  // Live camera needs max viewport — collapse the rail while on /live
  useEffect(() => {
    if (immersiveLive) setCollapsed(true)
  }, [immersiveLive])

  const groups = useMemo(() => {
    if (!user) return { overview: [], operations: [], government: [] }
    return {
      overview: filterLinks(overview, user.role),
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

  if (!user || user.role === 'PUBLIC') {
    return <div className="min-h-screen" style={{ background: MAIN_BG }} />
  }

  const initials = user.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')

  const sideWidth = collapsed ? RAIL_W : SIDE_W

  function toggleTheme() {
    setDarkUi((prev) => {
      const next = !prev
      localStorage.setItem('somgov-console-theme', next ? 'dark' : 'light')
      return next
    })
  }

  function onSearch(event: React.FormEvent) {
    event.preventDefault()
    const q = query.trim().toLowerCase()
    if (!q) return
    if (q.includes('vehicle') || q.includes('plate')) router.push('/vehicles')
    else if (q.includes('tax')) router.push('/tax')
    else if (q.includes('demo traffic') || q.includes('metadrive') || q.includes('demotrafic')) router.push('/demo-traffic')
    else if (q.includes('traffic') || q.includes('map')) router.push('/traffic')
    else     if (q.includes('live') || q.includes('scan')) router.push('/live')
    else if (q.includes('camera') || q.includes('cctv')) router.push('/cameras')
    else if (q.includes('doc')) router.push('/documents')
    else if (q.includes('ministr')) router.push('/ministries')
    else if (q.includes('user')) router.push('/users')
    else router.push('/command')
  }

  return (
    <div className="login-panel min-h-screen text-[#111827]" data-theme="light" style={{ background: MAIN_BG }}>
      <aside
        className="fixed inset-y-0 left-0 z-30 hidden overflow-hidden border-r border-[#E5E7EB] bg-white lg:flex lg:flex-col"
        style={{ width: sideWidth, transition: 'width 180ms ease' }}
      >
        {/* Brand + collapse inside sidebar (hides labels → icon rail) */}
        <div
          className={`flex h-14 shrink-0 items-center ${collapsed ? 'justify-center px-2' : 'gap-2 px-3'}`}
          style={{ minWidth: sideWidth }}
        >
          <span
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[12px] font-bold text-white"
            style={{ background: ACTIVE }}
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

        <nav
          className={`sidebar-scroll flex-1 overflow-y-auto pb-3 pt-1 ${collapsed ? 'px-2' : 'px-2.5'}`}
          style={{ minWidth: sideWidth }}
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
          <NavGroup label="Operations" items={groups.operations} pathname={pathname} t={t} collapsed={collapsed} />
          <NavGroup label="Government" items={groups.government} pathname={pathname} t={t} collapsed={collapsed} />
        </nav>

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

      <div
        className={`transition-[padding] duration-200 ${
          immersiveLive ? 'h-[100dvh] overflow-hidden' : 'min-h-screen'
        } ${collapsed ? 'lg:pl-[72px]' : 'lg:pl-[248px]'}`}
      >
          {/* Header — hidden on immersive live camera */}
          {!immersiveLive ? (
            <header className="sticky top-0 z-20 border-b border-[#E5E7EB] bg-white">
              <div className="flex h-14 items-center gap-3 px-4 md:px-5">
                <Link
                  href="/"
                  className="inline-flex shrink-0 items-center gap-1 text-[13px] font-medium text-[#111827] transition hover:opacity-70"
                >
                  Home
                  <ArrowUpRight className="h-3.5 w-3.5 text-[#9ca3af]" strokeWidth={1.75} />
                </Link>

                <form onSubmit={onSearch} className="relative mx-auto hidden min-w-0 w-full max-w-[420px] flex-1 md:block">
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
                  <button
                    type="button"
                    onClick={toggleTheme}
                    className="flex h-9 w-9 items-center justify-center rounded-full text-[#6b7280] transition hover:bg-[#F3F4F6] hover:text-[#111827]"
                    aria-label={darkUi ? 'Switch to light mode' : 'Switch to dark mode'}
                    title={darkUi ? 'Light' : 'Dark'}
                  >
                    {darkUi ? <Moon className="h-[18px] w-[18px]" strokeWidth={1.65} /> : <Sun className="h-[18px] w-[18px]" strokeWidth={1.65} />}
                  </button>

                  <span
                    className="ml-0.5 flex h-8 w-8 items-center justify-center rounded-full bg-[#E5E7EB] text-[11px] font-semibold text-[#111827]"
                    title={user.name}
                  >
                    {initials || 'U'}
                  </span>
                </div>
              </div>
            </header>
          ) : null}

          <main className={immersiveLive ? 'h-[100dvh] overflow-hidden p-0' : 'px-4 py-6 md:px-8 md:py-7'}>
            {children}
          </main>
      </div>
    </div>
  )
}
