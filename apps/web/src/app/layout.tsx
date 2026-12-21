import type { Metadata } from 'next'
import { Fraunces, Outfit } from 'next/font/google'
import { Providers } from '@/components/providers'
import './globals.css'
import './dark.css'
import { THEME_SCRIPT } from '@/lib/theme-script'

const outfit = Outfit({ subsets: ['latin'], variable: '--font-outfit' })
const fraunces = Fraunces({ subsets: ['latin'], variable: '--font-fraunces' })

export const metadata: Metadata = {
  title: 'SOMGOV',
  description: 'One Government. One Intelligent Platform.',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The script sets the theme class before React loads, and browser extensions add attributes
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body suppressHydrationWarning className={`${outfit.variable} ${fraunces.variable} font-sans antialiased`}>
        <Providers>{children}</Providers>
      </body>
    </html>
  )
}
