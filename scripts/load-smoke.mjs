const api = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000'
const started = Date.now()
const requests = Array.from({ length: 40 }, () => fetch(`${api}/health`))
const results = await Promise.all(requests)
const ok = results.every((response) => response.ok)
const ms = Date.now() - started
if (!ok) throw new Error('Load smoke failed')
console.log(`Load smoke OK · 40 health requests (public traffic feed archived) in ${ms}ms`)
