'use client'

import { FormEvent, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowRight, Eye, EyeOff, Loader2, Lock, Mail, Moon, Sun } from 'lucide-react'
import { toast } from 'sonner'
import { homeForRole } from '@somgov/shared'
import { LoginShowcase } from '@/components/login-showcase'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n'
import { useTheme } from '@/lib/theme'
import { DARK_MODE_ENABLED } from '@/lib/theme-script'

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
  const { dark, toggle: toggleTheme } = useTheme()
  const [focused, setFocused] = useState<'email' | 'password' | 'mfa' | null>(null)

  useEffect(() => {
    // The email is always typed. Forget any address an earlier version stored.
    localStorage.removeItem('somgov-remember-email')
  }, [])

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
      toast.success('Signed in successfully')
      const raw = localStorage.getItem('somgov-session')
      const role = raw ? JSON.parse(raw).user.role : 'ADMIN'
      router.push(homeForRole(role))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Sign in failed')
    } finally {
      setPending(false)
    }
  }

  const muted = dark ? 'text-[#a3a3a3]' : 'text-[#6b7280]'
  const labelCls = dark ? 'text-[#d4d4d4]' : 'text-[#374151]'

  return (
    <div
      className={`login-panel relative min-h-screen ${dark ? 'bg-[#000000] text-white' : 'bg-white text-[#0a0a0a]'}`}
      data-theme={dark ? 'dark' : 'light'}
    >
      {DARK_MODE_ENABLED ? <button
        type="button"
        onClick={(event) => toggleTheme(event)}
        aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
        className={`absolute right-5 top-5 z-20 rounded-full p-2 transition ${
          dark ? 'text-[#d4d4d4] hover:bg-white/10' : 'text-[#6b7280] hover:bg-black/5'
        }`}
      >
        {dark ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
      </button> : null}

      <div className="grid min-h-screen lg:grid-cols-[1.1fr_1fr]">
        <LoginShowcase dark={dark} />

        <section className="relative flex items-center justify-center px-6 py-6 sm:px-10 [@media(min-height:760px)]:py-16">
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

            <h1 className="text-4xl font-bold leading-tight tracking-tight [@media(min-height:760px)]:text-5xl">
              {mfaToken ? t('auth.mfa') : 'Welcome back'}
            </h1>
            <p className={`mt-4 text-lg ${muted}`}>
              {mfaToken ? 'Enter the code from your authenticator app.' : 'Sign in with your government email.'}
            </p>

            <form onSubmit={onSubmit} className="mt-8 space-y-5" autoComplete="off">
              {mfaToken ? (
                <div>
                  <label htmlFor="mfa" className={`mb-2 block text-sm font-semibold tracking-wide ${labelCls}`}>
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
                    <label htmlFor="email" className={`mb-2 block text-sm font-semibold tracking-wide ${labelCls}`}>
                      Email
                    </label>
                    <div className="relative">
                    <Mail aria-hidden className={`pointer-events-none absolute left-4 top-1/2 z-10 h-5 w-5 -translate-y-1/2 ${muted}`} />
                    <input
                      id="email"
                      type="email"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      onFocus={() => setFocused('email')}
                      onBlur={() => setFocused(null)}
                      required
                      name="somgov-user"
                      autoComplete="off"
                      className="login-input"
                      data-active={focused === 'email' || Boolean(email) ? 'true' : undefined}
                      placeholder="name@somgov.so"
                      style={{ paddingLeft: 48, height: 58, fontSize: 16 }}
                    />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="password" className={`mb-2 block text-sm font-semibold tracking-wide ${labelCls}`}>
                      Password
                    </label>
                    <div className="login-input-wrap">
                      <Lock aria-hidden className={`pointer-events-none absolute left-4 top-1/2 z-10 h-5 w-5 -translate-y-1/2 ${muted}`} />
                      <input
                        id="password"
                        style={{ paddingLeft: 48, height: 58, fontSize: 16 }}
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        onFocus={() => setFocused('password')}
                        onBlur={() => setFocused(null)}
                        required
                        autoComplete="new-password"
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

                  <div className="flex items-center justify-end pt-0.5">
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
                className={`group mt-2 flex h-[58px] w-full items-center justify-center gap-2 rounded-[10px] px-4 text-base font-semibold transition disabled:cursor-not-allowed disabled:opacity-70 ${
                  dark
                    ? 'bg-white text-black hover:bg-neutral-200'
                    : 'bg-black text-white hover:bg-neutral-900'
                }`}
              >
                {pending ? (
                  <Loader2 className="h-5 w-5 animate-spin" aria-label={t('loading')} />
                ) : (
                  <>
                    <span>{mfaToken ? 'Verify' : 'Sign in'}</span>
                    <ArrowRight aria-hidden className="h-5 w-5 transition-transform group-hover:translate-x-1" />
                  </>
                )}
              </button>
            </form>
          </div>
        </section>
      </div>
    </div>
  )
}
