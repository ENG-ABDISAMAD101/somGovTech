'use client'

import { useEffect, useRef } from 'react'
import { API, useAuth } from './auth'

export function useSocket(onEvent: (event: { type: string; payload: any }) => void) {
  const { token } = useAuth()
  const ref = useRef(onEvent)
  ref.current = onEvent
  useEffect(() => {
    if (!token) return
    const base = (process.env.NEXT_PUBLIC_WS_URL || API.replace(/^http/, 'ws').replace(/\/$/, '')) + `/ws?token=${token}`
    const socket = new WebSocket(base)
    socket.onmessage = (message) => {
      try {
        ref.current(JSON.parse(message.data))
      } catch {
        // Ignore malformed frames.
      }
    }
    return () => socket.close()
  }, [token])
}
