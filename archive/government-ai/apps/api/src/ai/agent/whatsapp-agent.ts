import type { Db } from 'mongodb'
import { sanitizeChunk, type RetrievalChunk } from '@somgov/shared'
import { createLlmProvider } from '../llm'
import { loadPrompt } from '../prompts'
import { hybridRetrieve } from '../rag/hybrid'
import type { Citation } from '../rag/generate'

export type AgentTurn = { role: 'user' | 'assistant'; text: string }

const LANGUAGE_NAMES: Record<string, string> = {
  so: 'Somali',
  en: 'English',
  ar: 'Arabic',
  mixed: 'the same mix of languages the person used',
}

/** Last few turns of this conversation, oldest first. The current message is excluded. */
export async function loadAgentHistory(db: Db, conversationId: string, currentMessage: string, limit = 10): Promise<AgentTurn[]> {
  const rows = await db
    .collection('messages')
    .find({ conversationId })
    .sort({ at: -1 })
    .limit(limit + 1)
    .toArray()
  const newest = rows[0]
  const withoutCurrent = newest && newest.role === 'user' && newest.text === currentMessage ? rows.slice(1) : rows
  return withoutCurrent
    .slice(0, limit)
    .reverse()
    .map((row) => ({ role: row.role === 'assistant' ? 'assistant' : 'user', text: String(row.text ?? '') }))
}

function unavailableReply(language: string) {
  return language === 'so'
    ? 'Hadda jawaab ma bixin karo. Fadlan mar kale isku day. Haddii tani kuma filna, qor officer si aan kuu gudbiyo sarkaal dhab ah.'
    : "I can't answer right now. Please try again in a moment. If this is not enough, type officer and I will hand you to a human agent."
}

/**
 * The WhatsApp assistant. Reads the conversation, pulls matching uploaded documents (RAG),
 * and writes a natural reply with the LLM. No canned answers; no automatic handoff.
 */
export async function runWhatsAppAgent(options: {
  db: Db
  message: string
  language: string
  ministryId: string
  history: AgentTurn[]
}): Promise<{ text: string; citations: Citation[]; model: string }> {
  const { chunks } = await hybridRetrieve({
    db: options.db,
    user: { role: 'PUBLIC', ministryIds: [] },
    ministryId: options.ministryId,
    query: options.message,
    language: options.language,
    limit: 6,
  }).catch(() => ({ chunks: [] as RetrievalChunk[], mode: 'memory' as const }))

  const docs = chunks.slice(0, 4)
  const documentBlock = docs.length
    ? docs
        .map((chunk) => `<document title="${chunk.documentTitle}" section="${chunk.section}">\n${sanitizeChunk(chunk.text)}\n</document>`)
        .join('\n')
    : '(no reference document matched this message)'

  const llm = createLlmProvider()
  const out = await llm.chat({
    temperature: 0.4,
    maxTokens: 600,
    messages: [
      {
        role: 'system',
        content: `${loadPrompt('somgov-agent')}\n\nReply language: ${LANGUAGE_NAMES[options.language] ?? 'English'}.`,
      },
      ...options.history.map((turn) => ({ role: turn.role, content: turn.text })),
      {
        role: 'user',
        content: `Reference documents:\n${documentBlock}\n\nMessage from the person:\n${options.message}`,
      },
    ],
  })

  if (out.provider === 'none' || !out.text.trim()) {
    return { text: unavailableReply(options.language), citations: [], model: 'agent-unavailable' }
  }

  const citations: Citation[] = docs.map((chunk) => ({
    documentId: chunk.documentId,
    documentTitle: chunk.documentTitle,
    section: chunk.section,
    chunkId: String(chunk.id),
    ministryId: chunk.ministryId,
  }))
  return { text: out.text.trim(), citations, model: out.model }
}
