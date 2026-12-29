import path from 'node:path'
import { buildApp } from './app'
import { loadRootEnv, repoRoot } from './http'
import { startSimulator } from './mobility'
import { connectWhatsApp } from './whatsapp'

loadRootEnv({ overrideCv: true })

const app = await buildApp()
const port = Number(process.env.PORT || 4000)
await app.listen({ port, host: '0.0.0.0' })
app.log.info({ port, ...app.runtime }, 'SOMGOV API listening')
if (process.env.TRAFFIC_SIMULATOR !== 'false') startSimulator(app)
if (process.env.WHATSAPP_ENABLED === 'true') {
  await connectWhatsApp(app.bus, path.join(repoRoot(), 'data', 'whatsapp-session'))
}
