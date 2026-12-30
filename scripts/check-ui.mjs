// The design system's guard (docs/design-system.md): fails on classes and colours outside the system in apps/web/src.
// It reads the class names in string literals (where Tailwind classes live) and, in .tsx files, hex and rgb() colours.
// A line ending in a `ui-allow: <reason>` comment is skipped.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../apps/web/src/', import.meta.url))
const SKIP = ['perf', 'spike']

const PALETTE = 'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose'
const COLOURED = 'bg|text|border(?:-[xytrblse])?|ring|ring-offset|outline|fill|stroke|from|via|to|divide|decoration|accent|caret|placeholder|shadow'
const SPACE = 'p|px|py|pt|pb|pl|pr|ps|pe|m|mx|my|mt|mb|ml|mr|ms|me|gap|gap-x|gap-y|space-x|space-y'
const SIDES = 't|r|b|l|tl|tr|bl|br|s|e|ss|se|es|ee'

/** [test on the class without its variants, message]. */
const RULES = [
  [new RegExp(`^text-(xs|sm|base|lg|[2-9]?xl)$`), 'stock text size: use text-caption|callout|body|title3|title2|title1'],
  [/^text-\[[\d.]+(px|rem|em)\]$/, 'arbitrary text size: use a type token'],
  [new RegExp(`^(${COLOURED})-(${PALETTE})-\\d+(\\/\\d+)?$`), 'raw palette colour: use a colour token'],
  [new RegExp(`^(${COLOURED})-(white|black)(\\/\\d+)?$`), 'raw white/black: use fg, ink, on-accent or scrim'],
  [new RegExp(`^rounded(-(${SIDES}))?(-(sm|md|lg|xl|2xl|3xl|4xl))?$`), 'stock radius: use rounded-xs|inner|field|btn|pop|bar|sheet|full'],
  [/^rounded(-[a-z]+)?-\[/, 'arbitrary radius: use a radius token'],
  [/^shadow(-(sm|md|lg|xl|2xl|inner|xs|2xs))?$/, 'stock shadow: use shadow-bar|pop|sheet'],
  [/^shadow-\[/, 'arbitrary shadow: use shadow-bar|pop|sheet'],
  [new RegExp(`^-?(${SPACE}|inset|inset-x|inset-y|top|left|right|bottom)-(2\\.5|3\\.5)$`), 'off the 4 px grid'],
  [/^-?(p|px|py|pt|pb|pl|pr|ps|pe|m|mx|my|mt|mb|ml|mr|ms|me|space-x|space-y)-1\.5$/, 'off the 4 px grid (6 px is for gap-1.5 only)'],
  [new RegExp(`^-?(${SPACE})-\\[[\\d.]+px\\]$`), 'arbitrary spacing: use the 4 px steps'],
]
const DISABLED = /^disabled:opacity-(?!40$)\d+$/

function* files(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) {
      if (!SKIP.includes(e.name)) yield* files(p)
    } else if (/\.(tsx?|css)$/.test(e.name) && !e.name.endsWith('.d.ts')) yield p
  }
}

/** The contents of the string literals on a line (quotes and template text; good enough for class strings). */
function strings(line) {
  const out = []
  const re = /'([^'\\]*(?:\\.[^'\\]*)*)'|"([^"\\]*(?:\\.[^"\\]*)*)"|`([^`]*)`/g
  let m
  while ((m = re.exec(line))) out.push(m[1] ?? m[2] ?? m[3])
  return out
}

const problems = []
for (const file of files(root)) {
  const rel = relative(root, file).replaceAll('\\', '/')
  const tsx = file.endsWith('.tsx')
  const css = file.endsWith('.css')
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    if (line.includes('ui-allow')) return
    const code = line.replace(/^\s*(\/\/|\*|\/\*).*$/, '').replace(/\s\/\/\s.*$/, '')
    if (!code.trim()) return
    const where = `${rel}:${i + 1}`
    // In CSS, the classes after @apply.
    const texts = css ? [...code.matchAll(/@apply\s+([^;]+);/g)].map((m) => m[1]) : strings(code)
    for (const text of texts) {
      // Prose (tooltips, messages) isn't a class list.
      if (!css && (/^[A-Z]/.test(text.trim()) || /[.,?!…] /.test(text))) continue
      for (const raw of text.split(/\s+/)) {
        // Plain .ts files use words like 'shadow' as data; there only dashed names can be classes.
        if (!raw || raw.length > 60 || (!tsx && !css && !raw.includes('-'))) continue
        if (DISABLED.test(raw)) problems.push(`${where}  ${raw}  disabled is opacity-40`)
        const cls = raw.replace(/^!/, '').split(':').pop().replace(/!$/, '')
        for (const [re, msg] of RULES) if (re.test(cls)) problems.push(`${where}  ${raw}  ${msg}`)
      }
    }
    if (tsx && /#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(code)) problems.push(`${where}  colour value in a component: use a token or lib/palette.ts`)
    if (tsx && /type=["']number["']/.test(code)) problems.push(`${where}  raw number input: use <NumberField>`)
  })
}

if (problems.length) {
  console.error(problems.join('\n'))
  console.error(`\ncheck-ui: ${problems.length} problem${problems.length === 1 ? '' : 's'} (docs/design-system.md)`)
  process.exit(1)
}
console.log('check-ui: ok')
