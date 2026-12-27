import { buildApp } from './app'
import { loadRootEnv } from './http'

loadRootEnv({ overrideCv: true })

const app = await buildApp()
const port = Number(process.env.PORT || 4000)
await app.listen({ port, host: '0.0.0.0' })
app.log.info({ port, ...app.runtime }, 'SOMGOV API listening')
// The synthetic traffic simulator and WhatsApp startup are archived (archive/traffic-simulation, archive/whatsapp).
