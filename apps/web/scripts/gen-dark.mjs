// Writes src/app/dark.css: a dark counterpart for every light colour class used in the console.
// Run again after adding new colour classes:  node scripts/gen-dark.mjs
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const palette = createRequire(import.meta.url)('tailwindcss/colors')

const files = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : [],
  )
// The login page and its artwork style both themes themselves
const source = [...files(path.join(root, 'src')), ...files(path.resolve(root, '../../packages/ui/src'))]
  .filter((f) => !/[\\/]login|login-showcase/.test(f))
  .map((f) => readFileSync(f, 'utf8'))
  .join('\n')

const HUES = 'slate|gray|zinc|neutral|emerald|rose|amber|sky|blue|green|red|indigo|violet|orange|yellow|teal|cyan'
const PATTERN = new RegExp(
  `(?<![\\w\\-\\[#])((?:(?:[a-z][a-z-]*|data-\\[[^\\]\\s]+\\]):)*)(bg|text|border-[trblxy]|border|ring|divide|from|via|to)-` +
    `(\\[#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?\\]|white|(?:${HUES})-\\d{2,3})(\\/\\d+|\\/\\[[\\d.]+\\])?(?![\\w\\-/\\]])`,
  'g',
)

const rgb = (hex) => {
  const h = hex.replace('#', '')
  const full = h.length === 3 ? [...h].map((c) => c + c).join('') : h
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255)
}
const hsl = ([r, g, b]) => {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  if (!d) return { h: 0, s: 0, l, chroma: 0 }
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return { h: Math.round(h * 60), s: d / (1 - Math.abs(2 * l - 1)), l, chroma: d }
}
const solid = (hex, a) => (a === 1 ? hex : `rgb(${rgb(hex).map((v) => Math.round(v * 255)).join(' ')} / ${a})`)
const tint = (h, s, l, a) => `hsl(${h} ${s}% ${l}% / ${a})`

// Near-black buttons, pills and avatars turn white in dark mode
const INK = ['#111827', '#111828', '#0f172a', '#0a0a0a', '#0d0d0d', '#18181b', '#1e293b', '#1e3a5f']

/**
 * The dark theme is black and white. Colour survives only where it carries a status:
 * green, red and amber text. The dark-theme colour, or null to leave the original.
 */
function darken(kind, name, hex, alpha) {
  const { h, l, chroma } = hsl(rgb(hex))
  const slate = /^(slate|gray|zinc|neutral)-/.test(name) || (h >= 195 && h <= 235 && chroma < 0.25)
  const colourful = chroma > 0.06 && !slate
  const status = colourful && !(h >= 195 && h <= 290)
  if (kind === 'bg' || kind === 'gradient') {
    // Faint white sheets over dark pictures already look right
    if (name === 'white' && alpha < 0.5) return null
    if (l >= 0.85) return solid(l > 0.995 ? '#111111' : l > 0.96 ? '#171717' : l > 0.92 ? '#1f1f1f' : '#2a2a2a', alpha)
    if (INK.includes(hex.toLowerCase())) return solid('#f5f5f5', alpha)
    if (l > 0.7 && !colourful) return solid('#333333', alpha)
    // Deep navy panels become black
    if (l < 0.2) return solid('#000000', alpha)
    if (colourful && !status) return solid('#e5e5e5', alpha)
    return null
  }
  if (kind === 'text') {
    if (name === 'white' || l > 0.72) return null
    if (status) return l < 0.5 ? tint(h, 75, 70, alpha) : null
    return solid(l < 0.3 || colourful ? '#f5f5f5' : l < 0.45 ? '#cfcfcf' : '#9a9a9a', alpha)
  }
  // borders, rings and dividers
  if (name === 'white') return alpha < 0.5 ? null : solid('#2a2a2a', alpha)
  if (l >= 0.75) return solid('#262626', alpha)
  if (l >= 0.6) return colourful ? null : solid('#3a3a3a', alpha)
  if (l < 0.25) return solid('#e5e5e5', alpha)
  return colourful && !status ? solid('#8a8a8a', alpha) : null
}

const escape = (cls) => cls.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`)
const MEDIA = { sm: '640px', md: '768px', lg: '1024px', xl: '1280px' }
const STATE = { hover: ':hover', focus: ':focus', 'focus-visible': ':focus-visible', 'focus-within': ':focus-within', active: ':active', disabled: ':disabled' }

const rules = new Map()
for (const [cls, prefix, property, value, opacity] of source.matchAll(PATTERN)) {
  const name = value.replace(/^\[|\]$/g, '')
  const [hue, shade] = name.split('-')
  const hex = name.startsWith('#') ? name : name === 'white' ? '#ffffff' : palette[hue]?.[shade]
  if (!hex || !hex.startsWith('#')) continue
  const alpha = !opacity ? 1 : opacity.startsWith('/[') ? Number(opacity.slice(2, -1)) : Number(opacity.slice(1)) / 100
  const kind = property === 'bg' ? 'bg' : property === 'text' ? 'text' : /^(from|via|to)$/.test(property) ? 'gradient' : 'line'
  const colour = darken(kind, name, hex, alpha)
  if (!colour) continue

  let selector = `.${escape(cls)}`
  let before = 'html.dark.console '
  let media = null
  let pseudo = ''
  let known = true
  for (const variant of prefix.split(':').filter(Boolean)) {
    if (MEDIA[variant]) media = MEDIA[variant]
    else if (STATE[variant]) selector += STATE[variant]
    else if (variant === 'group-hover') before += '.group:hover '
    else if (variant === 'placeholder') pseudo = '::placeholder'
    else if (variant.startsWith('data-[')) selector += `[data-${variant.slice(6, -1)}]`
    else known = false // includes `dark:`, which is already written for dark mode
  }
  if (!known) continue
  // Dark text on a bright fill (green or amber button) must stay dark
  if (kind === 'text') selector += ':not([class*="bg-emerald-4"]):not([class*="bg-emerald-3"]):not([class*="bg-amber-4"])'
  if (property === 'divide') selector += ' > :not([hidden]) ~ :not([hidden])'

  const declaration =
    property === 'bg'
      ? `background-color: ${colour}`
      : property === 'text'
        ? `color: ${colour}`
        : property === 'ring'
          ? `--tw-ring-color: ${colour}`
          : property === 'from'
            ? `--tw-gradient-from: ${colour} var(--tw-gradient-from-position); --tw-gradient-stops: var(--tw-gradient-from), var(--tw-gradient-to)`
            : property === 'to'
              ? `--tw-gradient-to: ${colour} var(--tw-gradient-to-position)`
              : property === 'via'
                ? `--tw-gradient-stops: var(--tw-gradient-from), ${colour} var(--tw-gradient-via-position), var(--tw-gradient-to)`
                : property.startsWith('border-')
                  ? { t: 'border-top-color', r: 'border-right-color', b: 'border-bottom-color', l: 'border-left-color', x: 'border-left-color', y: 'border-top-color' }[property.slice(7)] + `: ${colour}`
                  : `border-color: ${colour}`

  let rule = `${before}${selector}${pseudo} { ${declaration}; }`
  // What sat on a near-black button in white must now be black
  if ((property === 'bg' || property === 'from') && colour.startsWith('#f5f5f5')) {
    rule += ` ${before}${selector}, ${before}${selector} .text-white { color: #0a0a0a; }`
  }
  rules.set(cls, media ? `@media (min-width: ${media}) { ${rule} }` : rule)
}

// Plain rules first, then states, so a hover colour wins over the resting one
const ordered = [...rules.entries()].sort(([a], [b]) => a.split(':').length - b.split(':').length || a.localeCompare(b))
writeFileSync(
  path.join(root, 'src/app/dark.css'),
  `/* Generated by scripts/gen-dark.mjs. Do not edit by hand. */\n${ordered.map(([, rule]) => rule).join('\n')}\n`,
)
console.log(`dark.css: ${rules.size} rules`)
