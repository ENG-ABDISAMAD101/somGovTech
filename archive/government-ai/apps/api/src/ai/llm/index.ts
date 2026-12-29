import { createAnthropicProvider } from './anthropic'
import { createOpenRouterProvider } from './openrouter'
import type { ChatInput, ChatOutput, LlmProvider } from './types'

export type { ChatInput, ChatOutput, ChatMessage, LlmProvider, EmbeddingsProvider } from './types'

/** Anthropic primary, OpenRouter fallback, empty if neither configured. */
export function createLlmProvider(): LlmProvider {
  const preferred = (process.env.LLM_PROVIDER || 'anthropic').toLowerCase()
  const anthropic = createAnthropicProvider()
  const openrouter = createOpenRouterProvider()

  return {
    async chat(input: ChatInput): Promise<ChatOutput> {
      const order =
        preferred === 'openrouter'
          ? [openrouter, anthropic]
          : [anthropic, openrouter]
      for (const provider of order) {
        const out = await provider.chat(input)
        if (out.provider !== 'none' && out.text.trim()) return out
      }
      return { text: '', model: '', provider: 'none' }
    },
  }
}
