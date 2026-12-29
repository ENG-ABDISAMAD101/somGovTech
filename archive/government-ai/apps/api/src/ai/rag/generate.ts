import {
  ASSISTANT_PROMPTS,
  DEFAULT_ASSISTANT_PROMPT,
  REFUSAL,
  detectLanguage,
  sanitizeChunk,
  type RetrievalChunk,
  type RetrievalUser,
} from '@somgov/shared'
import type { Db } from 'mongodb'
import { loadPrompt } from '../prompts'
import { createLlmProvider } from '../llm'
import { hybridRetrieve } from './hybrid'

export type Citation = {
  documentId: string
  documentTitle: string
  section: string
  page?: number
  chunkId: string
  ministryId: string
}

function cite(chunk: RetrievalChunk & { page?: number }): Citation {
  return {
    documentId: chunk.documentId,
    documentTitle: chunk.documentTitle,
    section: chunk.section,
    page: (chunk as any).page,
    chunkId: String(chunk.id),
    ministryId: chunk.ministryId,
  }
}

function langKey(language: string): 'en' | 'so' | 'ar' {
  if (language === 'so') return 'so'
  if (language === 'ar') return 'ar'
  return 'en'
}

export async function generateGroundedAnswer(options: {
  db: Db
  user: RetrievalUser
  ministryId: string
  message: string
  language?: string
  history?: Array<{ role: string; text: string }>
  adminTest?: boolean
}) {
  const language = options.language ?? detectLanguage(options.message)
  const refusal = REFUSAL[langKey(language)] ?? REFUSAL.en

  const { chunks, mode } = await hybridRetrieve({
    db: options.db,
    user: options.user,
    ministryId: options.ministryId,
    query: options.message,
    language,
    limit: 6,
  })

  const citations = chunks.slice(0, 4).map(cite)
  if (!chunks.length) {
    return {
      text: refusal,
      citations: [] as Citation[],
      language,
      model: 'grounded-empty',
      retrievalMode: mode,
      confidence: 0,
      intent: 'government_service' as const,
    }
  }

  const systemBase = options.adminTest
    ? loadPrompt('ministry-admin-chat')
    : loadPrompt('system.somgov-ai')
  const ministryPrompt = ASSISTANT_PROMPTS[options.ministryId] ?? DEFAULT_ASSISTANT_PROMPT
  const historyBlock =
    options.history?.slice(-6).map((h) => `${h.role}: ${h.text}`).join('\n') || ''

  const llm = createLlmProvider()
  const generated = await llm.chat({
    messages: [
      {
        role: 'system',
        content: `${systemBase}\n\n${ministryPrompt}\nReply in ${language === 'so' ? 'Somali' : language === 'ar' ? 'Arabic' : language === 'mixed' ? 'the user language' : 'English'}. If documents lack the answer, say: ${refusal}`,
      },
      {
        role: 'user',
        content: `${historyBlock ? `Recent chat:\n${historyBlock}\n\n` : ''}Documents:\n${chunks
          .map(
            (chunk) =>
              `<document title="${chunk.documentTitle}" section="${chunk.section}" id="${chunk.id}">\n${sanitizeChunk(chunk.text)}\n</document>`,
          )
          .join('\n')}\n\nQuestion: ${options.message}`,
      },
    ],
  })

  const groundedFallback = (() => {
    const top = chunks[0]
    const quote = sanitizeChunk(top.text).trim().slice(0, 700)
    if (language === 'so') {
      return `Waxaan ka helay tan ilaha rasmiga ah:\n\n${quote}\n\n(${top.documentTitle} § ${top.section})`
    }
    if (language === 'ar') {
      return `هذا ما ورد في المصادر الرسمية:\n\n${quote}\n\n(${top.documentTitle} § ${top.section})`
    }
    return `This is what the official knowledge base says:\n\n${quote}\n\n(${top.documentTitle} § ${top.section})`
  })()

  const cited =
    generated.provider !== 'none' &&
    generated.text &&
    chunks.some(
      (chunk) =>
        generated.text.includes(chunk.documentTitle) ||
        generated.text.includes(chunk.section) ||
        generated.text.length > 40,
    )

  return {
    text: cited ? generated.text : groundedFallback,
    citations,
    language,
    model: cited ? generated.model : 'grounded-retrieval',
    retrievalMode: mode,
    confidence: cited ? 0.75 : 0.45,
    usage: generated.usage,
    intent: 'government_service' as const,
  }
}
