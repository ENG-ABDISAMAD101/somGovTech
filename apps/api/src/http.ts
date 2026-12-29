import fs from 'node:fs'
import path from 'node:path'
import type { ZodType } from 'zod'

export function parse<T>(schema: ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data)
  if (!result.success) {
    const message = result.error.issues
      .map((issue) => {
        const path = issue.path.length ? `${issue.path.join('.')}: ` : ''
        return `${path}${issue.message}`
      })
      .join('; ')
    throw new HttpError(400, message, 'VALIDATION')
  }
  return result.data
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code: string,
  ) {
    super(message)
  }
}

export function pub<T extends Record<string, unknown>>(doc: T | null | undefined): ({ id: string | undefined } & Record<string, any>) | null {
  if (!doc) return null
  const {
    _id,
    passwordHash: _passwordHash,
    mfaSecret: _mfaSecret,
    mfaTempSecret: _mfaTempSecret,
    verificationCode: _verificationCode,
    ...rest
  } = doc as T & {
    _id?: string
    passwordHash?: string
    mfaSecret?: string
    mfaTempSecret?: string
    verificationCode?: string
  }
  return { id: _id, ...rest }
}

export function repoRoot(): string {
  return new URL('../../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
}

/** Load monorepo `.env` into process.env. Forces CV_* so polluted shells cannot break plate OCR. */
export function loadRootEnv(options?: { overrideCv?: boolean }) {
  const overrideCv = options?.overrideCv !== false
  try {
    const envPath = path.join(repoRoot(), '.env')
    if (!fs.existsSync(envPath)) return
    const text = fs.readFileSync(envPath, 'utf8')
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const eq = trimmed.indexOf('=')
      if (eq < 1) continue
      const key = trimmed.slice(0, eq).trim()
      let value = trimmed.slice(eq + 1).trim()
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1)
      }
      const force = overrideCv && (key === 'CV_INGEST_TOKEN' || key === 'CV_SERVICE_URL' || key === 'CV_PORT')
      if (force || process.env[key] === undefined) process.env[key] = value
    }
  } catch {
    /* optional in tests */
  }
}
