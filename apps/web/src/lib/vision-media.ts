import { API } from '@/lib/auth'

/** Native HTML5 video URL — API accepts ?access_token= and HTTP Range (206). */
export function visionPlaybackUrl(sceneId: string, token: string, which: 'playback' | 'original' | 'preview' | 'thumbnail' = 'playback') {
  const q = new URLSearchParams({
    which,
    access_token: token,
  })
  return `${API}/vision/scenes/${sceneId}/media?${q.toString()}`
}

export type PlaybackPerf = {
  loadStartedAt: number
  firstByteMs: number | null
  firstFrameMs: number | null
  canPlayMs: number | null
  seekMs: number | null
  lastSeekAt: number | null
}

export function createPlaybackPerf(): PlaybackPerf {
  return {
    loadStartedAt: performance.now(),
    firstByteMs: null,
    firstFrameMs: null,
    canPlayMs: null,
    seekMs: null,
    lastSeekAt: null,
  }
}
