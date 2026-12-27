import { hashEmbedding } from '@somgov/shared'
import type { EmbeddingsProvider } from '../llm/types'

function dimensions() {
  return Number(process.env.EMBEDDING_DIMENSIONS || 1024)
}

function padOrTrim(vec: number[], dim: number) {
  if (vec.length === dim) return vec
  if (vec.length > dim) return vec.slice(0, dim)
  return [...vec, ...Array(dim - vec.length).fill(0)]
}

export function createEmbeddingsProvider(): EmbeddingsProvider {
  const model =
    process.env.EMBEDDINGS_MODEL ||
    process.env.OPENROUTER_EMBEDDING_MODEL ||
    'openai/text-embedding-3-small'
  const dim = dimensions()

  return {
    model,
    dimensions: dim,
    async embed(texts: string[]) {
      const key = process.env.OPENROUTER_API_KEY || process.env.OPENAI_API_KEY
      const base =
        process.env.EMBEDDINGS_BASE_URL ||
        process.env.OPENROUTER_BASE_URL ||
        'https://openrouter.ai/api/v1'
      if (!key) {
        return texts.map((t) => padOrTrim(hashEmbedding(t), dim))
      }
      try {
        const response = await fetch(`${base}/embeddings`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ model, input: texts }),
          signal: AbortSignal.timeout(60000),
        })
        if (!response.ok) return texts.map((t) => padOrTrim(hashEmbedding(t), dim))
        const json = (await response.json()) as { data?: Array<{ embedding?: number[]; index?: number }> }
        const rows = json.data ?? []
        return texts.map((t, i) => {
          const found = rows.find((r) => r.index === i) ?? rows[i]
          return padOrTrim(found?.embedding ?? hashEmbedding(t), dim)
        })
      } catch {
        return texts.map((t) => padOrTrim(hashEmbedding(t), dim))
      }
    },
  }
}
