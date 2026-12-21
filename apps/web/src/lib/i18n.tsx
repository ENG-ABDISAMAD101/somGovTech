'use client'

import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { translate, type Locale } from '@somgov/shared'

const I18nContext = createContext<{ locale: Locale; setLocale: (locale: Locale) => void; t: (key: string) => string }>({
  locale: 'en',
  setLocale: () => undefined,
  t: (key) => key,
})

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>('en')
  useEffect(() => {
    const saved = localStorage.getItem('somgov-locale')
    if (saved === 'so' || saved === 'en') setLocaleState(saved)
  }, [])
  const value = useMemo(
    () => ({
      locale,
      setLocale: (next: Locale) => {
        localStorage.setItem('somgov-locale', next)
        setLocaleState(next)
      },
      t: (key: string) => translate(locale, key),
    }),
    [locale],
  )
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n() {
  return useContext(I18nContext)
}
