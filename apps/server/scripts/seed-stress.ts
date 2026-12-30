// Phase 0 perf gate: make stress-500, stress-2000 and stress-5000 projects for the tldraw app and the Leafer page.
// Cards reuse a real project's images (read-only; that project is never opened for writing). Each card gets its own
// image row pointing at the shared file and a hard-linked thumbnail, so nothing big is copied. Cards sit in frames
// of 40 (8 × 5), with the real cards' sizes.
//
//   pnpm perf:seed [--from <project folder>] [--sizes 500,2000,5000]
// Writes to ASSET_STUDIO_HOME (default ~/AssetStudioPerf), never to ~/AssetStudio.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const arg = (name: string, def: string) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : def
}

process.env.ASSET_STUDIO_HOME ||= path.join(os.homedir(), 'AssetStudioPerf')
const realHome = path.resolve(path.join(os.homedir(), 'AssetStudio'))
if (path.resolve(process.env.ASSET_STUDIO_HOME).toLowerCase() === realHome.toLowerCase()) throw new Error('Refusing to seed into the real library')

const from = path.resolve(arg('from', path.join(realHome, 'projects', 'demo-project')))
const sizes = arg('sizes', '500,2000,5000').split(',').map(Number)

// Imported after ASSET_STUDIO_HOME is set: paths.ts reads it once.
const { Project, newId } = await import('../src/project.ts')
const { tx } = await import('../src/db.ts')

interface Template {
  label: string
  file: string
  thumb: string
  w: number
  h: number
  imgW: number
  imgH: number
  op: string
}

function templates(): Template[] {
  const db = new DatabaseSync(path.join(from, 'project.db'), { readOnly: true })
  const rows = db
    .prepare(`SELECT s.label, s.w, s.h, i.id, i.file, i.w AS iw, i.h AS ih, i.op FROM stacks s JOIN images i ON i.id = s.active_image WHERE s.hidden = 0 AND s.kind != 'note'`)
    .all() as { label: string; w: number | null; h: number | null; id: string; file: string; iw: number; ih: number; op: string }[]
  db.close()
  const out = rows
    .filter((r) => fs.existsSync(path.join(from, r.file)) && fs.existsSync(path.join(from, 'thumbs', `${r.id}.webp`)))
    .map((r) => {
      // Real card size, or the app's default (320 wide, at most 350 tall with the 30 px label).
      const s = Math.min(320 / r.iw, 320 / r.ih)
      return { label: r.label || r.id, file: r.file, thumb: `thumbs/${r.id}.webp`, w: r.w ?? Math.round(r.iw * s), h: r.h ?? Math.round(r.ih * s) + 30, imgW: r.iw, imgH: r.ih, op: r.op }
    })
  if (!out.length) throw new Error(`No cards with images in ${from}`)
  return out
}

function link(src: string, dst: string) {
  try {
    fs.linkSync(src, dst)
  } catch {
    fs.copyFileSync(src, dst)
  }
}

async function seed(n: number, tpl: Template[]) {
  const name = `stress-${n}`
  try {
    Project.removeFolder(name)
  } catch {
    /* not there */
  }
  const p = Project.create(name)
  // The shared originals and the template thumbnails.
  for (const t of tpl) {
    const dst = path.join(p.folder, t.file)
    if (!fs.existsSync(dst)) link(path.join(from, t.file), dst)
  }
  const insertImage = p.db.prepare('INSERT INTO images (id, stack, file, w, h, op, parents, prompt, resolved, params, created) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
  const PER_FRAME = 40
  const COLS = 8
  const CELL_W = 360
  const CELL_H = 400
  const FRAME_W = COLS * CELL_W + 40
  const FRAME_H = (PER_FRAME / COLS) * CELL_H + 40
  const FRAMES_PER_ROW = Math.ceil(Math.sqrt(n / PER_FRAME))
  const now = Date.now()
  tx(p.db, () => {
    for (let i = 0; i < n; i++) {
      const f = Math.floor(i / PER_FRAME)
      const fx = (f % FRAMES_PER_ROW) * (FRAME_W + 200)
      const fy = Math.floor(f / FRAMES_PER_ROW) * (FRAME_H + 200)
      if (i % PER_FRAME === 0) p.upsertFrame({ id: `f${f}`, name: `Frame ${f + 1}`, x: fx, y: fy, w: FRAME_W, h: FRAME_H })
      const k = i % PER_FRAME
      const t = tpl[i % tpl.length]
      const img = newId()
      const stack = p.insertStack(`card_${i}`, {
        kind: 'image',
        label: `${t.label} ${i + 1}`,
        active_image: img,
        x: fx + 20 + (k % COLS) * CELL_W,
        y: fy + 20 + Math.floor(k / COLS) * CELL_H,
        w: t.w,
        h: t.h,
        frame: `f${f}`,
        sort: i,
        created: now + i,
      })
      insertImage.run(img, stack.id, t.file, t.imgW, t.imgH, t.op, '[]', '', '', '{}', now + i)
      link(path.join(from, t.thumb), path.join(p.folder, 'thumbs', `${img}.webp`))
    }
  })
  console.log(`${name}: ${n} cards in ${Math.ceil(n / PER_FRAME)} frames → ${p.folder}`)
}

const tpl = templates()
console.log(`${tpl.length} template images from ${from}`)
for (const n of sizes) await seed(n, tpl)
console.log(`Done. Library: ${process.env.ASSET_STUDIO_HOME}`)
