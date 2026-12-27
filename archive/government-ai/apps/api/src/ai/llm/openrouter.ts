import type { ChatInput, ChatOutput, LlmProvider } from './types'

export function createOpenRouterProvider(): LlmProvider {
  return {
    async chat(input: ChatInput): Promise<ChatOutput> {
      const key = process.env.OPENROUTER_API_KEY
      if (!key) return { text: '', model: '', provider: 'none' }
      const model = input.model || process.env.OPENROUTER_MODEL || 'openai/gpt-4o-mini'
      try {
        const response = await fetch(`${process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1'}/chat/completions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model,
            temperature: input.temperature ?? 0.2,
            max_tokens: input.maxTokens ?? 1200,
            messages: input.messages,
          }),
          signal: AbortSignal.timeout(45000),
        })
        if (!response.ok) return { text: '', model, provider: 'none' }
        const json = (await response.json()) as {
          choices?: Array<{ message?: { content?: string } }>
          usage?: { prompt_tokens?: number; completion_tokens?: number }
        }
        return {
          text: json.choices?.[0]?.message?.content ?? '',
          model,
          provider: 'openrouter',
          usage: {
            input: json.usage?.prompt_tokens ?? 0,
            output: json.usage?.completion_tokens ?? 0,
          },
        }
      } catch {
        return { text: '', model, provider: 'none' }
      }
    },
  }
}
