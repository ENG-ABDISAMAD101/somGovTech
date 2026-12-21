import { copyFileSync, existsSync } from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const env = path.join(root, '.env')
const example = path.join(root, '.env.example')
if (!existsSync(env)) copyFileSync(example, env)

const api = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000'
const health = await fetch(`${api}/health`)
if (!health.ok) throw new Error(`API health failed: ${health.status}`)
const login = await fetch(`${api}/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'super@somgov.so', password: 'Mogadishu#Demo1' }),
})
if (!login.ok) throw new Error(`Login failed: ${await login.text()}`)
const { accessToken } = await login.json()
const demo = await fetch(`${api}/demo/run`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${accessToken}` },
})
if (!demo.ok) throw new Error(`Demo failed: ${await demo.text()}`)
const body = await demo.json()
console.log(`Smoke OK · ${body.steps.length} connected demo steps`)
