import { z } from 'zod'
import { DISTRICTS, REVIEW_DECISIONS, VEHICLE_CATEGORIES } from './constants'
import { ROLES } from './rbac'

function asEnum<T extends string>(values: readonly T[]) {
  return values as unknown as [T, ...T[]]
}

/** Freeform plate — always stored uppercase, no format gate. */
export const plateSchema = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .transform((value) => value.toUpperCase())

export const sourceSchema = z.enum(['simulated', 'recorded', 'live'])
export const roleSchema = z.enum(asEnum(ROLES))
export const categorySchema = z.enum(asEnum(VEHICLE_CATEGORIES))
export const districtSchema = z.enum(asEnum(DISTRICTS))

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(128),
})

export const mfaSchema = z.object({
  mfaToken: z.string().min(10),
  code: z.string().regex(/^\d{6}$/),
})

export const userCreateSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().email(),
  password: z.string().min(8).max(128),
  role: roleSchema,
  districts: z.array(districtSchema).default([]),
  checkpointIds: z.array(z.string()).default([]),
  ministryIds: z.array(z.string()).default([]),
})

export const userPatchSchema = userCreateSchema.partial().omit({ password: true }).extend({
  password: z.string().min(8).max(128).optional(),
  disabled: z.boolean().optional(),
})

export const ownerSchema = z.object({
  name: z.string().trim().min(2).max(120),
  phone: z
    .string()
    .trim()
    .max(20)
    .optional()
    .transform((value) => (value && value.length >= 6 ? value : undefined)),
  nationalIdLast4: z.string().regex(/^\d{4}$/).optional(),
  district: districtSchema.optional(),
})

export const vehicleCreateSchema = z.object({
  plate: plateSchema,
  category: categorySchema,
  color: z.string().trim().min(2).max(40).optional(),
  district: districtSchema,
  owner: ownerSchema,
  source: sourceSchema.default('simulated'),
})

export const vehiclePatchSchema = z.object({
  plate: plateSchema.optional(),
  category: categorySchema.optional(),
  color: z.string().trim().min(2).max(40).nullable().optional(),
  district: districtSchema.optional(),
  ownerId: z.string().optional(),
  owner: ownerSchema.partial().optional(),
  taxStatus: z.enum(['GREEN', 'RED', 'GRAY']).optional(),
})

export const reasonSchema = z.object({
  reason: z.string().trim().min(3).max(400),
})

export const licenseSchema = z.object({
  vehicleId: z.string().min(1),
  licenseNumber: z.string().trim().min(3).max(40),
  issuedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  status: z.enum(['valid', 'suspended']).default('valid'),
  source: sourceSchema.default('simulated'),
})

export const assessmentSchema = z.object({
  vehicleId: z.string().min(1),
  amount: z.number().positive().max(1_000_000),
  dueAt: z.string().datetime(),
  period: z.string().trim().min(2).max(40),
  source: sourceSchema.default('simulated'),
})

export const paymentSchema = z.object({
  assessmentId: z.string().min(1),
  amount: z.number().positive().max(1_000_000),
  method: z.enum(['cash', 'mobile', 'bank', 'waived']),
  reference: z.string().trim().max(80).optional(),
  source: sourceSchema.default('simulated'),
})

export const cameraSchema = z.object({
  name: z.string().trim().min(2).max(80),
  /** Optional — API assigns CAM-######## when omitted. */
  code: z.string().trim().min(2).max(40).optional(),
  address: z.string().trim().min(2).max(160),
  district: districtSchema,
  location: z.object({ type: z.literal('Point'), coordinates: z.tuple([z.number(), z.number()]) }),
  type: z.enum(['fixed', 'ptz', 'checkpoint']),
  feedType: sourceSchema,
  checkpointId: z.string().nullable().optional(),
  rtspUrl: z.string().max(300).optional(),
  source: sourceSchema.default('simulated'),
})

export const checkpointSchema = z.object({
  name: z.string().trim().min(2).max(80),
  district: districtSchema,
  address: z.string().trim().min(2).max(160),
  /** Public IP for the checkpoint desk / camera uplink. */
  publicIp: z
    .string()
    .trim()
    .min(7)
    .max(45)
    .regex(/^(?:\d{1,3}\.){3}\d{1,3}$|^[a-fA-F0-9:]+$/, 'Enter a valid public IP')
    .optional(),
  location: z.object({ type: z.literal('Point'), coordinates: z.tuple([z.number(), z.number()]) }),
  assignedUserIds: z.array(z.string()).default([]),
  cameraIds: z.array(z.string()).default([]),
  status: z.enum(['active', 'inactive']).default('active'),
})

export const inspectionSchema = z.object({
  vehicleId: z.string().min(1),
  checkpointId: z.string().min(1),
  result: z.enum(['pass', 'fail', 'advisory']),
  notes: z.string().trim().max(500).optional(),
})

export const reviewSchema = z.object({
  decision: z.enum(asEnum(REVIEW_DECISIONS)),
  note: z.string().trim().min(2).max(500),
  vehicleId: z.string().optional(),
})

export const incidentSchema = z.object({
  segmentId: z.string().min(1),
  type: z.enum(['blockage', 'crash', 'obstruction', 'other']),
  note: z.string().trim().min(3).max(400),
})

export const sessionSchema = z.object({
  district: districtSchema.optional(),
  cameraIds: z.array(z.string()).min(1),
})

export const routeSchema = z.object({
  origin: z.tuple([z.number(), z.number()]),
  destination: z.tuple([z.number(), z.number()]),
})

export const nearbySchema = z.object({
  longitude: z.number().min(45).max(46),
  latitude: z.number().min(1.8).max(2.2),
})

export const chatSchema = z.object({
  message: z.string().trim().min(1).max(2000),
  ministryId: z.string().min(1),
  conversationId: z.string().optional(),
  language: z.enum(['en', 'so']).optional(),
})

export const complaintSchema = z.object({
  ministryId: z.string().min(1),
  subject: z.string().trim().min(3).max(140),
  body: z.string().trim().min(8).max(2000),
  contact: z.string().trim().max(80).optional(),
})

export const whatsappInboundSchema = z.object({
  from: z.string().trim().min(6).max(24),
  body: z.string().trim().min(1).max(2000),
  transcript: z.string().trim().max(2000).optional(),
})

export const detectionIngestSchema = z.object({
  cameraId: z.string().min(1),
  plateRaw: z.string().min(1).max(32),
  vehicleClass: z.enum(asEnum(VEHICLE_CATEGORIES)),
  detectionConfidence: z.number().min(0).max(1),
  ocrConfidence: z.number().min(0).max(1),
  source: sourceSchema,
  imageKey: z.string().optional(),
  timestamp: z.string().datetime().optional(),
  trackId: z.string().optional(),
})

export const documentMetaSchema = z.object({
  title: z.string().trim().min(2).max(160),
  ministryId: z.string().min(1),
  departmentId: z.string().optional(),
  category: z.string().trim().min(2).max(60),
  description: z.string().trim().max(500).optional(),
  access: z.enum(['public', 'internal', 'restricted']).default('internal'),
  source: sourceSchema.default('simulated'),
})

export const settingsPatchSchema = z.object({
  aiModel: z.string().trim().min(2).max(120).optional(),
  retentionDays: z.number().int().min(7).max(3650).optional(),
  trafficSimulator: z.boolean().optional(),
  notifyEmail: z.string().email().optional().or(z.literal('')),
})
