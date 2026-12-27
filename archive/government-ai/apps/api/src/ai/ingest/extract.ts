import { sanitizeChunk } from '@somgov/shared'

export async function extractText(filename: string, buffer: Buffer) {
  const ext = filename.toLowerCase().split('.').pop() || ''
  if (['txt', 'md', 'csv'].includes(ext)) return { text: buffer.toString('utf8'), needsOcr: false }
  if (ext === 'docx') {
    const mammoth = await import('mammoth')
    const result = await mammoth.extractRawText({ buffer })
    return { text: result.value, needsOcr: !result.value.trim() }
  }
  if (ext === 'xlsx') {
    const XLSX = await import('xlsx')
    const book = XLSX.read(buffer)
    const text = book.SheetNames.map((name) => XLSX.utils.sheet_to_csv(book.Sheets[name])).join('\n')
    return { text, needsOcr: !text.trim() }
  }
  if (ext === 'pdf') {
    try {
      // @ts-expect-error pdf-parse has no types in this repo
      const mod = await import('pdf-parse')
      const pdfParse = (mod as { default?: (b: Buffer) => Promise<{ text?: string }> }).default || (mod as any)
      const result = await pdfParse(buffer)
      if (result.text?.trim()) return { text: result.text, needsOcr: false }
    } catch {
      return { text: '', needsOcr: true }
    }
    return { text: '', needsOcr: true }
  }
  if (['png', 'jpg', 'jpeg', 'webp', 'tif', 'tiff'].includes(ext)) {
    return { text: '', needsOcr: true }
  }
  return { text: '', needsOcr: true }
}

/** Semantic-ish chunking: ~500–800 tokens (~375–600 words), ~100 token overlap, keep headings. */
export function splitChunksSemantic(body: string) {
  const cleaned = body.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  const sections = cleaned.split(/\n(?=#{1,3}\s)/).map((p) => p.trim()).filter(Boolean)
  const units = sections.length ? sections : [cleaned]
  const out: Array<{
    section: string
    text: string
    page?: number
    headingPath?: string[]
    hasTable?: boolean
  }> = []

  const targetWords = 450
  const overlapWords = 80

  for (const unit of units) {
    const heading = unit.split('\n')[0].replace(/^#+\s*/, '').slice(0, 120) || 'Body'
    const hasTable = /\|.+\|/.test(unit) || /\t/.test(unit)
    const words = unit.split(/\s+/).filter(Boolean)
    if (words.length <= targetWords + 50) {
      out.push({
        section: heading,
        text: sanitizeChunk(unit),
        headingPath: [heading],
        hasTable,
        page: out.length + 1,
      })
      continue
    }
    let start = 0
    let part = 1
    while (start < words.length) {
      const end = Math.min(words.length, start + targetWords)
      const slice = words.slice(start, end).join(' ')
      out.push({
        section: `${heading} (${part})`,
        text: sanitizeChunk(slice),
        headingPath: [heading],
        hasTable,
        page: out.length + 1,
      })
      if (end >= words.length) break
      start = Math.max(0, end - overlapWords)
      part += 1
    }
  }
  return out
}
