'use client'

import * as Dialog from '@radix-ui/react-dialog'
import type { ReactNode } from 'react'
import { X } from 'lucide-react'
import { cn } from './cn'

export function Modal({
  open,
  onOpenChange,
  title,
  children,
  light = false,
  bare = false,
  scrollable = true,
  className,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  children: ReactNode
  light?: boolean
  /** No default title/close chrome — for custom wizards */
  bare?: boolean
  /** When false, modal content does not scroll (no scrollbar). */
  scrollable?: boolean
  className?: string
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px]" />
        <Dialog.Content
          className={cn(
            'fixed left-1/2 top-1/2 z-50 w-[min(480px,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[20px] shadow-[0_24px_80px_rgba(15,23,42,0.18)] outline-none',
            light || bare ? 'bg-white text-[#0a0a0a]' : 'border border-white/10 bg-[#0c1816] text-foam',
            bare ? 'p-0' : scrollable ? 'max-h-[88vh] overflow-y-auto p-6' : 'overflow-hidden p-6',
            className,
          )}
        >
          {bare ? (
            <>
              <Dialog.Title className="sr-only">{title}</Dialog.Title>
              {children}
            </>
          ) : (
            <>
              <div className="mb-4 flex items-start justify-between gap-4">
                <Dialog.Title className={cn(light ? 'text-2xl font-semibold tracking-tight' : 'font-serif text-2xl')}>
                  {title}
                </Dialog.Title>
                <Dialog.Close className="rounded-full p-1 opacity-70 hover:opacity-100" aria-label="Close">
                  <X className="h-4 w-4" />
                </Dialog.Close>
              </div>
              {children}
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
