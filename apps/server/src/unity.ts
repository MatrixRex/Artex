/** Unity Link: a card replaces a texture in a Unity project, and Unity sends back how the game camera sees it.
 *
 *  - A card is linked to an existing texture file under a Unity project's Assets folder (data.unity). The original is
 *    copied into the Artex project once (unity/originals) before it is first replaced.
 *  - Send (and, with auto on, every new current version) writes the card's picture over that file: same format
 *    (.png, .jpg, .tga) and the same pixel size as the original (center-cropped when the aspect differs).
 *  - The Unity side is one editor script (unityScript.ts), installed into Assets/Editor/Artex when a card is linked. It
 *    asks Artex for sends to its project every second, reimports the texture, renders the camera tagged MainCamera at
 *    the Game view's size and posts the PNG back. Tools > Artex > Capture Game View sends one by hand.
 *  - A capture lands as a new version on the card's "· Unity" card beside it. With review on, it also goes to the
 *    card's chat with a question, so the agent compares it and proposes the next edit.
 *  - Auto-iterate (rounds): the edit the chat proposes runs by itself; its new version is sent, captured and asked about
 *    again, until the rounds are used up or the chat says the texture matches (it proposes no edit). With colour hold
 *    (on when it starts) each new version is first colour-matched to the version the loop started from, as a version
 *    of its own, so the next edit starts from it and image-model colour drift does not add up.
 */
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { chatOf, linkedCards, replyInChat, startAnswer } from './chat.ts'
import { events } from './events.ts'
import { exportData } from './export.ts'
import { cardSize, placeNextTo } from './layout.ts'
import { lib } from './library.ts'
import { NotFound, Project, type StackRow } from './project.ts'
import { startRun } from './recipes.ts'
import { holdColour } from './colorHold.ts'
import { UNITY_SCRIPT, UNITY_SCRIPT_VERSION } from './unityScript.ts'

export interface UnityLink {
  /** The texture file it replaces (absolute). */
  path: string
  /** The Unity project the file is in (absolute). */
  root: string
  /** The original's pixel size: what is written. */
  w: number
  h: number
  alpha: boolean
  /** Send every new current version. */
  auto: boolean
  /** Ask the card's chat about each capture. */
  review: boolean
  /** Auto-iterate: edits the chat proposes after a capture run by themselves, this many more times. */
  rounds?: number
  /** Colour hold: each new version is pulled back to this version's overall colour (colorHold.ts) before it is sent, so
   *  repeated edits do not drift warm and yellow. Set to the current version when auto-iterate starts. */
  anchor?: string
  /** The capture question the loop waits on an answer to: the chat and when it was asked. */
  waiting?: { chat: string; at: number }
  /** What was last written over the file (stampOf). */
  sent?: string
  /** The card the captures land on. */
  capture?: string
  /** The chat captures are asked about in: picked once (chatFor), then kept while it is on the board. */
  chat?: string
}

const FORMATS = ['.png', '.jpg', '.jpeg', '.tga']
/** A send Unity took but did not answer: given up after this. */
const SENT_TIMEOUT = 90_000
/** Unity counts as connected this long after it last asked. */
const SEEN_FOR = 5_000

lib.exec(`CREATE TABLE IF NOT EXISTS unity_sends (
  id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, stack TEXT NOT NULL, image TEXT NOT NULL,
  path TEXT NOT NULL, root TEXT NOT NULL, asset TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
  error TEXT NOT NULL DEFAULT '', created REAL NOT NULL, updated REAL NOT NULL)`)

interface SendRow {
  id: number
  project: string
  stack: string
  image: string
  path: string
  root: string
  asset: string
  status: 'pending' | 'sent' | 'done' | 'failed' | 'replaced'
  created: number
}

let serverPort = 5360
/** Unity editors that asked lately: project folder (lowercase) → when and which. */
const seen = new Map<string, { at: number; unity: string; product: string }>()

const key = (root: string) => path.resolve(root).toLowerCase()

export interface UnityStatus {
  /** Unity projects whose editor asked in the last few seconds. */
  editors: { root: string; unity: string; product: string }[]
}

export function unityStatus(): UnityStatus {
  const now = Date.now()
  return { editors: [...seen.entries()].filter(([, v]) => now - v.at < SEEN_FOR).map(([root, v]) => ({ root, unity: v.unity, product: v.product })) }
}

const connected = (root: string) => now() - (seen.get(key(root))?.at ?? 0) < SEEN_FOR
const now = () => Date.now()

export function linkOf(s: StackRow | null | undefined): UnityLink | null {
  const u = (s?.data as { unity?: UnityLink } | undefined)?.unity
  return u && typeof u.path === 'string' && u.path ? u : null
}

/** The Unity project a file is in: the folder above it with Assets and ProjectSettings, the file under Assets. */
export function unityRootOf(file: string) {
  const abs = path.resolve(file)
  for (let dir = path.dirname(abs); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'Assets')) && fs.existsSync(path.join(dir, 'ProjectSettings'))) {
      const rel = path.relative(path.join(dir, 'Assets'), abs)
      if (rel.startsWith('..') || path.isAbsolute(rel)) break
      return { root: dir, asset: `Assets/${rel.split(path.sep).join('/')}` }
    }
    if (path.dirname(dir) === dir) break
  }
  throw new Error('Pick a texture inside a Unity project (its Assets folder)')
}

/** A .tga's size and alpha from its header (sharp does not read TGA). */
function tgaInfo(buf: Buffer) {
  if (buf.length < 18) throw new Error('Not a TGA file')
  return { w: buf.readUInt16LE(12), h: buf.readUInt16LE(14), alpha: buf[16] === 32 || (buf[17] & 0x0f) > 0 }
}

async function fileInfo(file: string) {
  if (path.extname(file).toLowerCase() === '.tga') return tgaInfo(fs.readFileSync(file))
  const m = await sharp(file).metadata()
  if (!m.width || !m.height) throw new Error('Not an image')
  return { w: m.width, h: m.height, alpha: !!m.hasAlpha }
}

/** Uncompressed 32-bit TGA, top-left origin. */
function tga(rgba: Buffer, w: number, h: number) {
  const out = Buffer.alloc(18 + w * h * 4)
  out[2] = 2
  out.writeUInt16LE(w, 12)
  out.writeUInt16LE(h, 14)
  out[16] = 32
  out[17] = 0x28
  for (let i = 0; i < w * h; i++) {
    const s = i * 4, d = 18 + i * 4
    out[d] = rgba[s + 2]
    out[d + 1] = rgba[s + 1]
    out[d + 2] = rgba[s]
    out[d + 3] = rgba[s + 3]
  }
  return out
}

/** What the card shows, as a text that changes whenever the picture written would: its current version, that
 *  version's file (a crop points it at a new one) and the card's live effects. */
export function stampOf(p: Project, s: StackRow) {
  const img = s.active_image ? p.image(s.active_image) : null
  return img ? `${img.id}|${img.file}|${JSON.stringify((s.data as { effects?: unknown }).effects ?? null)}` : ''
}

/** The card's picture as the linked file's bytes (as Export makes it, with live effects): its format, size and alpha. */
async function encode(p: Project, imageId: string, u: UnityLink) {
  let pipe = sharp(await exportData(p, imageId, 'png')).rotate().resize(u.w, u.h, { fit: 'cover', position: 'centre' })
  const ext = path.extname(u.path).toLowerCase()
  if (ext === '.tga') {
    const { data, info } = await pipe.ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    if (!u.alpha) for (let i = 3; i < data.length; i += 4) data[i] = 255
    return tga(data, info.width, info.height)
  }
  if (ext === '.jpg' || ext === '.jpeg') return pipe.flatten({ background: '#000' }).jpeg({ quality: 95 }).toBuffer()
  pipe = u.alpha ? pipe.ensureAlpha() : pipe.removeAlpha()
  return pipe.png().toBuffer()
}

/** Write next to the file and rename over it, so Unity never reads half a file (a name Unity ignores: '.' and '~'). */
function replaceFile(file: string, data: Buffer) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.artex~`)
  fs.writeFileSync(tmp, data)
  fs.renameSync(tmp, file)
}

/** Put the editor script into the Unity project (again when Artex has a newer one). */
export function installScript(root: string) {
  const file = path.join(root, 'Assets', 'Editor', 'Artex', 'ArtexLink.cs')
  try {
    if (fs.readFileSync(file, 'utf8').includes(`ArtexLink v${UNITY_SCRIPT_VERSION} `)) return false
  } catch {
    /* not there yet */
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, UNITY_SCRIPT.replace('{{PORT}}', String(serverPort)))
  return true
}

function setStatus(p: Project, stack: string, text: string) {
  if (p.stack(stack)) p.updateStack(stack, { data: { unity_status: text } })
}

/** Link a card to a texture file (or change auto/review; path null unlinks). Linking sends the card right away. */
export async function linkToUnity(p: Project, stackId: string, o: { path?: string | null; auto?: boolean; review?: boolean; rounds?: number; hold?: boolean }) {
  const s = p.stack(stackId)
  if (!s) throw new NotFound('No such card')
  const cur = linkOf(s)
  if (o.path === null) {
    p.updateStack(s.id, { data: { unity: undefined, unity_status: undefined } })
    p.touch()
    return null
  }
  let u: UnityLink
  if (o.path && (!cur || path.resolve(o.path) !== path.resolve(cur.path))) {
    const file = path.resolve(o.path)
    if (!FORMATS.includes(path.extname(file).toLowerCase())) throw new Error('Unity Link replaces .png, .jpg and .tga textures')
    if (!fs.existsSync(file)) throw new Error(`No file "${file}"`)
    const { root } = unityRootOf(file)
    const info = await fileInfo(file)
    // The original, once, before anything is written over it.
    const keep = path.join(p.folder, 'unity', 'originals', `${s.id}_${path.basename(file)}`)
    if (!fs.existsSync(keep)) {
      fs.mkdirSync(path.dirname(keep), { recursive: true })
      fs.copyFileSync(file, keep)
    }
    u = { path: file, root, ...info, auto: o.auto ?? cur?.auto ?? true, review: o.review ?? cur?.review ?? false, capture: cur?.capture }
    installScript(root)
  } else if (cur) {
    u = { ...cur, ...(o.auto !== undefined ? { auto: !!o.auto } : {}), ...(o.review !== undefined ? { review: !!o.review } : {}) }
  } else throw new Error('Pick the texture to replace')
  // Auto-iterate needs the chat review and the sends; turning review off stops it.
  const start = o.rounds !== undefined && o.rounds > 0
  if (o.rounds !== undefined) u = { ...u, rounds: Math.max(0, Math.min(20, Math.round(o.rounds) || 0)), waiting: undefined }
  if (start) u = { ...u, review: true, auto: true, anchor: o.hold === false ? undefined : s.active_image || undefined }
  else if (o.rounds === 0) u = { ...u, anchor: undefined }
  if (o.hold !== undefined && !start) u = { ...u, anchor: o.hold ? u.anchor || s.active_image || undefined : undefined }
  if (o.review === false) u = { ...u, rounds: 0, waiting: undefined }
  p.updateStack(s.id, { data: { unity: u, ...(o.rounds !== undefined ? { unity_status: start ? `Auto-iterating: ${u.rounds} rounds` : 'Auto-iterate stopped' } : {}) } })
  // Starting the loop: a fresh capture of what is in the game now.
  if (start && u.path === cur?.path) {
    await sendToUnity(p, s.id)
    return u
  }
  // A new texture is sent now (the send marks the version sent, so auto does not send it again).
  if (u.path !== cur?.path) await sendToUnity(p, s.id)
  else p.touch()
  return u
}

/** Write the card's current version over its texture and ask Unity to reimport and capture. */
export async function sendToUnity(p: Project, stackId: string) {
  const s = p.stack(stackId)
  const u = linkOf(s)
  if (!s || !u) throw new Error('Link the card to a Unity texture first')
  if (!s.active_image) throw new Error('The card has no picture')
  const { root, asset } = unityRootOf(u.path)
  replaceFile(u.path, await encode(p, s.active_image, u))
  const t = now()
  lib.prepare("UPDATE unity_sends SET status = 'replaced', updated = ? WHERE path = ? AND status = 'pending'").run(t, u.path)
  lib.prepare('INSERT INTO unity_sends (project, stack, image, path, root, asset, created, updated) VALUES (?,?,?,?,?,?,?,?)').run(p.id, s.id, s.active_image, u.path, root, asset, t, t)
  p.updateStack(s.id, { data: { unity: { ...u, sent: stampOf(p, s) }, unity_status: connected(root) ? 'Sent to Unity' : 'Written: waiting for Unity to capture' } })
  p.touch()
}

/** Unity asking for its next send (and saying it is there). */
export function nextForUnity(root: string, info: { unity?: string; product?: string }) {
  if (!root) throw new Error('Which Unity project?')
  seen.set(key(root), { at: now(), unity: String(info.unity ?? ''), product: String(info.product ?? '') })
  const rows = lib.prepare("SELECT * FROM unity_sends WHERE status = 'pending' ORDER BY id").all() as unknown as SendRow[]
  const row = rows.find((r) => key(r.root) === key(root))
  if (!row) return {}
  lib.prepare("UPDATE unity_sends SET status = 'sent', updated = ? WHERE id = ?").run(now(), row.id)
  touchStatus(row, 'Reimporting in Unity…')
  return { id: String(row.id), asset: row.asset }
}

function touchStatus(row: Pick<SendRow, 'project' | 'stack'>, text: string) {
  try {
    const p = Project.get(row.project)
    setStatus(p, row.stack, text)
    p.touch()
  } catch (e) {
    if (!(e instanceof NotFound)) throw e
  }
}

/** Unity could not do a send. */
export function unityFailed(id: string, error: string) {
  const row = lib.prepare('SELECT * FROM unity_sends WHERE id = ?').get(Number(id)) as SendRow | undefined
  if (!row) return
  lib.prepare("UPDATE unity_sends SET status = 'failed', error = ?, updated = ? WHERE id = ?").run(error.slice(0, 500), now(), row.id)
  touchStatus(row, `Unity: ${error.slice(0, 160)}`)
}

/** A capture from Unity: for a send (id), or by hand from the editor (the project's latest send). */
export async function landCapture(png: Buffer, o: { id?: string; root?: string }) {
  let row: SendRow | undefined
  if (o.id) row = lib.prepare('SELECT * FROM unity_sends WHERE id = ?').get(Number(o.id)) as SendRow | undefined
  else if (o.root) row = (lib.prepare('SELECT * FROM unity_sends ORDER BY id DESC LIMIT 200').all() as unknown as SendRow[]).find((r) => key(r.root) === key(o.root!))
  if (!row) throw new Error('Send a card to this Unity project from Artex first')
  const p = Project.get(row.project)
  const s = p.stack(row.stack)
  const u = linkOf(s)
  if (!s || !u) throw new Error('The card is no longer linked')
  lib.prepare("UPDATE unity_sends SET status = 'done', updated = ? WHERE id = ?").run(now(), row.id)

  // The card the captures land on: made beside the texture card the first time (again if it was deleted).
  let cap = u.capture ? p.stack(u.capture) : null
  if (!cap || cap.hidden) {
    cap = p.insertStack(`${s.label || s.id} unity`, { kind: 'image', label: `${s.label || 'Texture'} · Unity`, origin: s.id })
  }
  const shown = o.id ? row.image : s.active_image
  const v = await p.addImage({
    data: png, op: 'import', stack: cap.id, parents: shown ? [shown] : [],
    prompt: `Unity Game view with "${s.label || s.id}" as ${row.asset}`,
    params: { unity: { card: s.id, texture: shown, asset: row.asset, by: o.id ? 'send' : 'hand' } },
  })
  const first = !cap.active_image
  p.updateStack(cap.id, { active_image: v.id })
  if (first) {
    const size = cardSize(v.w, v.h)
    p.updateStack(cap.id, size)
    placeNextTo(p, s.id, { id: cap.id, ...size })
  }
  const looping = (u.rounds ?? 0) > 0
  p.updateStack(s.id, { data: { unity: { ...u, capture: cap.id, waiting: undefined }, unity_status: 'Captured in Unity' } })
  p.touch()

  if (u.review) {
    const label = p.stack(cap.id)!.label
    const question = looping
      ? `This is how "${s.label || 'the texture'}" looks in the game (the Unity Game view, "${label}"). Compare it with what we are going for. If it still needs work, propose the next edit of the texture as a run plan (it runs by itself). If it matches well enough, say so and propose no plan.${u.anchor ? ' The overall colour balance is held to the starting version after every edit, so do not ask for overall warmer, yellower, brighter or more saturated colour: change shapes, wear, strokes and local colour instead.' : ''}`
      : `This is how "${s.label || 'the texture'}" looks in the game (the Unity Game view, "${label}"). Compare it with what we are going for and say what to change in the texture.`
    const pinned = u.chat ? p.stack(u.chat) : null
    const chat = pinned && !pinned.hidden && pinned.kind === 'chat' ? pinned : chatFor(p, s.id)
    let asked = ''
    try {
      if (chat && !chat.busy) {
        replyInChat(p, chat.id, question, [cap.id])
        asked = chat.id
      } else if (!chat) asked = startAnswer(p, { question, images: [v.id, s.active_image], stacks: [cap.id, s.id], anchor: s.id })
    } catch (e) {
      console.log(`[unity] could not ask the chat: ${(e as Error).message}`)
    }
    if (asked) {
      p.updateStack(s.id, { data: { unity: { ...linkOf(p.stack(s.id))!, chat: asked } } })
      p.touch()
    }
    if (looping) {
      const cur = linkOf(p.stack(s.id))!
      p.updateStack(s.id, {
        data: asked
          ? { unity: { ...cur, waiting: { chat: asked, at: now() - 1 } }, unity_status: `Auto-iterating: asking the chat (${u.rounds} left)` }
          : { unity: { ...cur, rounds: 0 }, unity_status: 'Auto-iterate stopped: the chat was busy' },
      })
      p.touch()
    }
  }
  return { card: cap.id, image: v.id }
}

/** The card's chat: the one made beside it, else the latest chat it was made or talked about in (a run from a chat's
 *  plan links the cards it made), so a capture lands in the conversation the texture is being iterated in. */
function chatFor(p: Project, card: string) {
  const own = chatOf(p, card)
  if (own) return own
  const last = (c: StackRow) => Math.max(c.created, ...(c.data.thread ?? []).map((m) => m.created || 0))
  return p.stacks({ kind: 'chat' }).filter((c) => linkedCards(p, c).some((x) => x.id === card)).sort((a, b) => last(b) - last(a))[0] ?? null
}

const holding = new Set<string>()

/** A version pulled back to the anchor's overall colour, made the card's current version. */
async function holdVersion(p: Project, stack: string, imageId: string, anchorId: string) {
  const img = p.image(imageId), anc = p.image(anchorId)
  if (!img) return
  if (!anc) {
    const u = linkOf(p.stack(stack))
    if (u) p.updateStack(stack, { data: { unity: { ...u, anchor: undefined } } })
    p.touch()
    return
  }
  const { png, drift } = await holdColour(p.imagePath(img), p.imagePath(anc))
  const v = await p.addImage({
    data: png, op: 'edit', stack, parents: [img.id],
    prompt: `Colours held to the start version (drift ${drift.toFixed(1)})`,
    params: { held: { from: img.id, anchor: anc.id, drift: Math.round(drift * 10) / 10 } },
  })
  if (p.stack(stack)?.active_image === img.id) p.updateStack(stack, { active_image: v.id })
  p.touch()
}

/** Auto: a linked card whose current version changed is sent (an image being made is not current until it is done). */
function autoSend(projectId: string) {
  let p: Project
  try {
    p = Project.get(projectId)
  } catch {
    return
  }
  const rows = p.db.prepare(`SELECT id FROM stacks WHERE hidden = 0 AND data LIKE '%"unity":%'`).all() as { id: string }[]
  for (const { id } of rows) {
    const s = p.stack(id)
    const u = linkOf(s)
    const stamp = s ? stampOf(p, s) : ''
    if (!s || !u?.auto || s.busy || !stamp || stamp === u.sent) continue
    // Colour hold: a new version is first pulled back to the anchor's colour (a version of its own), which is then sent.
    const img = p.image(s.active_image)
    if (u.anchor && img && img.id !== u.anchor && !img.params.held) {
      if (holding.has(s.id)) continue
      holding.add(s.id)
      holdVersion(p, s.id, img.id, u.anchor)
        .catch((e) => {
          console.log(`[unity] colour hold ${s.id}: ${(e as Error).message}`)
          setStatus(p, s.id, `Colour hold failed: ${(e as Error).message}`)
          p.touch()
        })
        .finally(() => holding.delete(s.id))
      continue
    }
    // Mark it first: the send touches the project, which comes back here.
    p.updateStack(s.id, { data: { unity: { ...u, sent: stamp } } })
    sendToUnity(p, s.id).catch((e) => {
      console.log(`[unity] ${s.id}: ${(e as Error).message}`)
      setStatus(p, s.id, `Not sent: ${(e as Error).message}`)
      p.touch()
    })
  }
}

/** Auto-iterate: when the chat has answered a capture question, run the edit it proposed (one round), or stop when it
 *  proposed none (it says the texture matches) or the answer failed. */
function autoRun(p: Project) {
  const rows = p.db.prepare(`SELECT id FROM stacks WHERE hidden = 0 AND data LIKE '%"waiting":%'`).all() as { id: string }[]
  for (const { id } of rows) {
    const s = p.stack(id)
    const u = linkOf(s)
    if (!s || !u?.waiting) continue
    const chat = p.stack(u.waiting.chat)
    const stop = (why: string) => {
      p.updateStack(s.id, { data: { unity: { ...u, rounds: 0, waiting: undefined }, unity_status: why } })
      p.touch()
    }
    if (!chat || chat.hidden) {
      stop('Auto-iterate stopped: the chat is gone')
      continue
    }
    if (chat.busy) continue
    const thread = chat.data.thread ?? []
    const i = thread.length - 1
    const answer = thread[i]
    if (chat.error && (!answer || answer.role !== 'agent' || answer.created < u.waiting.at)) {
      stop(`Auto-iterate stopped: ${chat.error.slice(0, 120)}`)
      continue
    }
    if (!answer || answer.role !== 'agent' || answer.created < u.waiting.at) continue
    if (!answer.plan?.steps?.length) {
      stop('Auto-iterate done: the chat proposed no further edit')
      continue
    }
    const ask = thread.slice(0, i).reverse().find((m) => m.role === 'you')?.text ?? ''
    const left = Math.max(0, (u.rounds ?? 1) - 1)
    p.updateStack(s.id, { data: { unity: { ...u, rounds: left, waiting: undefined }, unity_status: `Auto-iterating: running "${answer.plan.name}" (${left} left after this)` } })
    p.touch()
    startRun(p, { name: answer.plan.name, steps: answer.plan.steps as never, input: ask, chat: chat.id, maxImages: answer.plan.maxImages }).catch((e) => {
      console.log(`[unity] auto-iterate ${s.id}: ${(e as Error).message}`)
      stop(`Auto-iterate stopped: ${(e as Error).message}`)
    })
  }
}

/** Sends Unity took and never answered (it closed, or the script failed) are given up. */
function expire() {
  const old = lib.prepare("SELECT * FROM unity_sends WHERE status = 'sent' AND updated < ?").all(now() - SENT_TIMEOUT) as unknown as SendRow[]
  for (const row of old) {
    lib.prepare("UPDATE unity_sends SET status = 'failed', error = 'no answer', updated = ? WHERE id = ?").run(now(), row.id)
    touchStatus(row, 'Unity did not send a capture back')
  }
}

export function startUnityLink(port: number) {
  serverPort = port
  // Sends left pending from a run before were never taken; the files are written, so a new send is one click.
  lib.prepare("UPDATE unity_sends SET status = 'failed', error = 'Artex restarted', updated = ? WHERE status = 'sent'").run(now())
  const busy = new Set<string>()
  events.on((e) => {
    if (e.type !== 'project' || busy.has(e.project)) return
    busy.add(e.project)
    // After the change that touched it is written (the touch comes before the caller returns).
    setTimeout(() => {
      busy.delete(e.project)
      autoSend(e.project)
      try {
        autoRun(Project.get(e.project))
      } catch {
        /* the project is gone */
      }
    }, 300)
  })
  setInterval(expire, 15_000).unref()
}
