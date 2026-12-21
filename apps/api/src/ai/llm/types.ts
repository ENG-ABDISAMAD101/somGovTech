export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string }

export type ChatInput = {
  messages: ChatMessage[]
  model?: string
  temperature?: number
  maxTokens?: number
}

export type ChatOutput = {
  text: string
  model: string
  provider: 'anthropic' | 'openrouter' | 'none'
  usage?: { input: number; output: number }
}

export interface LlmProvider {
  chat(input: ChatInput): Promise<ChatOutput>
}

export interface EmbeddingsProvider {
  embed(texts: string[]): Promise<number[][]>
  model: string
  dimensions: number
}
