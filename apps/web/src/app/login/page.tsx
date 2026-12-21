'use client'

import { FormEvent, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Eye, EyeOff, Loader2, Moon, Sun } from 'lucide-react'
import { toast } from 'sonner'
import { homeForRole } from '@somgov/shared'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n'

export default function LoginPage() {
  const { login, confirmMfa } = useAuth()
  const { t } = useI18n()
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [mfaToken, setMfaToken] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [pending, setPending] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [remember, setRemember] = useState(true)
  const [dark, setDark] = useState(false)
  const [focused, setFocused] = useState<'email' | 'password' | 'mfa' | null>(null)

  useEffect(() => {
    const saved = localStorage.getItem('somgov-login-theme')
    if (saved === 'dark') setDark(true)
    const remembered = localStorage.getItem('somgov-remember-email')
    if (remembered) setEmail(remembered)
  }, [])

  function toggleTheme() {
    setDark((prev) => {
      const next = !prev
      localStorage.setItem('somgov-login-theme', next ? 'dark' : 'light')
      return next
    })
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setPending(true)
    try {
      if (mfaToken) {
        await confirmMfa(mfaToken, code)
        toast.success('Verified. Welcome back.')
        router.push('/command')
        return
      }
      const result = await login(email, password)
      if (result.mfaRequired && result.mfaToken) {
        setMfaToken(result.mfaToken)
        toast.message('Enter your MFA code to continue.')
        return
      }
      if (remember) localStorage.setItem('somgov-remember-email', email)
      else localStorage.removeItem('somgov-remember-email')
      toast.success('Signed in successfully')
      const raw = sessionStorage.getItem('somgov-session')
      const role = raw ? JSON.parse(raw).user.role : 'ADMIN'
      router.push(homeForRole(role))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Sign in failed')
    } finally {
      setPending(false)
    }
  }

  const muted = dark ? 'text-[#9aa3b2]' : 'text-[#6b7280]'
  const labelCls = dark ? 'text-[#c5ccd8]' : 'text-[#374151]'

  return (
    <div
      className={`login-panel relative min-h-screen ${dark ? 'bg-[#0b0f14] text-white' : 'bg-white text-[#0a0a0a]'}`}
      data-theme={dark ? 'dark' : 'light'}
    >
      <button
        type="button"
        onClick={toggleTheme}
        aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
        className={`absolute right-5 top-5 z-20 rounded-full p-2 transition ${
          dark ? 'text-[#c5ccd8] hover:bg-white/10' : 'text-[#6b7280] hover:bg-black/5'
        }`}
      >
        {dark ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
      </button>

      <div className="grid min-h-screen lg:grid-cols-2">
        <section className="relative hidden overflow-hidden lg:block">
          <img
            src="/login-hero.jpg"
            alt=""
            className="absolute inset-0 h-full w-full object-cover"
          />
          <div
            className={`absolute inset-0 ${
              dark
                ? 'bg-gradient-to-r from-transparent via-transparent to-[#0b0f14]'
                : 'bg-gradient-to-r from-transparent via-transparent to-white'
            }`}
          />
          <div
            className={`absolute inset-x-0 bottom-0 h-40 ${
              dark
                ? 'bg-gradient-to-t from-[#0b0f14] to-transparent'
                : 'bg-gradient-to-t from-white to-transparent'
            }`}
          />
          <div className="absolute left-8 top-8 z-10 flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-black text-sm font-semibold text-white">
              SG
            </span>
            <span className="text-[15px] font-semibold tracking-tight text-white drop-shadow">
              SOMGOV
            </span>
          </div>
        </section>

        <section className="relative flex items-center justify-center px-6 py-16 sm:px-10">
          <div className="w-full max-w-[420px]">
            <Link
              href="/"
              className={`mb-8 inline-flex items-center gap-1 text-sm ${muted} hover:opacity-80`}
            >
              <span aria-hidden>&lt;</span> Back
            </Link>

            <div className="mb-8 lg:hidden">
              <div className="flex items-center gap-2.5">
                <span
                  className={`flex h-8 w-8 items-center justify-center rounded-lg text-sm font-semibold ${
                    dark ? 'bg-white text-black' : 'bg-black text-white'
                  }`}
                >
                  SG
                </span>
                <span className="text-[15px] font-semibold tracking-tight">SOMGOV</span>
              </div>
            </div>

            <h1 className="text-[32px] font-bold leading-tight tracking-tight">
              {mfaToken ? t('auth.mfa') : 'Log in with email'}
            </h1>
            <p className={`mt-2 text-[15px] ${muted}`}>
              {mfaToken ? 'Enter the code from your authenticator app.' : 'Enter your email and password.'}
            </p>

            <form onSubmit={onSubmit} className="mt-8 space-y-5" autoComplete="on">
              {mfaToken ? (
                <div>
                  <label htmlFor="mfa" className={`mb-2 block text-[13px] font-medium ${labelCls}`}>
                    Authentication code
                  </label>
                  <input
                    id="mfa"
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                    onFocus={() => setFocused('mfa')}
                    onBlur={() => setFocused(null)}
                    inputMode="numeric"
                    autoFocus
                    required
                    className="login-input"
                    data-active={focused === 'mfa' || Boolean(code) ? 'true' : undefined}
                    placeholder="000000"
                  />
                </div>
              ) : (
                <>
                  <div>
                    <label htmlFor="email" className={`mb-2 block text-[13px] font-medium ${labelCls}`}>
                      Email
                    </label>
                    <input
                      id="email"
                      type="email"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      onFocus={() => setFocused('email')}
                      onBlur={() => setFocused(null)}
                      required
                      autoComplete="email"
                      className="login-input"
                      data-active={focused === 'email' || Boolean(email) ? 'true' : undefined}
                      placeholder="Email Address"
                    />
                  </div>

                  <div>
                    <label htmlFor="password" className={`mb-2 block text-[13px] font-medium ${labelCls}`}>
                      Password
                    </label>
                    <div className="login-input-wrap">
                      <input
                        id="password"
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        onFocus={() => setFocused('password')}
                        onBlur={() => setFocused(null)}
                        required
                        autoComplete="current-password"
                        className="login-input"
                        data-active={focused === 'password' || Boolean(password) ? 'true' : undefined}
                        placeholder="Password"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        className={`absolute right-3.5 top-1/2 z-10 -translate-y-1/2 p-0.5 ${muted}`}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        tabIndex={-1}
                      >
                        {showPassword ? (
                          <EyeOff className="h-[18px] w-[18px]" strokeWidth={1.75} />
                        ) : (
                          <Eye className="h-[18px] w-[18px]" strokeWidth={1.75} />
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-0.5">
                    <label className="flex cursor-pointer items-center gap-2.5 text-sm">
                      <input
                        type="checkbox"
                        checked={remember}
                        onChange={(event) => setRemember(event.target.checked)}
                        className="h-4 w-4 rounded-[4px] border border-[#d1d5db] accent-[#1A73E8]"
                      />
                      <span className={muted}>Remember me</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => toast.message('Ask your administrator to reset your password.')}
                      className="text-sm font-semibold hover:opacity-80"
                    >
                      Forgot Password?
                    </button>
                  </div>
                </>
              )}

              <button
                type="submit"
                disabled={pending}
                className={`mt-1 flex h-[52px] w-full items-center justify-center gap-2 rounded-[10px] px-4 text-[15px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-70 ${
                  dark
                    ? 'bg-white text-black hover:bg-neutral-200'
                    : 'bg-black text-white hover:bg-neutral-900'
                }`}
              >
                {pending ? (
                  <Loader2 className="h-5 w-5 animate-spin" aria-label={t('loading')} />
                ) : (
                  <span>{mfaToken ? 'Verify' : 'Sign in'}</span>
                )}
              </button>
            </form>
          </div>
        </section>
      </div>
    </div>
  )
}
