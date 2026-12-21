import { z } from 'zod'

export const docLanguageSchema = z.enum(['so', 'en', 'ar', 'mixed'])
export const docStatusSchema = z.enum(['UPLOADED', 'PROCESSING', 'INDEXED', 'FAILED', 'archived', 'ready', 'processing'])
export const intentSchema = z.enum([
  'greeting',
  'government_service',
  'document_status',
  'complaint',
  'off_topic',
  'abuse',
  'human_handoff',
])

export const knowledgeDocumentCreateSchema = z.object({
  title: z.string().trim().min(2).max(160),
  ministryId: z.string().min(1),
  departmentId: z.string().optional(),
  language: docLanguageSchema.default('mixed'),
  categoryTags: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
  category: z.string().trim().min(2).max(60).optional(),
  description: z.string().trim().max(500).optional(),
  access: z.enum(['public', 'internal', 'restricted']).default('internal'),
  source: z.enum(['live', 'simulated', 'recorded']).default('recorded'),
})

export const ministryUpsertSchema = z.object({
  name: z.string().trim().min(2).max(160),
  nameSo: z.string().trim().min(2).max(160),
  nameAr: z.string().trim().max(160).optional(),
  slug: z.string().trim().min(2).max(80).regex(/^[a-z0-9-]+$/),
  status: z.enum(['active', 'inactive']).default('active'),
  description: z.string().trim().max(1000).optional(),
  officialContact: z
    .object({
      phone: z.string().max(40).optional(),
      email: z.string().email().optional().or(z.literal('')),
      url: z.string().url().optional().or(z.literal('')),
    })
    .optional(),
})

export const adminChatSchema = z.object({
  message: z.string().trim().min(1).max(4000),
  ministryId: z.string().min(1),
  conversationId: z.string().optional(),
  language: docLanguageSchema.optional(),
  regenerateOf: z.string().optional(),
})

export const feedbackSchema = z.object({
  messageId: z.string().min(1),
  conversationId: z.string().min(1),
  rating: z.enum(['up', 'down']),
  reason: z.string().trim().max(500).optional(),
})

export const botSettingsSchema = z.object({
  persona: z.string().trim().min(8).max(2000).optional(),
  welcomeMessage: z
    .object({
      so: z.string().max(1000),
      en: z.string().max(1000),
      ar: z.string().max(1000),
    })
    .optional(),
  fallbackText: z
    .object({
      so: z.string().max(1000),
      en: z.string().max(1000),
      ar: z.string().max(1000),
    })
    .optional(),
  escalationPhone: z.string().trim().max(40).optional(),
  ratingPromptEnabled: z.boolean().optional(),
  workingHours: z
    .object({
      timezone: z.string().min(1),
      windows: z.array(
        z.object({
          days: z.array(z.number().int().min(0).max(6)).min(1),
          start: z.string().regex(/^\d{2}:\d{2}$/),
          end: z.string().regex(/^\d{2}:\d{2}$/),
        }),
      ),
    })
    .optional(),
})

export const documentsQuerySchema = z.object({
  q: z.string().optional(),
  ministryId: z.string().optional(),
  status: z.string().optional(),
  language: docLanguageSchema.optional(),
  fileType: z.string().optional(),
  sort: z.enum(['createdAt', 'updatedAt', 'title', 'status']).optional(),
  order: z.enum(['asc', 'desc']).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
})
