'use client'

import { Toaster } from 'sonner'
import { AuthProvider } from '@/lib/auth'
import { I18nProvider } from '@/lib/i18n'
import { ThemeProvider, useTheme } from '@/lib/theme'

function ThemedToaster() {
  const { dark } = useTheme()
  return (
    <Toaster
      theme={dark ? 'dark' : 'light'}
      position="bottom-left"
      richColors
      closeButton
      offset={24}
      gap={12}
      toastOptions={{
        className: 'font-sans',
      }}
    />
  )
}

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider>
      <I18nProvider>
        <AuthProvider>
          {children}
          <ThemedToaster />
        </AuthProvider>
      </I18nProvider>
    </ThemeProvider>
  )
}
