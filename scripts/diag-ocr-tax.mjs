const API = process.env.SOMGOV_API_URL || 'http://localhost:4000'

async function login() {
  const res = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@somgov.so', password: 'Mogadishu#Demo1' }),
  })
  const body = await res.json()
  const token = body.accessToken || body.tokens?.accessToken || body.access
  if (!token) throw new Error(`login failed: ${JSON.stringify(body)}`)
  return token
}

async function main() {
  const token = await login()
  const h = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }

  const scenes = (await (await fetch(`${API}/vision/scenes?ready=1`, { headers: h })).json()).scenes
  console.log(
    'scenes',
    scenes.map((s) => ({
      id: s.id,
      name: s.name,
      vehicles: s.totalVehicles,
      plates: s.recognizedPlates,
    })),
  )
  const scene = scenes.find((s) => /sayid/i.test(s.name)) || scenes[0]
  if (!scene) throw new Error('no ready scene')
  console.log('using', scene.id, scene.name)

  const tracksBody = await (await fetch(`${API}/vision/scenes/${scene.id}/tracks`, { headers: h })).json()
  const tracks = tracksBody.tracks?.tracks || []
  const withPlate = tracks.filter((t) => t.plate)
  console.log(`tracks=${tracks.length} withPlate=${withPlate.length}`)
  for (const t of withPlate.slice(0, 20)) {
    console.log({
      track_id: t.track_id,
      class: t.class,
      plate: t.plate,
      conf: t.plate_confidence,
      votes: t.plate_votes,
      cands: t.ocr_candidates,
      tax_status: t.tax_status,
    })
  }

  const vehicles = (await (await fetch(`${API}/vehicles`, { headers: h })).json()).vehicles || []
  console.log(
    'registry',
    vehicles.map((v) => ({
      id: v.id,
      plate: v.plate?.normalized || v.plate?.raw,
      tax: v.taxStatus,
      type: v.type || v.vehicleType,
      owner: v.ownerName || v.owner?.name,
    })),
  )

  const queries = [
    ...withPlate.map((t) => t.plate),
    'AI-5370',
    'AI5370',
    'A15370',
    'A 15370',
    'M7A937',
    'M7A 937',
  ].filter(Boolean)

  const tax = await (
    await fetch(`${API}/vision/tax-lookup`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ plates: [...new Set(queries)] }),
    })
  ).json()
  console.log('tax-lookup')
  for (const r of tax.results || []) {
    console.log(r)
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
