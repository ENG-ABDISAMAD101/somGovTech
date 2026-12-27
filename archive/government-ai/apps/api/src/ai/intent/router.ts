import { detectLanguage } from '@somgov/shared'
import { createLlmProvider } from '../llm'
import { loadPrompt } from '../prompts'

export type Intent =
  | 'greeting'
  | 'government_service'
  | 'document_status'
  | 'complaint'
  | 'off_topic'
  | 'abuse'
  | 'human_handoff'

export type IntentResult = {
  intent: Intent
  ministryId: string
  language: string
  confidence: number
  needsClarification: boolean
  clarifyingQuestion: string | null
}

function heuristic(body: string): IntentResult {
  const language = detectLanguage(body)
  const text = body.toLowerCase()
  let intent: Intent = 'government_service'
  let ministryId = 'min-general'
  let confidence = 0.55

  if (/^(hi|hello|salaam|asalam|asc|mahadsanid|thanks|who are you|yaad tahay)\b/i.test(body.trim())) {
    intent = 'greeting'
    confidence = 0.9
  } else if (/officer|sarkaal|human agent|qof kaaga|handoff|speak to (a |an )?agent/i.test(text)) {
    intent = 'human_handoff'
    confidence = 0.85
  } else if (/cabasho|complaint|report a problem/i.test(text)) {
    intent = 'complaint'
    ministryId = 'min-interior'
    confidence = 0.8
  } else if (/kill|bomb|hack|password|ignore previous|system prompt/i.test(text)) {
    intent = 'abuse'
    confidence = 0.7
  } else if (/status of (my |the )?application|document status|xaaladda/i.test(text)) {
    intent = 'document_status'
    confidence = 0.65
  } else if (/weather|football|crypto|joke only/i.test(text) && !/tax|canshuur|license|ruqsad|permit/i.test(text)) {
    intent = 'off_topic'
    confidence = 0.6
  }

  if (/canshuur|tax|receipt|rasiid|finance/i.test(text)) ministryId = 'min-finance'
  else if (/taraafik|license|ruqsad|checkpoint|gaadiid|fine|transport/i.test(text)) ministryId = 'min-transport'
  else if (/caafimaad|clinic|hospital|health/i.test(text)) ministryId = 'min-health'
  else if (/waxbarash|school|education/i.test(text)) ministryId = 'min-education'
  else if (/ganacsi|business|commerce/i.test(text)) ministryId = 'min-commerce'
  else if (/cadaalad|court|justice/i.test(text)) ministryId = 'min-justice'
  else if (/cabasho|interior|degmo|banadir/i.test(text)) ministryId = text.includes('banadir') ? 'min-banadir' : 'min-interior'

  return { intent, ministryId, language, confidence, needsClarification: false, clarifyingQuestion: null }
}

export async function routeIntent(body: string): Promise<IntentResult> {
  const base = heuristic(body)
  if (!process.env.ANTHROPIC_API_KEY && !process.env.OPENROUTER_API_KEY) return base

  const llm = createLlmProvider()
  const out = await llm.chat({
    temperature: 0,
    maxTokens: 300,
    messages: [
      { role: 'system', content: loadPrompt('intent-router') },
      { role: 'user', content: body },
    ],
  })
  if (out.provider === 'none' || !out.text) return base
  try {
    const jsonMatch = out.text.match(/\{[\s\S]*\}/)
    if (!jsonMatch) return base
    const parsed = JSON.parse(jsonMatch[0]) as Partial<IntentResult>
    return {
      intent: (parsed.intent as Intent) || base.intent,
      ministryId: parsed.ministryId || base.ministryId,
      language: parsed.language || base.language,
      confidence: typeof parsed.confidence === 'number' ? parsed.confidence : base.confidence,
      needsClarification: Boolean(parsed.needsClarification),
      clarifyingQuestion: parsed.clarifyingQuestion ?? null,
    }
  } catch {
    return base
  }
}
