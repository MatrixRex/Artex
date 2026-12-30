/** 3D model cards (docs/card-system.md §3.6): a version is a .glb / .gltf (media.files.model) with a poster rendered from
 *  it by the browser (three.js; the server does no 3D). Import (a dropped file, also into an empty card), Set poster (a
 *  new version: same model, the view rendered and its camera kept), Render (a new image card from it), Render views (the
 *  4-view turnaround as image cards) and a generated model landing as a model card (model3d.ts). */
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_MODEL_LOOK, modelMeta, type ModelCamera, type ModelLook, type ModelMeta } from '@studio/core'
import { placeBeside, placeLoose, versionCardSize } from './layout.ts'
import { newId, type Project, type StackRow } from './project.ts'
import { fillKind, isEmpty } from './emptyCard.ts'

const MAX = 1024 * 1024 * 1024

/** The extension of a model file (by type, else by name). */
export function modelExt(type: string, name: string) {
  const e = type === 'model/gltf-binary' ? '.glb' : type === 'model/gltf+json' ? '.gltf' : path.extname(name).toLowerCase()
  if (e !== '.glb' && e !== '.gltf') throw new Error('Only .glb and .gltf models can be imported')
  return e
}

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const vec = (v: unknown, d: [number, number, number]): [number, number, number] => (Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(x)) ? (v as [number, number, number]) : d)

function cleanCamera(c: Partial<ModelCamera> | null | undefined): ModelCamera | undefined {
  if (!c) return undefined
  return { position: vec(c.position, [0, 0, 5]), target: vec(c.target, [0, 0, 0]), fov: Math.max(5, Math.min(120, num(c.fov, 35))) }
}

const LOOKS = { lighting: ['studio', 'soft', 'dramatic'], shading: ['lit', 'shaded', 'unlit'], backdrop: ['transparent', 'grey', 'dark'], cavityType: ['both', 'screen', 'world'] } as const
function cleanLook(l: Partial<ModelLook> | null | undefined): ModelLook | undefined {
  if (!l || typeof l !== 'object') return undefined
  const pick = <K extends 'lighting' | 'shading' | 'backdrop' | 'cavityType'>(k: K) =>
    ((LOOKS[k] as readonly string[]).includes(String(l[k])) ? l[k] : DEFAULT_MODEL_LOOK[k]) as ModelLook[K]
  const cavity = typeof l.cavity === 'number' && Number.isFinite(l.cavity) ? Math.max(0, Math.min(1, l.cavity)) : DEFAULT_MODEL_LOOK.cavity
  return { lighting: pick('lighting'), shading: pick('shading'), backdrop: pick('backdrop'), cavity, cavityType: pick('cavityType') }
}

const cleanMeta = (m: Partial<ModelMeta>): ModelMeta => {
  const out: ModelMeta = { polycount: Math.round(num(m.polycount)), meshes: Math.round(num(m.meshes)), materials: Math.round(num(m.materials)), size: vec(m.size, [0, 0, 0]) }
  const cam = cleanCamera(m.camera)
  if (cam) out.camera = cam
  const look = cleanLook(m.look)
  if (look) out.look = look
  if (m.posterFromSource) out.posterFromSource = true
  return out
}

/** The card's properties from what the file holds (polycount, size in metres, materials), keeping ones already set. */
function propsFrom(s: StackRow, m: ModelMeta) {
  const props = { ...s.data.props }
  if (m.polycount && props.polycount == null) props.polycount = m.polycount
  const long = Math.max(...m.size)
  if (long > 0 && props.size_m == null) props.size_m = Math.round(long * 100) / 100
  if (m.materials && props.materials == null) props.materials = m.materials
  return props
}

/** A dropped model: a new model card (or an empty card filled), the poster rendered by the browser. */
export async function importModel(p: Project, f: { model: Buffer; ext: string; name: string; poster: Buffer; meta: Partial<ModelMeta> }, o: { at?: { x: number; y: number }; into?: string } = {}) {
  if (f.model.length > MAX) throw new Error('That model is too large (over 1 GB)')
  const file = `images/${newId()}${f.ext}`
  fs.writeFileSync(path.join(p.folder, file), f.model)
  const meta = cleanMeta(f.meta)
  const name = f.name.replace(/\.[^.]+$/, '') || 'model'
  const into = o.into ? p.stack(o.into) : null
  const s: StackRow = isEmpty(into) ? into : p.insertStack(name, { kind: 'model', label: name })
  const img = await p.addImage({ data: f.poster, op: 'import', stack: s.id, params: { name: f.name }, media: { type: 'model', files: { model: file }, meta: { ...meta } } })
  const size = versionCardSize(img)
  if (isEmpty(into)) {
    fillKind(p, into, 'model')
    const cx = (into.x ?? 0) + (into.w ?? size.w) / 2
    const cy = (into.y ?? 0) + (into.h ?? size.h) / 2
    p.updateStack(s.id, { active_image: img.id, ...size, x: Math.round(cx - size.w / 2), y: Math.round(cy - size.h / 2), ...(into.label && into.label !== 'Card' ? {} : { label: name }) })
  } else {
    p.updateStack(s.id, { active_image: img.id })
    placeLoose(p, [{ id: s.id, ...size }], o.at && { x: o.at.x - size.w / 2, y: o.at.y - size.h / 2 })
  }
  p.updateStack(s.id, { data: { props: propsFrom(p.stack(s.id)!, meta) } })
  p.touch()
  return s.id
}

function current(p: Project, stack: string) {
  const s = p.stack(stack)
  const img = s?.active_image ? p.image(s.active_image) : null
  const meta = modelMeta(img?.media)
  if (!s || !img || !meta) throw new Error('Not a 3D model card')
  return { s, img, meta }
}

/** Set poster (or leaving the 3D view elsewhere, 'View'): a new version with the same model, the view rendered as its
 *  poster and that camera kept. */
export async function setModelPoster(p: Project, stack: string, poster: Buffer, camera: Partial<ModelCamera>, stats?: Partial<ModelMeta>, prompt = 'New poster') {
  const { s, img, meta } = current(p, stack)
  const next = cleanMeta({ ...meta, ...(stats ?? {}), camera: cleanCamera(camera), posterFromSource: false })
  const v = await p.addImage({ data: poster, op: 'poster', stack, parents: [img.id], prompt, media: { ...img.media!, meta: { ...next } } })
  p.updateStack(stack, { active_image: v.id, data: { props: propsFrom(s, next) } })
  p.touch()
  return v.id
}

/** Render: new image cards beside the model from renders the browser made (one, or the 4 sides of Render views). */
export async function renderModelCards(p: Project, stack: string, renders: { png: Buffer; label: string }[]) {
  const { s, img } = current(p, stack)
  const ids: string[] = []
  for (const r of renders) {
    const n = p.insertStack(`${s.label || s.id} ${r.label}`, { kind: 'image', label: `${s.label || '3D model'} · ${r.label}`, origin: s.id })
    const v = await p.addImage({ data: r.png, op: 'render', stack: n.id, parents: [img.id], prompt: `Render: ${r.label}` })
    p.updateStack(n.id, { active_image: v.id })
    ids.push(n.id)
    placeBeside(p, s.id, [{ id: n.id, ...versionCardSize(v) }])
  }
  p.touch()
  return ids
}

/** The model files of cards, named after them (one alone, several zipped). */
export function modelFiles(p: Project, stackIds: string[]) {
  const used = new Set<string>()
  const files: { name: string; data: Buffer }[] = []
  for (const id of stackIds) {
    const s = p.stack(id)
    const img = s?.active_image ? p.image(s.active_image) : null
    const file = img?.media?.type === 'model' ? img.media.files.model : ''
    if (!s || !file) continue
    const base = (s.label || s.id).replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 60) || 'model'
    let name = `${base}${path.extname(file)}`
    for (let k = 2; used.has(name); k++) name = `${base}_${k}${path.extname(file)}`
    used.add(name)
    files.push({ name, data: fs.readFileSync(path.join(p.folder, file)) })
  }
  if (!files.length) throw new Error('No 3D model to export')
  return files
}

/** Land a generated .glb buffer: beside `source` when made from an image card, or into an existing
 *  placeholder `stack` (text-to-3D). Uses a temporary poster with `posterFromSource: true` so the browser renders
 *  the real 3D poster when it appears on screen. */
export async function landModel(
  p: Project,
  o: { glb: Buffer; prompt: string; source?: string; stack?: string; placeholderPng?: Buffer },
) {
  const file = `images/${newId()}.glb`
  fs.writeFileSync(path.join(p.folder, file), o.glb)
  const meta: ModelMeta = { polycount: 0, meshes: 0, materials: 0, size: [0, 0, 0], posterFromSource: true }
  if (o.source) {
    const s = p.stack(o.source)
    if (!s?.active_image) return null
    const pic = p.image(s.active_image)!
    const n = p.insertStack(`${s.label || s.id} 3d`, { kind: 'model', label: `${s.label || 'Image'} · 3D`, origin: s.id })
    const v = await p.addImage({
      data: Buffer.alloc(0),
      file: pic.file,
      op: 'import',
      stack: n.id,
      parents: [pic.id],
      prompt: o.prompt,
      params: { solid: true },
      media: { type: 'model', files: { model: file }, meta: { ...meta } },
    })
    p.updateStack(n.id, { active_image: v.id })
    placeBeside(p, s.id, [{ id: n.id, ...versionCardSize(v) }])
    p.touch()
    return n.id
  }
  if (o.stack) {
    const cur = p.stack(o.stack)
    if (!cur) return null
    const v = await p.addImage({
      data: o.placeholderPng ?? Buffer.alloc(0),
      op: 'generate',
      stack: cur.id,
      prompt: o.prompt,
      params: { solid: true },
      media: { type: 'model', files: { model: file }, meta: { ...meta } },
    })
    const size = versionCardSize(v)
    const x = cur.x != null && cur.w ? cur.x + (cur.w - size.w) / 2 : cur.x
    p.updateStack(cur.id, { active_image: v.id, busy: false, status: '', error: '', ...size, x })
    p.touch()
    return cur.id
  }
  return null
}
