import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Db } from 'mongodb'
import { currentLicense, rollupTax } from './domain'
import { HttpError } from './http'
import { repoRoot } from './http'

export type DemoTrafficEngine = 'metadrive' | 'trajectory'

/** Fixed professional scenario: 1 CCTV + Maka corridor + 3 registry plates (GREEN/RED). */
export const DEMO_CAMERA_ID = 'cam-km4'
export const DEMO_SEGMENT_ID = 'seg-maka'
export const DEMO_PLATE_ORDER = ['MGD-4821', 'BN-2290', 'HJ-4402'] as const

export type DemoAgent = {
  trackId: string
  vehicleId: string | null
  plate: string
  vehicleClass: string
  taxStatus: string
  licenseStatus: string
}

export type DemoTrafficState = {
  running: boolean
  engine: DemoTrafficEngine
  cameraId: string | null
  startedAt: string | null
  lastError: string | null
  pid: number | null
  activeTracks: string[]
  source: 'simulated'
  scenario: 'demo-cctv-3'
}

let child: ChildProcessWithoutNullStreams | null = null
let state: DemoTrafficState = {
  running: false,
  engine: 'trajectory',
  cameraId: null,
  startedAt: null,
  lastError: null,
  pid: null,
  activeTracks: [],
  source: 'simulated',
  scenario: 'demo-cctv-3',
}

export function demoTrafficState(): DemoTrafficState {
  return { ...state, activeTracks: [...state.activeTracks] }
}

function bridgeDir() {
  return path.join(repoRoot(), process.env.DEMO_TRAFFIC_BRIDGE || 'apps/metadrive-demo')
}

function pythonBin() {
  // MetaDrive requires Python <3.12 — prefer dedicated venv (D:\mdvenv).
  if (process.env.DEMO_TRAFFIC_PYTHON) return process.env.DEMO_TRAFFIC_PYTHON
  const shortVenv =
    process.platform === 'win32' ? 'D:\\mdvenv\\Scripts\\python.exe' : '/opt/mdvenv/bin/python'
  if (existsSync(shortVenv)) return shortVenv
  return process.platform === 'win32' ? 'py' : 'python3'
}

async function buildDemoAgents(db: Db): Promise<DemoAgent[]> {
  const agents: DemoAgent[] = []
  for (let i = 0; i < DEMO_PLATE_ORDER.length; i++) {
    const plate = DEMO_PLATE_ORDER[i]
    const normalized = plate.replace(/[^A-Z0-9]/g, '')
    const vehicle = await db.collection('vehicles').findOne({ 'plate.normalized': normalized })
    let taxStatus = 'GRAY'
    let licenseStatus = 'unknown'
    if (vehicle) {
      taxStatus = (await rollupTax(db, String(vehicle._id))).taxStatus
      licenseStatus = (await currentLicense(db, String(vehicle._id))).licenseStatus
    }
    agents.push({
      trackId: `md-${i + 1}`,
      vehicleId: vehicle ? String(vehicle._id) : null,
      plate: vehicle?.plate?.raw ? String(vehicle.plate.raw) : plate,
      vehicleClass: String(vehicle?.category || 'car'),
      taxStatus,
      licenseStatus,
    })
  }
  return agents
}

export async function getDemoScenario(db: Db) {
  const camera = await db.collection('cameras').findOne({ _id: DEMO_CAMERA_ID })
  const segment = await db.collection('roadSegments').findOne({ _id: DEMO_SEGMENT_ID })
  const agents = await buildDemoAgents(db)
  return {
    source: 'simulated' as const,
    scenario: 'demo-cctv-3' as const,
    label: 'KM4 North · Maka al Mukarama · 3 vehicles',
    camera: camera
      ? {
          id: String(camera._id),
          name: String(camera.name),
          district: camera.district,
          coordinates: camera.location?.coordinates as number[] | undefined,
          feedType: camera.feedType || camera.source || 'simulated',
          status: camera.connectionStatus,
        }
      : null,
    segment: segment
      ? {
          id: String(segment._id),
          name: String(segment.name),
          district: segment.district,
          geometry: segment.geometry,
        }
      : null,
    vehicles: agents.map((a) => ({
      id: a.trackId,
      plate: a.plate,
      category: a.vehicleClass,
      taxStatus: a.taxStatus,
      licenseStatus: a.licenseStatus,
      vehicleId: a.vehicleId,
      trackId: a.trackId,
      source: 'simulated' as const,
      coordinates: camera?.location?.coordinates as number[] | undefined,
    })),
    notice: 'Detection does not establish a violation. Tax status and licence status stay separate.',
  }
}

export async function startDemoTraffic(db: Db, opts: { cameraId?: string } = {}) {
  if (child && !child.killed) {
    return demoTrafficState()
  }

  const cameraId = opts.cameraId || DEMO_CAMERA_ID
  const camera = await db.collection('cameras').findOne({ _id: cameraId })
  if (!camera) throw new HttpError(404, 'Demo CCTV camera not found', 'NOT_FOUND')
  if (camera.connectionStatus === 'offline' || camera.liveFeedStatus === 'outage') {
    throw new HttpError(409, 'Camera outage. Demo Traffic was not started.', 'CAMERA_OUTAGE')
  }

  const script = path.join(bridgeDir(), 'run.py')
  if (!existsSync(script)) {
    throw new HttpError(500, `Demo Traffic bridge missing at ${script}`, 'BRIDGE_MISSING')
  }

  const agents = await buildDemoAgents(db)
  const plates = agents.map((a) => ({
    plate: a.plate,
    vehicleClass: a.vehicleClass,
    taxStatus: a.taxStatus,
  }))
  if (plates.length !== 3) {
    throw new HttpError(409, 'Demo scenario requires 3 seeded plates', 'NO_PLATES')
  }

  const apiUrl = process.env.NEXT_PUBLIC_API_URL || `http://127.0.0.1:${process.env.PORT || 4000}`
  const token = String(process.env.CV_INGEST_TOKEN || 'dev-cv-ingest-token').trim()
  const frameDir = path.join(repoRoot(), 'data', 'demo-traffic')

  const segment = await db.collection('roadSegments').findOne({ _id: DEMO_SEGMENT_ID })
  const corridor =
    (segment?.geometry?.coordinates as number[][] | undefined) ||
    [
      [45.3005, 2.037],
      [45.309, 2.0418],
      [45.3182, 2.0469],
      [45.3265, 2.0522],
      [45.334, 2.0575],
    ]

  const bin = pythonBin()
  // MetaDrive is required — do not fall back to a fake city twin.
  const args = bin.toLowerCase().includes('python') || bin.endsWith('.exe') ? [script] : ['-3.10', script]

  state = {
    running: true,
    engine: 'metadrive',
    cameraId: String(camera._id),
    startedAt: new Date().toISOString(),
    lastError: null,
    pid: null,
    activeTracks: agents.map((a) => a.trackId),
    source: 'simulated',
    scenario: 'demo-cctv-3',
  }

  try {
    child = spawn(bin, args, {
      cwd: bridgeDir(),
      env: {
        ...process.env,
        API_URL: apiUrl,
        CV_INGEST_TOKEN: token,
        DEMO_TRAFFIC_CAMERA_ID: String(camera._id),
        DEMO_TRAFFIC_PLATES: JSON.stringify(plates),
        DEMO_TRAFFIC_CORRIDOR: JSON.stringify(corridor),
        DEMO_TRAFFIC_AGENT_COUNT: '3',
        DEMO_TRAFFIC_FRAME_DIR: frameDir,
        METADRIVE_ENABLED: 'true',
        DEMO_TRAFFIC_HZ: process.env.DEMO_TRAFFIC_HZ || '12',
        PYTHONUNBUFFERED: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
  } catch (error) {
    state.running = false
    state.lastError = error instanceof Error ? error.message : 'Failed to spawn MetaDrive bridge'
    child = null
    throw new HttpError(500, state.lastError, 'BRIDGE_SPAWN_FAILED')
  }

  state.pid = child.pid ?? null

  const onChunk = (buf: Buffer) => {
    const text = buf.toString('utf8')
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed) continue
      if (trimmed.startsWith('ENGINE=')) {
        const eng = trimmed.slice(7).trim()
        if (eng === 'metadrive' || eng === 'trajectory') state.engine = eng
      }
      if (trimmed.startsWith('ERROR=')) {
        state.lastError = trimmed.slice(6).trim()
      }
      if (trimmed.startsWith('TRACKS=')) {
        try {
          state.activeTracks = JSON.parse(trimmed.slice(7)) as string[]
        } catch {
          // ignore
        }
      }
    }
  }

  child.stdout.on('data', onChunk)
  child.stderr.on('data', onChunk)
  child.on('exit', (code, signal) => {
    state.running = false
    state.pid = null
    if (code && code !== 0 && !state.lastError) {
      state.lastError = `Bridge exited (${code}${signal ? `/${signal}` : ''})`
    }
    child = null
  })

  return demoTrafficState()
}

export async function stopDemoTraffic() {
  if (child) {
    const proc = child
    child = null
    try {
      proc.kill('SIGTERM')
    } catch {
      // ignore
    }
    if (process.platform === 'win32' && proc.pid) {
      try {
        spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      } catch {
        // ignore
      }
    }
  }
  state.running = false
  state.pid = null
  return demoTrafficState()
}
