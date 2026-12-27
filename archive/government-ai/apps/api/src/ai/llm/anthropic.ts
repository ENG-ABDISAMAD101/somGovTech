import type { ChatInput, ChatOutput, LlmProvider } from './types'

export function createAnthropicProvider(): LlmProvider {
  return {
    async chat(input: ChatInput): Promise<ChatOutput> {
      const key = process.env.ANTHROPIC_API_KEY
      if (!key) return { text: '', model: '', provider: 'none' }
      const model = input.model || process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-20250514'
      const system = input.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n')
      const messages = input.messages
        .filter((m) => m.role !== 'system')
        .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }))
      try {
        const response = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'x-api-key': key,
            'anthropic-version': '2023-06-01',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model,
            max_tokens: input.maxTokens ?? 1200,
            temperature: input.temperature ?? 0.2,
            system: system || undefined,
            messages,
          }),
          signal: AbortSignal.timeout(45000),
        })
        if (!response.ok) return { text: '', model, provider: 'none' }
        const json = (await response.json()) as {
          content?: Array<{ type: string; text?: string }>
          usage?: { input_tokens?: number; output_tokens?: number }
        }
        const text = json.content?.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n') ?? ''
        return {
          text,
          model,
          provider: 'anthropic',
          usage: {
            input: json.usage?.input_tokens ?? 0,
            output: json.usage?.output_tokens ?? 0,
          },
        }
      } catch {
        return { text: '', model, provider: 'none' }
      }
    },
  }
}
