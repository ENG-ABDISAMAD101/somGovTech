'use client'

/**
 * Mogadishu traffic twin — flat city sim (Three.js / R3F).
 * Game-loop style: frozen world meshes, distance-based cruise, yaw smoothing.
 * No terrain slope. No GTA/Rockstar assets.
 */

import { Environment, Html, OrbitControls, Sky } from '@react-three/drei'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from 'react'
import * as THREE from 'three'

export type SimSegment = {
  id: string
  name?: string
  district?: string
  congestion?: string
  geometry: { coordinates: number[][] }
}

export type SimCamera = {
  id: string
  name: string
  district?: string
  feedType?: string
  status?: string
  coordinates: number[]
}

export type SimVehicle = {
  id: string
  plate: string
  category: string
  taxStatus?: string | null
  licenseStatus?: string | null
  coordinates: number[]
  source?: string
}

type Agent = {
  id: string
  plate: string
  category: 'car' | 'suv' | 'bajaj' | 'motorcycle' | 'bus' | 'truck'
  taxStatus: 'GREEN' | 'RED' | 'GRAY' | 'YELLOW' | 'PINK'
  source: 'simulated' | 'recorded' | 'live'
  segmentId: string
  /** Distance along path in world units */
  s: number
  /** Cruise speed world-units / second */
  speed: number
  targetSpeed: number
  lane: number
  color: string
  reverse: boolean
  yaw: number
}

function idmAccel(v: number, vLead: number, gap: number, v0: number) {
  const T = 1.4
  const a = 1.2
  const b = 2.0
  const s0 = 3.2
  const g = Math.max(gap, 0.15)
  const dv = v - vLead
  const sStar = s0 + Math.max(0, v * T + (v * dv) / (2 * Math.sqrt(a * b)))
  const free = 1 - Math.pow(Math.max(v, 0) / Math.max(v0, 1), 4)
  const interact = -Math.pow(sStar / g, 2)
  return Math.max(-8, Math.min(a, a * (free + interact)))
}

type PathData = {
  points: { x: number; z: number; dist: number }[]
  length: number
}

const ORIGIN: [number, number] = [45.3182, 2.0469]
const SCALE = 9200
const FLEET_SIZE = 96
const HUD_NEAR = 48
const ROAD_HALF = 5.6
const LANE_WIDTH = 2.4
const YAW_SMOOTH = 10
const POS_SMOOTH = 14

const PLATES = [
  'MGD-4821',
  'M3L91',
  'BN-2290',
  'SO-10021',
  'MGD-1104',
  'HW-8831',
  'KA-4412',
  'WD-7720',
  'AB-3091',
  'DH-5518',
  'BK-2201',
  'LD-6644',
  'MK-9180',
  'YZ-3302',
  'TR-1470',
  'VN-8805',
  'D.3.99',
  'B.0.98',
  'L8.98',
  'HJ-4402',
  'DG-7781',
  'SO-2204',
]

const BODY_COLORS = [
  '#1a1d24',
  '#e8eaed',
  '#c0c4cc',
  '#1e3a5f',
  '#8b1e1e',
  '#0d4f3c',
  '#2c2f36',
  '#d4a017',
  '#4a5568',
  '#6b2d5c',
  '#1f4e79',
  '#3d3d3d',
  '#f5f5f5',
  '#5c4033',
]

function project(lng: number, lat: number): [number, number] {
  return [(lng - ORIGIN[0]) * SCALE, -(lat - ORIGIN[1]) * SCALE]
}

function lockColor(status?: string | null) {
  if (status === 'GREEN') return '#22c55e'
  if (status === 'RED') return '#ef4444'
  if (status === 'YELLOW') return '#eab308'
  if (status === 'PINK') return '#ec4899'
  return '#38bdf8'
}

function hash(seed: string) {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function mulberry32(seed: number) {
  let a = seed
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function lerpAngle(a: number, b: number, t: number) {
  let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI
  if (d < -Math.PI) d += Math.PI * 2
  return a + d * t
}

/** Geometry fingerprint — ignores congestion so city never rebuilds on traffic ticks */
function geometryKey(segments: SimSegment[]) {
  return segments
    .map((s) => {
      const c = s.geometry?.coordinates || []
      return `${s.id}:${c.map((p) => `${p[0].toFixed(5)},${p[1].toFixed(5)}`).join(';')}`
    })
    .join('|')
}

function densify(coords: number[][], stepWorld = 2.5): number[][] {
  if (coords.length < 2) return coords
  const out: number[][] = [coords[0]]
  for (let i = 0; i < coords.length - 1; i++) {
    const a = project(coords[i][0], coords[i][1])
    const b = project(coords[i + 1][0], coords[i + 1][1])
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    const n = Math.max(1, Math.ceil(len / stepWorld))
    for (let k = 1; k <= n; k++) {
      const f = k / n
      out.push([
        coords[i][0] + (coords[i + 1][0] - coords[i][0]) * f,
        coords[i][1] + (coords[i + 1][1] - coords[i][1]) * f,
      ])
    }
  }
  return out
}

function buildPath(coords: number[][]): PathData {
  const dense = densify(coords, 2.2)
  const points: PathData['points'] = []
  let dist = 0
  for (let i = 0; i < dense.length; i++) {
    const [x, z] = project(dense[i][0], dense[i][1])
    if (i > 0) {
      const prev = points[i - 1]
      dist += Math.hypot(x - prev.x, z - prev.z)
    }
    points.push({ x, z, dist })
  }
  return { points, length: Math.max(dist, 1) }
}

/** Sample by absolute distance along path — constant cruise feel */
function sampleAt(path: PathData, s: number, reverse: boolean) {
  const len = path.length
  let u = ((s % len) + len) % len
  if (reverse) u = len - u
  const pts = path.points
  if (pts.length < 2) return { x: pts[0]?.x ?? 0, z: pts[0]?.z ?? 0, yaw: 0 }

  let i = 0
  while (i < pts.length - 2 && pts[i + 1].dist < u) i += 1
  const a = pts[i]
  const b = pts[Math.min(i + 1, pts.length - 1)]
  const span = Math.max(1e-4, b.dist - a.dist)
  const f = Math.min(1, Math.max(0, (u - a.dist) / span))
  const x = a.x + (b.x - a.x) * f
  const z = a.z + (b.z - a.z) * f

  // Look ahead for smooth yaw across joints
  const look = Math.min(len - 0.01, u + 1.8)
  let j = i
  while (j < pts.length - 2 && pts[j + 1].dist < look) j += 1
  const la = pts[j]
  const lb = pts[Math.min(j + 1, pts.length - 1)]
  let yaw = Math.atan2(lb.x - la.x, lb.z - la.z)
  if (reverse) yaw += Math.PI
  return { x, z, yaw }
}

function laneOffset(yaw: number, lane: number, lanes = 4) {
  const nx = Math.cos(yaw)
  const nz = -Math.sin(yaw)
  const mid = (lanes - 1) / 2
  const spaced = (lane - mid) * LANE_WIDTH
  return { x: nx * spaced, z: nz * spaced }
}

/* ─── Textures (created once) ──────────────────────────────── */

function makeAsphalt() {
  if (typeof document === 'undefined') return null
  const c = document.createElement('canvas')
  c.width = c.height = 512
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#2a2e34'
  ctx.fillRect(0, 0, 512, 512)
  for (let i = 0; i < 16000; i++) {
    const g = 26 + ((Math.random() * 48) | 0)
    ctx.fillStyle = `rgba(${g},${g},${g + 3},${0.1 + Math.random() * 0.3})`
    ctx.fillRect(Math.random() * 512, Math.random() * 512, 1 + Math.random() * 2, 1)
  }
  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.repeat.set(32, 32)
  tex.anisotropy = 8
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

function makeFacade(seed: number) {
  if (typeof document === 'undefined') return null
  const rng = mulberry32(seed)
  const c = document.createElement('canvas')
  c.width = 128
  c.height = 512
  const ctx = c.getContext('2d')!
  const base = ['#c9b8a0', '#b8aea0', '#a89f93', '#d0c4b4', '#9e958a', '#beb2a3'][seed % 6]
  ctx.fillStyle = base
  ctx.fillRect(0, 0, 128, 512)
  ctx.fillStyle = 'rgba(0,0,0,0.05)'
  for (let y = 0; y < 512; y += 32) ctx.fillRect(0, y, 128, 2)
  for (let y = 14; y < 500; y += 22) {
    for (let x = 10; x < 120; x += 18) {
      const lit = rng() > 0.4
      ctx.fillStyle = lit ? `rgba(210,230,255,${0.5 + rng() * 0.45})` : '#2a3340'
      ctx.fillRect(x, y, 10, 12)
    }
  }
  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.repeat.set(1, 2)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

function useSharedMats() {
  return useMemo(() => {
    return {
      glass: new THREE.MeshPhysicalMaterial({
        color: '#0a1628',
        metalness: 0.15,
        roughness: 0.08,
        transmission: 0.45,
        thickness: 0.35,
        transparent: true,
        opacity: 0.88,
        envMapIntensity: 1.3,
      }),
      chrome: new THREE.MeshStandardMaterial({
        color: '#d4d4d8',
        metalness: 0.95,
        roughness: 0.18,
        envMapIntensity: 1.5,
      }),
      rubber: new THREE.MeshStandardMaterial({ color: '#111', metalness: 0.05, roughness: 0.92 }),
      rim: new THREE.MeshStandardMaterial({ color: '#9ca3af', metalness: 0.85, roughness: 0.28 }),
      light: new THREE.MeshStandardMaterial({
        color: '#fef9c3',
        emissive: '#fde68a',
        emissiveIntensity: 0.8,
        roughness: 0.3,
      }),
      tail: new THREE.MeshStandardMaterial({
        color: '#7f1d1d',
        emissive: '#dc2626',
        emissiveIntensity: 0.65,
        roughness: 0.35,
      }),
    }
  }, [])
}

type Mats = ReturnType<typeof useSharedMats>

function Wheel({
  position,
  rubber,
  rim,
}: {
  position: [number, number, number]
  rubber: THREE.Material
  rim: THREE.Material
}) {
  return (
    <group position={position} rotation={[0, 0, Math.PI / 2]}>
      <mesh castShadow material={rubber}>
        <cylinderGeometry args={[0.32, 0.32, 0.22, 14]} />
      </mesh>
      <mesh material={rim}>
        <cylinderGeometry args={[0.18, 0.18, 0.24, 10]} />
      </mesh>
    </group>
  )
}

function usePaint(color: string) {
  return useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color,
        metalness: 0.74,
        roughness: 0.27,
        envMapIntensity: 1.35,
      }),
    [color],
  )
}

function Sedan({ color, mats }: { color: string; mats: Mats }) {
  const paint = usePaint(color)
  return (
    <group>
      <mesh castShadow material={paint} position={[0, 0.42, 0]}>
        <boxGeometry args={[1.85, 0.55, 4.2]} />
      </mesh>
      <mesh castShadow material={paint} position={[0, 0.58, 1.15]} scale={[0.96, 0.35, 0.9]}>
        <boxGeometry args={[1.85, 0.4, 1.4]} />
      </mesh>
      <mesh castShadow material={paint} position={[0, 0.55, -1.35]} scale={[0.96, 0.32, 0.7]}>
        <boxGeometry args={[1.85, 0.35, 1.2]} />
      </mesh>
      <mesh castShadow material={paint} position={[0, 0.95, -0.15]}>
        <boxGeometry args={[1.65, 0.55, 2.1]} />
      </mesh>
      <mesh material={mats.glass} position={[0, 1.05, -0.15]}>
        <boxGeometry args={[1.55, 0.48, 1.95]} />
      </mesh>
      <mesh material={mats.glass} position={[0, 0.92, 0.85]} rotation={[-0.35, 0, 0]}>
        <boxGeometry args={[1.5, 0.42, 0.08]} />
      </mesh>
      <mesh material={mats.chrome} position={[0, 0.28, 2.12]}>
        <boxGeometry args={[1.75, 0.18, 0.12]} />
      </mesh>
      <mesh material={mats.chrome} position={[0, 0.28, -2.12]}>
        <boxGeometry args={[1.75, 0.18, 0.12]} />
      </mesh>
      <mesh material={mats.light} position={[-0.62, 0.48, 2.08]}>
        <boxGeometry args={[0.35, 0.16, 0.08]} />
      </mesh>
      <mesh material={mats.light} position={[0.62, 0.48, 2.08]}>
        <boxGeometry args={[0.35, 0.16, 0.08]} />
      </mesh>
      <mesh material={mats.tail} position={[-0.62, 0.5, -2.08]}>
        <boxGeometry args={[0.38, 0.14, 0.06]} />
      </mesh>
      <mesh material={mats.tail} position={[0.62, 0.5, -2.08]}>
        <boxGeometry args={[0.38, 0.14, 0.06]} />
      </mesh>
      <mesh position={[0, 0.38, -2.18]}>
        <boxGeometry args={[0.52, 0.2, 0.03]} />
        <meshStandardMaterial color="#f8fafc" />
      </mesh>
      <Wheel position={[-0.82, 0.32, 1.25]} rubber={mats.rubber} rim={mats.rim} />
      <Wheel position={[0.82, 0.32, 1.25]} rubber={mats.rubber} rim={mats.rim} />
      <Wheel position={[-0.82, 0.32, -1.25]} rubber={mats.rubber} rim={mats.rim} />
      <Wheel position={[0.82, 0.32, -1.25]} rubber={mats.rubber} rim={mats.rim} />
    </group>
  )
}

function Suv({ color, mats }: { color: string; mats: Mats }) {
  const paint = usePaint(color)
  return (
    <group>
      <mesh castShadow material={paint} position={[0, 0.55, 0]}>
        <boxGeometry args={[1.95, 0.85, 4.4]} />
      </mesh>
      <mesh castShadow material={paint} position={[0, 1.2, -0.1]}>
        <boxGeometry args={[1.8, 0.7, 2.6]} />
      </mesh>
      <mesh material={mats.glass} position={[0, 1.28, -0.1]}>
        <boxGeometry args={[1.7, 0.58, 2.45]} />
      </mesh>
      <mesh material={mats.chrome} position={[0, 0.32, 2.22]}>
        <boxGeometry args={[1.85, 0.2, 0.14]} />
      </mesh>
      <mesh material={mats.light} position={[-0.65, 0.55, 2.18]}>
        <boxGeometry args={[0.4, 0.18, 0.08]} />
      </mesh>
      <mesh material={mats.light} position={[0.65, 0.55, 2.18]}>
        <boxGeometry args={[0.4, 0.18, 0.08]} />
      </mesh>
      <mesh material={mats.tail} position={[-0.65, 0.7, -2.18]}>
        <boxGeometry args={[0.4, 0.2, 0.06]} />
      </mesh>
      <mesh material={mats.tail} position={[0.65, 0.7, -2.18]}>
        <boxGeometry args={[0.4, 0.2, 0.06]} />
      </mesh>
      <Wheel position={[-0.88, 0.36, 1.35]} rubber={mats.rubber} rim={mats.rim} />
      <Wheel position={[0.88, 0.36, 1.35]} rubber={mats.rubber} rim={mats.rim} />
      <Wheel position={[-0.88, 0.36, -1.35]} rubber={mats.rubber} rim={mats.rim} />
      <Wheel position={[0.88, 0.36, -1.35]} rubber={mats.rubber} rim={mats.rim} />
    </group>
  )
}

function Bajaj({ color, mats }: { color: string; mats: Mats }) {
  const paint = usePaint(color)
  return (
    <group>
      <mesh castShadow material={paint} position={[0, 0.7, -0.1]}>
        <boxGeometry args={[1.25, 1.15, 2.0]} />
      </mesh>
      <mesh material={mats.glass} position={[0, 1.0, 0.55]} rotation={[-0.2, 0, 0]}>
        <boxGeometry args={[1.1, 0.7, 0.06]} />
      </mesh>
      <Wheel position={[0, 0.35, 0.85]} rubber={mats.rubber} rim={mats.rim} />
      <Wheel position={[-0.55, 0.32, -0.7]} rubber={mats.rubber} rim={mats.rim} />
      <Wheel position={[0.55, 0.32, -0.7]} rubber={mats.rubber} rim={mats.rim} />
    </group>
  )
}

function Motorcycle({ color, mats }: { color: string; mats: Mats }) {
  const paint = usePaint(color)
  return (
    <group>
      <mesh castShadow material={paint} position={[0, 0.55, 0]}>
        <boxGeometry args={[0.42, 0.45, 1.6]} />
      </mesh>
      <mesh material={paint} position={[0, 0.85, -0.15]}>
        <boxGeometry args={[0.35, 0.35, 0.55]} />
      </mesh>
      <Wheel position={[0, 0.32, 0.65]} rubber={mats.rubber} rim={mats.rim} />
      <Wheel position={[0, 0.32, -0.65]} rubber={mats.rubber} rim={mats.rim} />
    </group>
  )
}

function Bus({ color, mats }: { color: string; mats: Mats }) {
  const paint = usePaint(color)
  return (
    <group>
      <mesh castShadow material={paint} position={[0, 1.15, 0]}>
        <boxGeometry args={[2.35, 2.1, 7.2]} />
      </mesh>
      <mesh material={mats.glass} position={[0, 1.55, 0]}>
        <boxGeometry args={[2.25, 0.9, 6.9]} />
      </mesh>
      <mesh material={mats.chrome} position={[0, 0.35, 3.65]}>
        <boxGeometry args={[2.2, 0.25, 0.15]} />
      </mesh>
      <mesh material={mats.light} position={[-0.8, 0.7, 3.62]}>
        <boxGeometry args={[0.45, 0.22, 0.08]} />
      </mesh>
      <mesh material={mats.light} position={[0.8, 0.7, 3.62]}>
        <boxGeometry args={[0.45, 0.22, 0.08]} />
      </mesh>
      <Wheel position={[-0.95, 0.4, 2.4]} rubber={mats.rubber} rim={mats.rim} />
      <Wheel position={[0.95, 0.4, 2.4]} rubber={mats.rubber} rim={mats.rim} />
      <Wheel position={[-0.95, 0.4, -2.4]} rubber={mats.rubber} rim={mats.rim} />
      <Wheel position={[0.95, 0.4, -2.4]} rubber={mats.rubber} rim={mats.rim} />
    </group>
  )
}

function Truck({ color, mats }: { color: string; mats: Mats }) {
  const paint = usePaint(color)
  const cargo = useMemo(
    () => new THREE.MeshStandardMaterial({ color: '#6b7280', metalness: 0.35, roughness: 0.65 }),
    [],
  )
  return (
    <group>
      <mesh castShadow material={paint} position={[0, 0.85, 1.6]}>
        <boxGeometry args={[2.2, 1.4, 2.4]} />
      </mesh>
      <mesh material={mats.glass} position={[0, 1.25, 2.2]}>
        <boxGeometry args={[2.0, 0.7, 0.08]} />
      </mesh>
      <mesh castShadow material={cargo} position={[0, 1.2, -1.5]}>
        <boxGeometry args={[2.3, 2.0, 4.0]} />
      </mesh>
      <Wheel position={[-0.95, 0.4, 1.8]} rubber={mats.rubber} rim={mats.rim} />
      <Wheel position={[0.95, 0.4, 1.8]} rubber={mats.rubber} rim={mats.rim} />
      <Wheel position={[-0.95, 0.4, -0.6]} rubber={mats.rubber} rim={mats.rim} />
      <Wheel position={[0.95, 0.4, -0.6]} rubber={mats.rubber} rim={mats.rim} />
      <Wheel position={[-0.95, 0.4, -2.4]} rubber={mats.rubber} rim={mats.rim} />
      <Wheel position={[0.95, 0.4, -2.4]} rubber={mats.rubber} rim={mats.rim} />
    </group>
  )
}

const VehicleMesh = memo(function VehicleMesh({
  category,
  color,
  mats,
}: {
  category: Agent['category']
  color: string
  mats: Mats
}) {
  if (category === 'suv') return <Suv color={color} mats={mats} />
  if (category === 'bajaj') return <Bajaj color={color} mats={mats} />
  if (category === 'motorcycle') return <Motorcycle color={color} mats={mats} />
  if (category === 'bus') return <Bus color={color} mats={mats} />
  if (category === 'truck') return <Truck color={color} mats={mats} />
  return <Sedan color={color} mats={mats} />
})

function lockSize(category: Agent['category']): [number, number, number] {
  if (category === 'bus') return [2.8, 2.6, 7.8]
  if (category === 'truck') return [2.7, 2.5, 6.8]
  if (category === 'suv') return [2.4, 2.1, 4.8]
  if (category === 'bajaj') return [1.7, 1.8, 2.6]
  if (category === 'motorcycle') return [1.0, 1.4, 2.0]
  return [2.3, 1.7, 4.6]
}

/* ─── Flat world (y = 0 plane only) ───────────────────────── */

const Ground = memo(function Ground({ theme = 'city' }: { theme?: 'city' | 'metadrive' }) {
  const asphalt = useMemo(() => makeAsphalt(), [])
  if (theme === 'metadrive') {
    // MetaDrive look: flat grass plane to the horizon — no city slab
    return (
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.02, 0]} receiveShadow>
        <planeGeometry args={[420, 420]} />
        <meshStandardMaterial color="#3f9b45" roughness={0.95} metalness={0.0} />
      </mesh>
    )
  }
  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.05, 0]} receiveShadow>
      <planeGeometry args={[280, 280]} />
      <meshStandardMaterial color="#353a42" map={asphalt ?? undefined} roughness={0.96} metalness={0.04} />
    </mesh>
  )
})

const FrozenRoads = memo(function FrozenRoads({ geoKey, segments }: { geoKey: string; segments: SimSegment[] }) {
  const pieces = useMemo(() => {
    void geoKey
    const out: Array<{
      key: string
      position: [number, number, number]
      length: number
      rotation: number
    }> = []
    for (const segment of segments) {
      const coords = segment.geometry?.coordinates || []
      for (let i = 0; i < coords.length - 1; i++) {
        const a = project(coords[i][0], coords[i][1])
        const b = project(coords[i + 1][0], coords[i + 1][1])
        const length = Math.hypot(b[0] - a[0], b[1] - a[1])
        if (length < 0.25) continue
        out.push({
          key: `${segment.id}-${i}`,
          position: [(a[0] + b[0]) / 2, 0.02, (a[1] + b[1]) / 2],
          length: Math.max(length, 0.4),
          rotation: Math.atan2(b[0] - a[0], b[1] - a[1]),
        })
      }
    }
    return out
  }, [geoKey, segments])

  const laneXs = [-3.6, -1.2, 1.2, 3.6]

  return (
    <group>
      {pieces.map((road) => (
        <group key={road.key} position={road.position} rotation={[0, road.rotation, 0]}>
          <mesh receiveShadow>
            <boxGeometry args={[ROAD_HALF * 2 + 0.5, 0.08, road.length]} />
            <meshStandardMaterial color="#1a1d22" roughness={0.94} metalness={0.06} />
          </mesh>
          <mesh position={[-ROAD_HALF - 0.18, 0.08, 0]}>
            <boxGeometry args={[0.3, 0.18, road.length]} />
            <meshStandardMaterial color="#9ca3af" roughness={0.8} />
          </mesh>
          <mesh position={[ROAD_HALF + 0.18, 0.08, 0]}>
            <boxGeometry args={[0.3, 0.18, road.length]} />
            <meshStandardMaterial color="#9ca3af" roughness={0.8} />
          </mesh>
          <mesh position={[-ROAD_HALF + 0.28, 0.055, 0]}>
            <boxGeometry args={[0.1, 0.012, road.length * 0.98]} />
            <meshStandardMaterial color="#f8fafc" />
          </mesh>
          <mesh position={[ROAD_HALF - 0.28, 0.055, 0]}>
            <boxGeometry args={[0.1, 0.012, road.length * 0.98]} />
            <meshStandardMaterial color="#f8fafc" />
          </mesh>
          {laneXs.slice(0, -1).map((_, idx) => {
            const mid = (laneXs[idx] + laneXs[idx + 1]) / 2
            const dashCount = Math.max(2, Math.floor(road.length / 2.4))
            return Array.from({ length: dashCount }, (__, d) => (
              <mesh key={`${idx}-${d}`} position={[mid, 0.055, -road.length / 2 + 1.2 + d * 2.4]}>
                <boxGeometry args={[0.09, 0.01, 1.1]} />
                <meshStandardMaterial color="#f1f5f9" />
              </mesh>
            ))
          })}
          <mesh position={[0, 0.052, 0]}>
            <boxGeometry args={[0.08, 0.008, road.length * 0.95]} />
            <meshStandardMaterial color="#facc15" />
          </mesh>
          {road.length > 10
            ? Array.from({ length: 9 }, (_, i) => (
                <mesh
                  key={`cw-${i}`}
                  position={[(i - 4) * 0.55, 0.056, road.length * 0.32]}
                  rotation={[-Math.PI / 2, 0, 0]}
                >
                  <planeGeometry args={[0.35, 2.2]} />
                  <meshStandardMaterial color="#f1f5f9" />
                </mesh>
              ))
            : null}
        </group>
      ))}
    </group>
  )
})

const FrozenCity = memo(function FrozenCity({ geoKey, segments }: { geoKey: string; segments: SimSegment[] }) {
  const facades = useMemo(() => [0, 1, 2, 3, 4, 5].map((s) => makeFacade(s + 11)), [])
  const boxes = useMemo(() => {
    void geoKey
    const items: Array<{
      x: number
      z: number
      w: number
      d: number
      h: number
      rot: number
      tex: number
    }> = []
    const rng = mulberry32(0x4d0ead15)
    for (const segment of segments) {
      const coords = segment.geometry?.coordinates || []
      for (let i = 0; i < coords.length - 1; i++) {
        const a = project(coords[i][0], coords[i][1])
        const b = project(coords[i + 1][0], coords[i + 1][1])
        const len = Math.hypot(b[0] - a[0], b[1] - a[1])
        const yaw = Math.atan2(b[0] - a[0], b[1] - a[1])
        const nx = Math.cos(yaw)
        const nz = -Math.sin(yaw)
        const count = Math.max(3, Math.floor(len / 2.4))
        for (let k = 0; k < count; k++) {
          const f = (k + 0.5) / count
          const cx = a[0] + (b[0] - a[0]) * f
          const cz = a[1] + (b[1] - a[1]) * f
          for (const side of [-1, 1] as const) {
            for (const row of [0, 1]) {
              const setback = ROAD_HALF + 2.4 + row * (4.0 + rng() * 1.2)
              items.push({
                x: cx + nx * setback * side,
                z: cz + nz * setback * side,
                w: 2.2 + rng() * 3.0,
                d: 2.0 + rng() * 3.2,
                h: 14 + rng() * 46 + (row === 0 ? 6 : 0),
                rot: yaw + (side > 0 ? 0 : Math.PI),
                tex: hash(`${segment.id}-${i}-${k}-${side}-${row}`) % 6,
              })
            }
          }
        }
      }
    }
    for (let i = 0; i < 18; i++) {
      const ang = (i / 18) * Math.PI * 2
      const r = 8 + (i % 4) * 3.5
      items.push({
        x: Math.cos(ang) * r,
        z: Math.sin(ang) * r,
        w: 2.5 + (i % 3),
        d: 2.5 + ((i + 1) % 3),
        h: 30 + (i % 7) * 8,
        rot: ang,
        tex: i % 6,
      })
    }
    return items.slice(0, 640)
  }, [geoKey, segments])

  const groups = useMemo(() => {
    const g: (typeof boxes)[] = [[], [], [], [], [], []]
    for (const b of boxes) g[b.tex]?.push(b)
    return g
  }, [boxes])

  return (
    <group>
      {groups.map((group, gi) => (
        <BuildingInstances key={`${geoKey}-${gi}`} items={group} map={facades[gi]} />
      ))}
    </group>
  )
})

function BuildingInstances({
  items,
  map,
}: {
  items: Array<{ x: number; z: number; w: number; d: number; h: number; rot: number }>
  map: THREE.Texture | null
}) {
  const ref = useRef<THREE.InstancedMesh>(null)

  useLayoutEffect(() => {
    if (!ref.current || !items.length) return
    const dummy = new THREE.Object3D()
    items.forEach((box, index) => {
      // Flat city: Y is height only — never tilt buildings
      dummy.position.set(box.x, box.h / 2, box.z)
      dummy.rotation.set(0, box.rot, 0)
      dummy.scale.set(box.w, box.h, box.d)
      dummy.updateMatrix()
      ref.current!.setMatrixAt(index, dummy.matrix)
    })
    ref.current.instanceMatrix.needsUpdate = true
    ref.current.computeBoundingSphere()
    ref.current.matrixAutoUpdate = false
  }, [items])

  if (!items.length) return null
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, items.length]} castShadow receiveShadow frustumCulled>
      <boxGeometry args={[1, 1, 1]} />
      <meshStandardMaterial
        color="#cbb79f"
        map={map ?? undefined}
        roughness={0.72}
        metalness={0.08}
        envMapIntensity={0.4}
      />
    </instancedMesh>
  )
}

/* ─── Agents (smooth cruise) ──────────────────────────────── */

function AgentEntity({
  agent,
  paths,
  camPos,
  mats,
  onSelect,
  alwaysHud = false,
}: {
  agent: MutableRefObject<Agent>
  paths: Map<string, PathData>
  camPos: MutableRefObject<THREE.Vector3>
  mats: Mats
  onSelect?: (agent: Agent) => void
  alwaysHud?: boolean
}) {
  const group = useRef<THREE.Group>(null)
  const visual = useRef({ x: 0, z: 0, yaw: 0, primed: false })
  const [showHud, setShowHud] = useState(alwaysHud)
  const hudTimer = useRef(0)
  const a0 = agent.current
  const border = lockColor(a0.taxStatus)
  const size = lockSize(a0.category)

  useFrame((_, dt) => {
    const a = agent.current
    const path = paths.get(a.segmentId)
    const g = group.current
    if (!path || !g) return

    const step = Math.min(dt, 0.05)
    // Motion advanced centrally in TrafficFleet (IDM) — here only sample + smooth
    const sample = sampleAt(path, a.s, a.reverse)
    const off = laneOffset(sample.yaw, a.lane, 4)
    const tx = sample.x + off.x
    const tz = sample.z + off.z

    a.yaw = lerpAngle(a.yaw || sample.yaw, sample.yaw, 1 - Math.exp(-YAW_SMOOTH * step))

    const v = visual.current
    if (!v.primed) {
      v.x = tx
      v.z = tz
      v.yaw = a.yaw
      v.primed = true
    } else {
      const k = 1 - Math.exp(-POS_SMOOTH * step)
      v.x += (tx - v.x) * k
      v.z += (tz - v.z) * k
      v.yaw = lerpAngle(v.yaw, a.yaw, k)
    }

    // Flat: y locked at 0 — never bob
    g.position.set(v.x, 0, v.z)
    g.rotation.set(0, v.yaw, 0)

    if (alwaysHud) {
      if (!showHud) setShowHud(true)
      return
    }
    hudTimer.current += step
    if (hudTimer.current > 0.2) {
      hudTimer.current = 0
      const dist = camPos.current.distanceToSquared(g.position)
      const near = dist < HUD_NEAR * HUD_NEAR
      if (near !== showHud) setShowHud(near)
    }
  })

  return (
    <group
      ref={group}
      onClick={(e) => {
        e.stopPropagation()
        onSelect?.(agent.current)
      }}
    >
      <VehicleMesh category={a0.category} color={a0.color} mats={mats} />
      <mesh position={[0, size[1] * 0.45, 0]}>
        <boxGeometry args={size} />
        <meshBasicMaterial color={border} wireframe transparent opacity={0.88} depthWrite={false} />
      </mesh>
      {showHud ? (
        <Html position={[0, size[1] + 0.3, 0]} center distanceFactor={alwaysHud ? 14 : 18} style={{ pointerEvents: 'none' }}>
          <div
            style={{
              minWidth: 92,
              padding: '4px 8px',
              border: `1.5px solid ${border}`,
              background: 'rgba(0,0,0,0.78)',
              fontFamily: 'ui-monospace, Menlo, monospace',
              borderRadius: 2,
            }}
          >
            <div style={{ color: '#fff', fontSize: 11, fontWeight: 700, letterSpacing: '0.12em' }}>{a0.plate}</div>
            <div style={{ color: border, fontSize: 8, fontWeight: 700, letterSpacing: '0.1em', marginTop: 1 }}>
              {a0.taxStatus === 'GREEN'
                ? 'TAX PAID'
                : a0.taxStatus === 'RED'
                  ? 'TAX DUE'
                  : a0.taxStatus === 'YELLOW'
                    ? 'REVIEW'
                    : a0.taxStatus === 'PINK'
                      ? 'FLAG'
                      : 'UNKNOWN'}
            </div>
          </div>
        </Html>
      ) : null}
    </group>
  )
}

function TrafficFleet({
  geoKey,
  segments,
  seedVehicles,
  kind,
  onSelect,
  scenario = 'city',
}: {
  geoKey: string
  segments: SimSegment[]
  seedVehicles: SimVehicle[]
  kind: string
  onSelect?: (vehicle: SimVehicle) => void
  scenario?: 'city' | 'demo'
}) {
  const mats = useSharedMats()
  const paths = useMemo(() => {
    void geoKey
    const map = new Map<string, PathData>()
    for (const segment of segments) {
      const coords = segment.geometry?.coordinates
      if (!coords?.length) continue
      map.set(segment.id, buildPath(coords))
    }
    return map
  }, [geoKey, segments])

  const agents = useMemo(() => {
    const ids = [...paths.keys()]
    if (!ids.length) return [] as Agent[]
    const rng = mulberry32(0x51c0ead)
    const list: Agent[] = []
    const cats: Agent['category'][] = [
      'car',
      'car',
      'suv',
      'car',
      'bajaj',
      'motorcycle',
      'bus',
      'truck',
      'suv',
      'car',
      'bajaj',
      'car',
    ]
    const taxPool: Agent['taxStatus'][] = ['GREEN', 'GREEN', 'RED', 'GREEN', 'YELLOW', 'PINK', 'GRAY', 'RED']

    const seedCap = scenario === 'demo' ? 3 : 12
    const seeds = seedVehicles.slice(0, seedCap)
    seeds.forEach((v, index) => {
      const segmentId = ids[index % ids.length]
      const path = paths.get(segmentId)!
      const cat = (
        ['car', 'suv', 'bajaj', 'motorcycle', 'bus', 'truck'].includes(v.category) ? v.category : 'car'
      ) as Agent['category']
      // Demo: three cars, spaced on the corridor, tax from registry only (GREEN/RED)
      const demoLane = scenario === 'demo' ? index % 2 : (index + (rng() > 0.5 ? 0 : 2)) % 4
      list.push({
        id: `det-${v.id}`,
        plate: String(v.plate || PLATES[index % PLATES.length]),
        category: scenario === 'demo' ? (cat === 'truck' || cat === 'bus' ? cat : 'car') : cat,
        taxStatus: (v.taxStatus === 'GREEN' || v.taxStatus === 'RED'
          ? v.taxStatus
          : taxPool[index % taxPool.length]) as Agent['taxStatus'],
        source: (v.source === 'live' || v.source === 'recorded' ? v.source : 'simulated') as Agent['source'],
        segmentId,
        s: scenario === 'demo' ? (path.length * (0.12 + index * 0.28)) % path.length : rng() * path.length,
        speed: scenario === 'demo' ? 7 + index * 1.2 : 6 + rng() * 8,
        targetSpeed: scenario === 'demo' ? 11 + index : 10 + rng() * 6,
        lane: demoLane,
        color: BODY_COLORS[index % BODY_COLORS.length],
        reverse: scenario === 'demo' ? false : rng() > 0.55,
        yaw: 0,
      })
    })

    if (scenario !== 'demo') {
      while (list.length < FLEET_SIZE) {
        const i = list.length
        const segmentId = ids[i % ids.length]
        const path = paths.get(segmentId)!
        const spd = 5.5 + rng() * 9
        list.push({
          id: `sim-${i}`,
          plate: PLATES[i % PLATES.length],
          category: cats[i % cats.length],
          taxStatus: taxPool[i % taxPool.length],
          source: 'simulated',
          segmentId,
          s: rng() * path.length,
          speed: spd,
          targetSpeed: 9 + rng() * 7,
          lane: i % 4,
          color: BODY_COLORS[hash(String(i)) % BODY_COLORS.length],
          reverse: rng() > 0.5,
          yaw: 0,
        })
      }
    }
    return list
    // Seed once per geometry — do not rebuild fleet when detections flicker
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paths, scenario])

  const agentRefs = useRef<Map<string, MutableRefObject<Agent>>>(new Map())
  useEffect(() => {
    const map = agentRefs.current
    for (const a of agents) {
      const existing = map.get(a.id)
      if (existing) {
        // Keep live s/yaw — only sync static fields
        existing.current.plate = a.plate
        existing.current.taxStatus = a.taxStatus
        existing.current.color = a.color
        existing.current.category = a.category
      } else map.set(a.id, { current: { ...a } })
    }
  }, [agents])

  const camPos = useRef(new THREE.Vector3())
  const { camera } = useThree()
  useFrame((_, dt) => {
    camPos.current.copy(camera.position)
    const step = Math.min(dt, 0.05)
    // IDM per (segment, lane, direction) — prevents pile-ups
    const buckets = new Map<string, MutableRefObject<Agent>[]>()
    for (const a of agents) {
      const ref = agentRefs.current.get(a.id)
      if (!ref) continue
      const key = `${ref.current.segmentId}|${ref.current.lane}|${ref.current.reverse ? 1 : 0}`
      let list = buckets.get(key)
      if (!list) {
        list = []
        buckets.set(key, list)
      }
      list.push(ref)
    }
    for (const [, list] of buckets) {
      const path = paths.get(list[0].current.segmentId)
      if (!path) continue
      list.sort((x, y) => x.current.s - y.current.s)
      for (let i = 0; i < list.length; i++) {
        const cur = list[i].current
        const lead = list[(i + 1) % list.length].current
        let gap =
          i + 1 < list.length ? lead.s - cur.s - 5 : path.length - cur.s + lead.s - 5
        if (list.length === 1) gap = 40
        const acc = idmAccel(cur.speed, lead.speed, gap, cur.targetSpeed)
        cur.speed = Math.max(0, cur.speed + acc * step)
        cur.s += cur.speed * step
        if (cur.s > path.length) cur.s -= path.length
        if (cur.s < 0) cur.s += path.length
      }
    }
  })

  const visible = agents.filter(
    (a) => kind === 'all' || a.category === kind || (kind === 'car' && a.category === 'suv'),
  )

  return (
    <group>
      {visible.map((a) => {
        const ref = agentRefs.current.get(a.id)
        if (!ref) return null
        return (
          <AgentEntity
            key={a.id}
            agent={ref}
            paths={paths}
            camPos={camPos}
            mats={mats}
            alwaysHud={scenario === 'demo'}
            onSelect={(agent) =>
              onSelect?.({
                id: agent.id,
                plate: agent.plate,
                category: agent.category,
                taxStatus:
                  agent.taxStatus === 'YELLOW' || agent.taxStatus === 'PINK' ? 'GRAY' : agent.taxStatus,
                coordinates: [ORIGIN[0], ORIGIN[1]],
                source: agent.source,
              })
            }
          />
        )
      })}
    </group>
  )
}

function CameraRig({
  mode,
  cameraId,
  cameras,
  segments,
}: {
  mode: 'orbit' | 'cctv'
  cameraId: string | null
  cameras: SimCamera[]
  segments: SimSegment[]
}) {
  const { camera } = useThree()
  const controls = useRef<any>(null)
  const target = useRef(new THREE.Vector3(0, 0, 0))
  const desire = useRef(new THREE.Vector3(16, 18, 26))
  const flying = useRef(false)
  const flyT = useRef(0)

  useEffect(() => {
    if (mode !== 'cctv' || !cameraId) {
      flying.current = false
      if (controls.current) controls.current.enabled = true
      return
    }
    const cam = cameras.find((c) => c.id === cameraId)
    if (!cam?.coordinates?.length) return
    const [x, z] = project(cam.coordinates[0], cam.coordinates[1])
    let yaw = 0.35
    let best = Infinity
    for (const segment of segments) {
      const coords = segment.geometry?.coordinates || []
      for (let i = 0; i < coords.length - 1; i++) {
        const a = project(coords[i][0], coords[i][1])
        const b = project(coords[i + 1][0], coords[i + 1][1])
        const d = Math.hypot((a[0] + b[0]) / 2 - x, (a[1] + b[1]) / 2 - z)
        if (d < best) {
          best = d
          yaw = Math.atan2(b[0] - a[0], b[1] - a[1])
        }
      }
    }
    // Street-level CCTV — flat pitch, no slope
    desire.current.set(x - Math.sin(yaw) * 10, 4.8, z - Math.cos(yaw) * 10)
    target.current.set(x + Math.sin(yaw) * 20, 0.8, z + Math.cos(yaw) * 20)
    flying.current = true
    flyT.current = 0
    if (controls.current) controls.current.enabled = false
  }, [mode, cameraId, cameras, segments])

  useFrame((_, dt) => {
    if (mode !== 'cctv' || !flying.current) {
      if (controls.current && mode === 'orbit') controls.current.enabled = true
      return
    }
    flyT.current += dt
    const k = 1 - Math.exp(-dt * 3.5)
    camera.position.lerp(desire.current, k)
    camera.lookAt(target.current)
    if (controls.current) controls.current.target.copy(target.current)
    // Stop fighting after settle — kill shake
    if (flyT.current > 1.4 && camera.position.distanceTo(desire.current) < 0.15) {
      camera.position.copy(desire.current)
      camera.lookAt(target.current)
      flying.current = false
    }
  })

  return (
    <OrbitControls
      ref={controls}
      makeDefault
      maxPolarAngle={Math.PI / 2.05}
      minPolarAngle={0.15}
      minDistance={6}
      maxDistance={100}
      enablePan={mode === 'orbit'}
      enableDamping
      dampingFactor={0.08}
      target={[0, 0, 0]}
    />
  )
}

function SceneContent({
  segments,
  cameras,
  vehicles,
  kind,
  cameraId,
  viewMode,
  onSelect,
  scenario = 'city',
}: {
  segments: SimSegment[]
  cameras: SimCamera[]
  vehicles: SimVehicle[]
  kind: string
  cameraId: string | null
  viewMode: 'orbit' | 'cctv'
  onSelect?: (vehicle: SimVehicle) => void
  scenario?: 'city' | 'demo'
}) {
  const geoKey = useMemo(() => geometryKey(segments), [segments])

  const metadrive = scenario === 'demo'

  return (
    <>
      <color attach="background" args={[metadrive ? '#7ec8ff' : '#8fa4b8']} />
      <fog attach="fog" args={[metadrive ? '#9fd0ff' : '#a8b8c8', metadrive ? 80 : 60, metadrive ? 220 : 165]} />
      <Sky
        sunPosition={metadrive ? [40, 30, 10] : [55, 24, 28]}
        turbidity={metadrive ? 2.5 : 5}
        rayleigh={metadrive ? 1.2 : 0.85}
        mieCoefficient={metadrive ? 0.004 : 0.008}
      />
      {!metadrive ? <Environment preset="city" environmentIntensity={0.5} /> : null}
      <ambientLight intensity={metadrive ? 0.85 : 0.65} />
      <hemisphereLight args={metadrive ? ['#dff0ff', '#3f9b45', 0.7] : ['#e8eef5', '#5a6570', 0.5]} />
      <directionalLight
        castShadow
        position={[45, 52, 26]}
        intensity={metadrive ? 1.7 : 1.45}
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        shadow-camera-far={120}
        shadow-camera-left={-55}
        shadow-camera-right={55}
        shadow-camera-top={55}
        shadow-camera-bottom={-55}
        shadow-bias={-0.00015}
      />
      <directionalLight position={[-25, 18, -18]} intensity={0.3} color="#b8c5d6" />

      <Ground theme={metadrive ? 'metadrive' : 'city'} />
      <FrozenRoads geoKey={geoKey} segments={segments} />
      {/* MetaDrive aesthetic: open plains — never draw city buildings */}
      {!metadrive ? <FrozenCity geoKey={geoKey} segments={segments} /> : null}

      {!metadrive
        ? cameras.map((cam) => {
            if (!cam.coordinates?.length) return null
            const [x, z] = project(cam.coordinates[0], cam.coordinates[1])
            const active = cameraId === cam.id
            return (
              <group key={cam.id} position={[x, 0, z]}>
                <mesh position={[0, 2.4, 0]} castShadow>
                  <cylinderGeometry args={[0.07, 0.1, 4.8, 8]} />
                  <meshStandardMaterial color="#374151" metalness={0.4} roughness={0.5} />
                </mesh>
                <mesh position={[0, 4.85, 0.25]}>
                  <boxGeometry args={[0.4, 0.28, 0.5]} />
                  <meshStandardMaterial
                    color={active ? '#16a34a' : '#111827'}
                    emissive={active ? '#22c55e' : '#000'}
                    emissiveIntensity={active ? 0.75 : 0}
                  />
                </mesh>
              </group>
            )
          })
        : null}

      <TrafficFleet
        geoKey={geoKey}
        segments={segments}
        seedVehicles={vehicles}
        kind={kind}
        onSelect={onSelect}
        scenario={scenario}
      />
      <CameraRig mode={viewMode} cameraId={cameraId} cameras={cameras} segments={segments} />
    </>
  )
}

export default function TrafficSim({
  segments,
  cameras = [],
  vehicles = [],
  kind = 'all',
  cameraId = null,
  viewMode = 'orbit',
  onSelect,
  scenario = 'city',
}: {
  segments: SimSegment[]
  cameras?: SimCamera[]
  vehicles?: SimVehicle[]
  kind?: string
  cameraId?: string | null
  viewMode?: 'orbit' | 'cctv'
  onSelect?: (vehicle: SimVehicle) => void
  scenario?: 'city' | 'demo'
}) {
  const [webgl] = useState(() => {
    if (typeof document === 'undefined') return true
    try {
      const canvas = document.createElement('canvas')
      return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'))
    } catch {
      return false
    }
  })

  if (!webgl) {
    return (
      <div className="flex h-full items-center justify-center bg-[#0b1220] text-sm text-white/60">
        WebGL unavailable — switch to 2D map
      </div>
    )
  }

  return (
    <Canvas
      shadows
      camera={{ position: [16, 18, 26], fov: 40, near: 0.2, far: 280 }}
      dpr={[1, 1.5]}
      gl={{
        antialias: true,
        powerPreference: 'high-performance',
        toneMapping: THREE.ACESFilmicToneMapping,
        toneMappingExposure: 1.02,
      }}
      onCreated={({ gl }) => {
        gl.shadowMap.type = THREE.PCFSoftShadowMap
      }}
      frameloop="always"
    >
      <SceneContent
        segments={segments}
        cameras={cameras}
        vehicles={vehicles}
        kind={kind}
        cameraId={cameraId}
        viewMode={viewMode}
        onSelect={onSelect}
        scenario={scenario}
      />
    </Canvas>
  )
}
