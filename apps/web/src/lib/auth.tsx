'use client'

import { clearMediaCache } from '@/lib/media-cache'
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import type { AuthUser } from '@somgov/shared'

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000'

type Session = { accessToken: string; refreshToken: string; user: AuthUser }

const KEY = 'somgov-session'

/** localStorage, so new tabs and reopened browsers stay signed in. */
function readSession(): Session | null {
  try {
    const raw = localStorage.getItem(KEY) ?? sessionStorage.getItem(KEY)
    return raw ? (JSON.parse(raw) as Session) : null
  } catch {
    return null
  }
}

let refreshing: Promise<Session | null> | null = null

/** A new access token from the refresh token. null means the sign-in really has ended. */
function refreshSession(): Promise<Session | null> {
  refreshing ??= (async () => {
    const current = readSession()
    if (!current) return null
    const response = await fetch(`${API}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: current.refreshToken }),
    })
    if (response.status === 401) return null
    if (!response.ok) throw new Error('The server is not available. Try again.')
    const next = (await response.json()) as Session
    localStorage.setItem(KEY, JSON.stringify(next))
    window.dispatchEvent(new Event('somgov-session'))
    return next
  })().finally(() => {
    refreshing = null
  })
  return refreshing
}

const AuthContext = createContext<{
  user: AuthUser | null
  token: string | null
  ready: boolean
  login: (email: string, password: string) => Promise<{ mfaRequired?: boolean; mfaToken?: string }>
  confirmMfa: (mfaToken: string, code: string) => Promise<void>
  logout: () => void
} | null>(null)

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [ready, setReady] = useState(false)
  const router = useRouter()

  useEffect(() => {
    const sync = () => setSession(readSession())
    sync()
    setReady(true)
    // Sign-in, refresh and sign-out here or in another tab.
    window.addEventListener('storage', sync)
    window.addEventListener('somgov-session', sync)
    return () => {
      window.removeEventListener('storage', sync)
      window.removeEventListener('somgov-session', sync)
    }
  }, [])

  function save(next: Session) {
    localStorage.setItem(KEY, JSON.stringify(next))
    setSession(next)
  }

  const login = useCallback(async (email: string, password: string) => {
    const response = await fetch(`${API}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    })
    const body = await response.json()
    if (!response.ok) throw new Error(body?.error?.message || 'Sign in failed')
    if (body.mfaRequired) return { mfaRequired: true, mfaToken: body.mfaToken as string }
    save(body)
    return {}
  }, [])

  const confirmMfa = useCallback(async (mfaToken: string, code: string) => {
    const response = await fetch(`${API}/auth/mfa/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mfaToken, code }),
    })
    const body = await response.json()
    if (!response.ok) throw new Error(body?.error?.message || 'Code rejected')
    save(body)
  }, [])

  const logout = useCallback(() => {
    clearMediaCache()
    localStorage.removeItem(KEY)
    sessionStorage.removeItem(KEY)
    setSession(null)
    router.push('/login')
  }, [router])

  const value = useMemo(
    () => ({ user: session?.user ?? null, token: session?.accessToken ?? null, ready, login, confirmMfa, logout }),
    [session, ready, login, confirmMfa, logout],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('Auth missing')
  return ctx
}

export function useApi() {
  const { token, logout } = useAuth()
  const api = useCallback(async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers)
    if (!(init.body instanceof FormData) && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
    if (token) headers.set('Authorization', `Bearer ${token}`)
    let response = await fetch(`${API}${path}`, { ...init, headers })
    if (response.status === 401) {
      const next = await refreshSession()
      if (next) {
        headers.set('Authorization', `Bearer ${next.accessToken}`)
        response = await fetch(`${API}${path}`, { ...init, headers })
      }
      if (!next || response.status === 401) {
        logout()
        throw new Error('Sign in required')
      }
    }
    if (response.headers.get('content-type')?.includes('application/pdf')) return response as T
    const body = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(body?.error?.message || 'Request failed')
    return body as T
  }, [token, logout])
  return { api, token }
}

export { API }
