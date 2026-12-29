import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { requirePermission } from '../guard'
import {
  DEMO_CAMERA_ID,
  demoTrafficState,
  getDemoScenario,
  startDemoTraffic,
  stopDemoTraffic,
} from '../demo-traffic'
import { HttpError, pub, repoRoot } from '../http'

function framePath() {
  return path.join(repoRoot(), 'data', 'demo-traffic', 'frame.jpg')
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const NOT_A_VIOLATION =
  'Detection does not establish a violation. Tax status and licence status stay separate.'

export async function registerDemoTraffic(app: FastifyInstance) {
  app.get('/demo-traffic/status', { preHandler: requirePermission('traffic:read') }, async () => {
    return demoTrafficState()
  })

  app.get('/demo-traffic/scenario', { preHandler: requirePermission('traffic:read') }, async () => {
    return getDemoScenario(app.db)
  })

  /** Latest MetaDrive RGB frame (JPEG). */
  app.get('/demo-traffic/frame.jpg', { preHandler: requirePermission('traffic:read') }, async (_req, reply) => {
    const file = framePath()
    if (!existsSync(file)) {
      throw new HttpError(404, 'MetaDrive frame not ready — start the scenario', 'NO_FRAME')
    }
    const st = statSync(file)
    reply.header('Content-Type', 'image/jpeg')
    reply.header('Cache-Control', 'no-store, max-age=0')
    reply.header('Content-Length', String(st.size))
    return reply.send(createReadStream(file))
  })

  /** Continuous MJPEG video stream (~12–15 fps) while the scenario is running. */
  app.get('/demo-traffic/stream.mjpg', { preHandler: requirePermission('traffic:read') }, async (req, reply) => {
    const boundary = 'somgovmd'
    reply.hijack()
    reply.raw.writeHead(200, {
      'Content-Type': `multipart/x-mixed-replace; boundary=${boundary}`,
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Pragma: 'no-cache',
      Connection: 'keep-alive',
    })

    let closed = false
    const close = () => {
      closed = true
      try {
        reply.raw.end()
      } catch {
        // ignore
      }
    }
    req.raw.on('close', close)

    let lastMtime = 0
    while (!closed) {
      const status = demoTrafficState()
      if (!status.running) {
        await sleep(200)
        if (!demoTrafficState().running) break
      }
      const file = framePath()
      try {
        if (existsSync(file)) {
          const st = statSync(file)
          if (st.size > 800 && st.mtimeMs !== lastMtime) {
            lastMtime = st.mtimeMs
            const buf = readFileSync(file)
            reply.raw.write(`--${boundary}\r\n`)
            reply.raw.write('Content-Type: image/jpeg\r\n')
            reply.raw.write(`Content-Length: ${buf.length}\r\n\r\n`)
            reply.raw.write(buf)
            reply.raw.write('\r\n')
          }
        }
      } catch {
        // skip bad read
      }
      await sleep(70)
    }
    close()
  })

  app.post('/demo-traffic/start', { preHandler: requirePermission('demo:run') }, async () => {
    return startDemoTraffic(app.db, { cameraId: DEMO_CAMERA_ID })
  })

  app.post('/demo-traffic/stop', { preHandler: requirePermission('demo:run') }, async () => {
    return stopDemoTraffic()
  })

  app.get('/demo-traffic/events', { preHandler: requirePermission('detection:read') }, async () => {
    const status = demoTrafficState()
    const filter: Record<string, unknown> = {
      source: 'simulated',
      trackId: { $in: ['md-1', 'md-2', 'md-3'] },
    }
    if (status.startedAt) {
      filter.timestamp = { $gte: status.startedAt }
    }
    const rows = await app.db
      .collection('cameraDetections')
      .find(filter)
      .sort({ timestamp: -1 })
      .limit(60)
      .toArray()
    return {
      source: 'simulated' as const,
      engine: status.engine,
      running: status.running,
      scenario: status.scenario,
      detections: rows.map((row) => ({
        ...pub(row),
        establishesViolation: false,
        notice: NOT_A_VIOLATION,
      })),
    }
  })
}
