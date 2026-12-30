/** System font files for text to outlines in vector cards (docs/leafer-migration.md, phase 2 step 11). Text in a card
 *  uses a short list of fonts every system has (web textPath.ts FONTS); the page draws it with the system's fonts, so
 *  its outlines come from the same files, read here (the page can't read them) and parsed in the page. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Per family: regular, bold, italic, bold italic file names (Windows; the Mac and the Linux core fonts name them
 *  after the family). */
const FILES: Record<string, [string, string, string, string]> = {
  arial: ['arial', 'arialbd', 'ariali', 'arialbi'],
  verdana: ['verdana', 'verdanab', 'verdanai', 'verdanaz'],
  'trebuchet ms': ['trebuc', 'trebucbd', 'trebucit', 'trebucbi'],
  georgia: ['georgia', 'georgiab', 'georgiai', 'georgiaz'],
  'times new roman': ['times', 'timesbd', 'timesi', 'timesbi'],
  'courier new': ['cour', 'courbd', 'couri', 'courbi'],
  impact: ['impact', 'impact', 'impact', 'impact'],
}

const STYLES = ['', ' Bold', ' Italic', ' Bold Italic']

function dirs(): string[] {
  const home = os.homedir()
  return [
    path.join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts'),
    ...(process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Windows', 'Fonts')] : []),
    '/System/Library/Fonts/Supplemental',
    '/Library/Fonts',
    path.join(home, 'Library', 'Fonts'),
    '/usr/share/fonts/truetype/msttcorefonts',
    '/usr/share/fonts/TTF',
  ]
}

/** The file of a family in a style (or the nearest style it has), and whether that file is italic, or null. With no
 *  italic file the page slants the outlines, as the canvas slants the text. */
export function fontFile(family: string, bold: boolean, italic: boolean): { file: string; italic: boolean } | null {
  const key = family.split(',')[0].trim().replace(/^["']|["']$/g, '').toLowerCase()
  const names = FILES[key]
  if (!names) return null
  const want = (bold ? 1 : 0) + (italic ? 2 : 0)
  const display = key.replace(/\b\w/g, (c) => c.toUpperCase()).replace('Ms', 'MS')
  for (const i of [want, ...(want ? [want & 1 ? 1 : 0, 0] : [])]) {
    const cands = [`${names[i]}.ttf`, `${names[i].toUpperCase()}.TTF`, `${display}${STYLES[i]}.ttf`, `${display.replace(/ /g, '_')}${STYLES[i].replace(/ /g, '_')}.ttf`]
    for (const dir of dirs())
      for (const c of cands) {
        const f = path.join(dir, c)
        if (fs.existsSync(f)) return { file: f, italic: (i & 2) !== 0 && names[i] !== names[0] }
      }
  }
  return null
}
