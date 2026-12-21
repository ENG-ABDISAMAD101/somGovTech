'use client'

import { Toaster } from 'sonner'
import { AuthProvider } from '@/lib/auth'
import { I18nProvider } from '@/lib/i18n'

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <I18nProvider>
      <AuthProvider>
        {children}
        <Toaster
          position="bottom-left"
          richColors
          closeButton
          offset={24}
          gap={12}
          toastOptions={{
            className: 'font-sans',
          }}
        />
      </AuthProvider>
    </I18nProvider>
  )
}
