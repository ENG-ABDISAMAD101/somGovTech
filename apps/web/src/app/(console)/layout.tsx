'use client'

import { QueryProvider } from '@/components/query-provider'
import { Shell } from '@/components/shell'

export default function ConsoleLayout({ children }: { children: React.ReactNode }) {
  return (
    <QueryProvider>
      <Shell>{children}</Shell>
    </QueryProvider>
  )
}
