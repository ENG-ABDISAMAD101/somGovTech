'use client'

/** One light/dark setting for the whole app, applied as a class on <html>. */
import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { flushSync } from 'react-dom'

import { THEME_KEY as KEY } from '@/lib/theme-script'

type ThemeValue = {
  dark: boolean
  /** `from` is where the new theme grows out of, normally the button that was pressed. */
  toggle: (from?: { clientX: number; clientY: number }) => void
}

const ThemeContext = createContext<ThemeValue>({ dark: false, toggle: () => undefined })

export function useTheme() {
  return useContext(ThemeContext)
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [dark, setDark] = useState(false)

  useEffect(() => {
    setDark(document.documentElement.classList.contains('dark'))
    // Follow a change made in another tab
    const sync = (event: StorageEvent) => {
      if (event.key !== KEY || !event.newValue) return
      document.documentElement.classList.toggle('dark', event.newValue === 'dark')
      setDark(event.newValue === 'dark')
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])

  const toggle = useCallback((from?: { clientX: number; clientY: number }) => {
    const next = !document.documentElement.classList.contains('dark')
    const apply = () => {
      document.documentElement.classList.toggle('dark', next)
      flushSync(() => setDark(next))
    }
    try {
      localStorage.setItem(KEY, next ? 'dark' : 'light')
    } catch {
      // Private window: the choice lasts until reload
    }
    if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      apply()
      return
    }
    const x = from?.clientX || window.innerWidth - 40
    const y = from?.clientY || 28
    const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y))
    void document.startViewTransition(apply).ready.then(() => {
      document.documentElement.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: 420, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', pseudoElement: '::view-transition-new(root)' },
      )
    })
  }, [])

  return <ThemeContext.Provider value={{ dark, toggle }}>{children}</ThemeContext.Provider>
}
