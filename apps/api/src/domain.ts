import type { Db } from 'mongodb'
import {
  deriveLicenseStatus,
  deriveTaxStatus,
  hasPermission,
  normalizePlate,
  summarizeTax,
  type AuthUser,
  type LicenseStatus,
  type TaxStatus,
} from '@somgov/shared'

export async function rollupTax(db: Db, vehicleId: string) {
  const assessments = await db.collection('taxAssessments').find({ vehicleId }).toArray()
  const payments = await db.collection('taxPayments').find({ vehicleId }).sort({ paidAt: -1 }).toArray()
  const rows = assessments.map((assessment) => {
    const related = payments.filter((payment) => payment.assessmentId === assessment._id)
    const amountPaid = related.reduce((sum, payment) => sum + Number(payment.amount), 0)
    const verifiedAmount = related
      .filter((payment) => payment.verified)
      .reduce((sum, payment) => sum + Number(payment.amount), 0)
    return { assessment, payments: related, amountPaid, verifiedAmount }
  })
  const taxStatus: TaxStatus = deriveTaxStatus(
    rows.map((row) => ({
      amount: Number(row.assessment.amount),
      amountPaid: row.amountPaid,
      verifiedAmount: row.verifiedAmount,
    })),
  )
  return { assessments, payments, rows, taxStatus }
}

export async function currentLicense(db: Db, vehicleId: string, now = new Date()) {
  const licenses = await db
    .collection('vehicleLicenses')
    .find({ vehicleId })
    .sort({ expiresAt: -1 })
    .toArray()
  const current = licenses[0] ?? null
  const licenseStatus: LicenseStatus = deriveLicenseStatus(
    current ? { status: current.status, expiresAt: current.expiresAt } : null,
    now,
  )
  return { licenses, current, licenseStatus }
}

const LIVE_REGISTRY_TTL_MS = 45_000
const liveRegistryCache = new Map<string, { at: number; body: Record<string, unknown> | null }>()

/** Drop cached ANPR lookups so newly registered / patched vehicles are visible immediately. */
export function invalidateLiveRegistryCache(plates?: string[]) {
  if (!plates?.length) {
    liveRegistryCache.clear()
    return
  }
  for (const raw of plates) {
    const key = normalizePlate(raw)
    if (key) liveRegistryCache.delete(key)
  }
}

/** Live ANPR HUD — plate + tax in one batch (no full vehicle dossier). */
export async function presentVehiclesLive(
  db: Db,
  plates: string[],
  user: AuthUser,
): Promise<Map<string, Record<string, unknown>>> {
  const normalized = [...new Set(plates.map((p) => normalizePlate(p)).filter((p) => p.length >= 4))]
  const out = new Map<string, Record<string, unknown>>()
  if (!normalized.length) return out

  const now = Date.now()
  const missing: string[] = []
  for (const key of normalized) {
    const hit = liveRegistryCache.get(key)
    if (hit && now - hit.at < LIVE_REGISTRY_TTL_MS) {
      if (hit.body) out.set(key, hit.body)
      continue
    }
    missing.push(key)
  }
  if (!missing.length) return out

  const vehicles = await db
    .collection('vehicles')
    .find({ 'plate.normalized': { $in: missing } })
    .toArray()

  const foundKeys = new Set<string>()
  if (vehicles.length) {
    const vehicleIds = vehicles.map((v) => v._id)
    const ownerIds = vehicles.map((v) => v.ownerId).filter(Boolean)
    const [assessments, payments, owners] = await Promise.all([
      db.collection('taxAssessments').find({ vehicleId: { $in: vehicleIds } }).toArray(),
      db.collection('taxPayments').find({ vehicleId: { $in: vehicleIds } }).toArray(),
      ownerIds.length
        ? db.collection('vehicleOwners').find({ _id: { $in: ownerIds } }).toArray()
        : Promise.resolve([] as Record<string, any>[]),
    ])

    const ownersById = new Map(owners.map((o) => [String(o._id), o]))

    for (const vehicle of vehicles) {
      const relatedAssessments = assessments.filter((a) => a.vehicleId === vehicle._id)
      const relatedPayments = payments.filter((p) => p.vehicleId === vehicle._id)
      const rows = relatedAssessments.map((assessment) => {
        const pay = relatedPayments.filter((payment) => payment.assessmentId === assessment._id)
        const amountPaid = pay.reduce((sum, payment) => sum + Number(payment.amount), 0)
        const verifiedAmount = pay
          .filter((payment) => payment.verified)
          .reduce((sum, payment) => sum + Number(payment.amount), 0)
        return {
          id: String(assessment._id),
          dueAt: assessment.dueAt as string | undefined,
          amount: Number(assessment.amount),
          amountPaid,
          verifiedAmount,
        }
      })
      const taxStatus: TaxStatus = deriveTaxStatus(rows)
      const taxSummary = summarizeTax(rows)
      const owner = vehicle.ownerId ? ownersById.get(String(vehicle.ownerId)) : null
      const key = normalizePlate(String(vehicle.plate?.normalized || vehicle.plate?.raw || ''))
      const body: Record<string, unknown> = {
        id: vehicle._id,
        plate: vehicle.plate,
        category: vehicle.category,
        color: vehicle.color ?? null,
        district: vehicle.district,
        status: vehicle.status,
        taxStatus,
        taxSummary,
        hasImage: Boolean(vehicle.imageKey),
      }
      if (hasPermission(user.role, 'owner:read') && owner) {
        body.owner = {
          id: owner._id,
          name: owner.name,
          phone: owner.phone ?? null,
        }
      }
      if (key) {
        foundKeys.add(key)
        out.set(key, body)
        liveRegistryCache.set(key, { at: now, body })
      }
    }
  }

  // Negative-cache misses so spam scans don't re-query Atlas every frame
  for (const key of missing) {
    if (!foundKeys.has(key) && !out.has(key)) {
      liveRegistryCache.set(key, { at: now, body: null })
    }
  }
  return out
}

export async function presentVehicle(db: Db, vehicle: Record<string, any>, user: AuthUser) {
  const owner = vehicle.ownerId
    ? await db.collection('vehicleOwners').findOne({ _id: vehicle.ownerId })
    : null
  const tax = await rollupTax(db, vehicle._id)
  const license = await currentLicense(db, vehicle._id)
  const inspections = await db.collection('inspections').find({ vehicleId: vehicle._id }).toArray()
  const body: Record<string, unknown> = {
    id: vehicle._id,
    plate: vehicle.plate,
    category: vehicle.category,
    district: vehicle.district,
    status: vehicle.status,
    recordStatus: vehicle.recordStatus,
    investigation: vehicle.investigation ?? null,
    registrationHistory: vehicle.registrationHistory ?? [],
    source: vehicle.source,
    color: vehicle.color ?? null,
    taxStatus: tax.taxStatus,
    taxSummary: summarizeTax(
      tax.rows.map((row) => ({ id: String(row.assessment._id), dueAt: row.assessment.dueAt as string | undefined, amount: Number(row.assessment.amount), amountPaid: row.amountPaid, verifiedAmount: row.verifiedAmount })),
    ),
    licenseStatus: license.licenseStatus,
    hasImage: Boolean(vehicle.imageKey),
    createdAt: vehicle.createdAt,
    updatedAt: vehicle.updatedAt,
  }
  if (hasPermission(user.role, 'owner:read') && owner) {
    body.owner = {
      id: owner._id,
      name: owner.name,
      phone: owner.phone ?? null,
      district: owner.district ?? null,
    }
    if (user.role === 'SUPER_ADMIN') body.demoVerificationCode = owner.verificationCode ?? null
  }
  if (hasPermission(user.role, 'tax:read')) {
    body.assessments = tax.rows.map((row) => ({
      id: row.assessment._id,
      amount: row.assessment.amount,
      dueAt: row.assessment.dueAt,
      period: row.assessment.period,
      amountPaid: row.amountPaid,
      verifiedAmount: row.verifiedAmount,
      source: row.assessment.source,
    }))
    body.payments = tax.payments.map((payment) => ({
      id: payment._id,
      assessmentId: payment.assessmentId,
      amount: payment.amount,
      method: payment.method,
      reference: payment.reference ?? null,
      verified: payment.verified,
      paidAt: payment.paidAt,
      source: payment.source,
    }))
  }
  if (hasPermission(user.role, 'license:read')) {
    body.licenses = license.licenses.map((item) => ({
      id: item._id,
      licenseNumber: item.licenseNumber,
      issuedAt: item.issuedAt,
      expiresAt: item.expiresAt,
      status: item.status,
      source: item.source,
    }))
  }
  if (hasPermission(user.role, 'inspection:write') || hasPermission(user.role, 'vehicle:write')) {
    body.inspections = inspections.map((item) => ({
      id: item._id,
      checkpointId: item.checkpointId,
      result: item.result,
      notes: item.notes ?? '',
      at: item.at,
    }))
  }
  return body
}
