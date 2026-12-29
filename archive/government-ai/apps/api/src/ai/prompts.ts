import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { repoRoot } from '../http'

const cache = new Map<string, string>()

export function loadPrompt(name: string): string {
  if (cache.has(name)) return cache.get(name)!
  const file = path.join(repoRoot(), 'prompts', name.endsWith('.md') ? name : `${name}.md`)
  const text = existsSync(file)
    ? readFileSync(file, 'utf8')
    : `Prompt file missing: ${name}`
  cache.set(name, text)
  return text
}
