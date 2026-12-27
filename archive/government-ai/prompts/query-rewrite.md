# Query rewrite

Given chat history and the latest user message, produce a standalone search query for hybrid retrieval.

Rules:
- Resolve pronouns and follow-ups using history ("that fee", "the same ministry").
- Keep the user's language for keyword search; also produce a short English paraphrase for embedding quality when helpful.
- Do not invent facts. Do not include PII beyond what the user already said.
- Output JSON: `{"searchQuery":"...","embedQuery":"...","language":"so|en|ar|mixed"}`
