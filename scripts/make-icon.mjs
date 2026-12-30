// Generates the app icon: apps/web/public/icon.png (window / notifications), scripts/AssetStudio.ico (shortcut) and
// apps/desktop/build/icon.png (the Mac app; electron-builder makes its .icns from it).
// Run from the repo root: node scripts/make-icon.mjs
import fs from 'node:fs'
import { createRequire } from 'node:module'
const require = createRequire(new URL('../apps/server/package.json', import.meta.url))
const sharp = require('sharp')

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
  <rect x="8" y="8" width="240" height="240" rx="56" fill="#fbbf24"/>
  <path d="M128 52 L196 196 H164 L151 166 H105 L92 196 H60 Z M128 104 L114 140 H142 Z" fill="#09090b"/>
</svg>`

const png = (size) => sharp(Buffer.from(svg)).resize(size, size).png().toBuffer()

fs.writeFileSync(new URL('../apps/web/public/icon.png', import.meta.url), await png(256))

// ICO with PNG-compressed entries (Windows Vista+).
const sizes = [16, 32, 48, 256]
const imgs = await Promise.all(sizes.map(png))
const header = Buffer.alloc(6 + 16 * sizes.length)
header.writeUInt16LE(0, 0)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(sizes.length, 4)
let offset = header.length
sizes.forEach((s, i) => {
  const e = 6 + 16 * i
  header.writeUInt8(s >= 256 ? 0 : s, e)
  header.writeUInt8(s >= 256 ? 0 : s, e + 1)
  header.writeUInt16LE(1, e + 4)
  header.writeUInt16LE(32, e + 6)
  header.writeUInt32LE(imgs[i].length, e + 8)
  header.writeUInt32LE(offset, e + 12)
  offset += imgs[i].length
})
fs.writeFileSync(new URL('./AssetStudio.ico', import.meta.url), Buffer.concat([header, ...imgs]))

// Mac: 1024 px with the tile drawn at 824 px in the middle, the size macOS app icons use.
const inner = svg.replace(/^<svg[^>]*>|<\/svg>$/g, '')
const mac = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><svg x="100" y="100" width="824" height="824" viewBox="8 8 240 240">${inner}</svg></svg>`
fs.writeFileSync(new URL('../apps/desktop/build/icon.png', import.meta.url), await sharp(Buffer.from(mac)).png().toBuffer())
console.log('icons written')
