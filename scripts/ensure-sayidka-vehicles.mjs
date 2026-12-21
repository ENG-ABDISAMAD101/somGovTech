/** Ensure AI-5370 (RED) and M7A937 (GREEN) exist for Sayidka OCR verification. */
const API = process.env.SOMGOV_API_URL || 'http://localhost:4000'

async function login() {
  const res = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@somgov.so', password: 'Mogadishu#Demo1' }),
  })
  const body = await res.json()
  const token = body.accessToken || body.tokens?.accessToken
  if (!token) throw new Error(JSON.stringify(body))
  return token
}

async function ensure(token, { plate, category, taxStatus, ownerName }) {
  const h = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  const list = (await (await fetch(`${API}/vehicles?plate=${encodeURIComponent(plate)}`, { headers: h })).json())
    .vehicles
  let id = list?.[0]?.id
  if (!id) {
    const created = await (
      await fetch(`${API}/vehicles`, {
        method: 'POST',
        headers: h,
        body: JSON.stringify({
          plate,
          category,
          district: 'Hamar Weyne',
          owner: { name: ownerName, phone: '+252619078926', district: 'Hamar Weyne' },
          source: 'simulated',
        }),
      })
    ).json()
    id = created.id || created.vehicle?.id
    if (!id) throw new Error(`create ${plate}: ${JSON.stringify(created)}`)
    console.log('created', plate, id)
  } else {
    console.log('exists', plate, id)
  }
  const patched = await (
    await fetch(`${API}/vehicles/${id}`, {
      method: 'PATCH',
      headers: h,
      body: JSON.stringify({ taxStatus }),
    })
  ).json()
  console.log('tax', plate, patched.taxStatus || patched.vehicle?.taxStatus || taxStatus)
}

async function main() {
  const token = await login()
  await ensure(token, {
    plate: 'AI-5370',
    category: 'car',
    taxStatus: 'RED',
    ownerName: 'abdirizak mohamed abdulle',
  })
  await ensure(token, {
    plate: 'M7A937',
    category: 'bajaj',
    taxStatus: 'GREEN',
    ownerName: 'JAAMAC Nuur',
  })
  // Verify tax-lookup
  const h = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  const tax = await (
    await fetch(`${API}/vision/tax-lookup`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ plates: ['A15370', 'AI-5370', 'M7A937', 'TMGR801'] }),
    })
  ).json()
  for (const r of tax.results || []) {
    console.log('lookup', r.ocrPlate, '→', r.found, r.plate, r.taxStatus, r.overlayColor, r.matchMethod)
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
