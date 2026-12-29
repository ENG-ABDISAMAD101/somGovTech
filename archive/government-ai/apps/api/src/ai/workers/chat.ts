import type { Db } from 'mongodb'
import type { EventBus } from '../../bus'
import { handleInbound } from '../../knowledge'
import { bullConnection, moveToDlq, QUEUE_WHATSAPP, Worker, type WhatsAppJob } from './queues'

export async function startWhatsAppWorker(db: Db, bus: EventBus) {
  const conn = bullConnection()
  if (!conn || process.env.AI_WORKERS_ENABLED === 'false') return null
  const worker = new Worker<WhatsAppJob>(
    QUEUE_WHATSAPP,
    async (job) => {
      const result = await handleInbound(db, bus, {
        from: job.data.from,
        body: job.data.body,
        channel: 'whatsapp',
        transcript: job.data.transcript,
        ip: job.data.ip,
      })
      if (result.reply && process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID) {
        await fetch(`https://graph.facebook.com/v20.0/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: job.data.from,
            type: 'text',
            text: { body: result.reply },
          }),
        })
      }
      return result
    },
    { connection: conn, concurrency: Number(process.env.AI_CHAT_CONCURRENCY || 4) },
  )
  worker.on('failed', async (job, err) => {
    if (job) await moveToDlq(QUEUE_WHATSAPP, job, err)
  })
  return worker
}
