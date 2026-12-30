/** Seamless texture extractor (/texture in the prompt bar):
 *  - With marks on the picture: reads the marked area and generates a flat, 1:1 seamless tileable texture of it.
 *  - Without marks: opens a chat beside the reference card, describes what the AI sees in the reference, and suggests
 *    surfaces/materials that could be turned into seamless textures (with one-click action chips to extract them). */
import fs from 'node:fs'
import { CHAT_W, chatOf, chatSize, cleanActions, push, shown, threadOf } from './chat.ts'
import { visionImage } from './edit.ts'
import { SEAMLESS_TEXTURE, type GenPayload } from './gen.ts'
import { decodeDataUrl } from './imaging.ts'
import { cardSize, placeBeside, placeNextTo } from './layout.ts'
import { getSettings } from './library.ts'
import type { Project } from './project.ts'
import { queue } from './queue.ts'
import { askJson } from './ai/index.ts'

interface ExtractPayload {
  from: string
  source: string
  marks: string
  text: string
  styles?: string[]
  quality?: string
  model?: string
}

interface SuggestPayload {
  chat: string
  from: string
  source: string
  text: string
  styles?: string[]
  quality?: string
}

interface ExtractPlan {
  title?: string
  thinking?: string
  prompt?: string
}

interface SuggestReply {
  title?: string
  answer?: string
  actions?: unknown
}

// ---------------------------------------------------------------------------
// Marked area -> seamless 1:1 texture card
// ---------------------------------------------------------------------------

queue.register<ExtractPayload>('texture_extract', {
  async run(p, o) {
    const src = p.image(o.source)
    const srcFile = src && p.imagePath(src)
    const marksFile = p.imagePath(o.marks)
    if (!src || !srcFile || !fs.existsSync(srcFile)) throw new Error('That picture is gone')
    if (!marksFile || !fs.existsSync(marksFile)) throw new Error('The marked image is gone')
    const settings = getSettings()

    const { data } = await askJson<ExtractPlan>(
      'You are a senior game environment/texture artist. Image 1 is the reference picture. Image 2 is the same picture ' +
        'with coloured marks and notes drawn on it by the artist pointing to the area or surface to turn into a seamless ' +
        'tileable texture.\n' +
        (o.text ? `The artist also noted: "${o.text}"\n` : '') +
        'Look closely at the marked area in Image 2 and inspect that surface in Image 1: its materials, colours, grain, ' +
        'pattern, scale of details, wear, roughness, and debris. Write a prompt for a NEW image of ONLY that marked surface ' +
        'as a flat, seamless, tileable texture seen straight on (orthographic, edge to edge), with no objects, characters, ' +
        'perspective, scene lighting, or the drawn marks/notes themselves.\n' +
        'Return ONLY JSON: {"title": "2-4 word texture name, e.g. Mossy Cobblestone", ' +
        '"thinking": "1-3 short sentences on what you see in the marked area", ' +
        '"prompt": "40-110 word flat seamless tileable texture description"}',
      [await visionImage(srcFile), await visionImage(marksFile)],
    )

    const prompt = String(data.prompt ?? '').trim()
    if (!prompt) throw new Error('The agent wrote no texture description')
    const name = String(data.title ?? '').trim().slice(0, 40) || 'Seamless Texture'
    const thinking = String(data.thinking ?? '').trim()

    const n = p.insertStack(`${o.from}_texture`, {
      kind: 'image',
      label: name,
      description: thinking,
      busy: true,
      status: 'Queued',
      origin: o.from,
    })
    placeBeside(p, o.from, [{ id: n.id, ...cardSize(1024, 1024) }])
    p.touch()

    const payload: GenPayload = {
      stack: n.id,
      text: prompt,
      template: SEAMLESS_TEXTURE,
      refs: [src.id],
      aspect: '1:1',
      quality: o.quality || settings.quality,
      model: o.model,
      transparent: false,
      op: 'generate',
      seamless: true,
      styles: o.styles ?? [],
      display: o.text || name,
      input: o.text || '',
    }
    queue.enqueue(p, 'Texture', `${name} ready`, [{ type: 'generate', payload }])
  },
})

// ---------------------------------------------------------------------------
// No marks -> describe what AI sees and suggest seamless textures in chat
// ---------------------------------------------------------------------------

queue.register<SuggestPayload>('texture_suggest', {
  async run(p, o) {
    const chat = p.stack(o.chat)
    const src = p.image(o.source)
    const srcFile = src && p.imagePath(src)
    if (!chat || !src || !srcFile || !fs.existsSync(srcFile)) throw new Error('That picture is gone')

    p.updateStack(o.chat, { status: 'Inspecting…' })
    p.touch()
    const card = p.stack(o.from)
    const cardLabel = card?.label ? ` ("${card.label}")` : ''

    const { data } = await askJson<SuggestReply>(
      'You are a senior game environment/texture artist helping an artist extract seamless tileable textures from a ' +
        `reference image (card id "${o.from}"${cardLabel}). Look closely at the attached reference image.\n` +
        (o.text ? `The artist wrote: "${o.text}"\n` : 'The artist did not mark a specific area yet.\n') +
        '1. Briefly describe what you see in the reference image (scene, surfaces, materials, style, palette).\n' +
        '2. Suggest 2 to 5 specific surfaces or materials visible in the reference that would make great seamless, tileable ' +
        '1:1 game textures (a numbered list "1. ", "2. ", … with **bold** surface names and a short note on what each captures).\n' +
        '3. Ask the artist which one(s) they would like to turn into a seamless texture — they can click a suggestion below, ' +
        'reply with their choice or tweaks, or mark an area directly on the reference card and run /texture again.\n' +
        'Also return one-click "actions" (one per suggested texture, up to 5) so the artist can extract any of them immediately. ' +
        'Each action must be:\n' +
        '{"label": "Texture: <2-4 word name>", "steps": [{"type": "generate", "params": {"name": "<2-4 word name>", ' +
        '"prompt": "<40-110 word flat, orthographic, seamless tileable texture description of ONLY that surface as it looks in the reference: colours, materials, pattern, detail scale, wear, no objects/perspective/scene lighting>", ' +
        `"count": 1, "aspect": "1:1", "seamless": true, "transparent": false, "refs": "start"${o.quality ? `, "quality": "${o.quality}"` : ''}}}]}\n` +
        'Keep "answer" tight (80-220 words, plain text, no headings or tables).\n' +
        'Return ONLY JSON: {"title": "2-5 word chat title", "answer": "...", "actions": [...]}',
      [await visionImage(srcFile)],
    )

    const answer = String(data.answer ?? '').trim()
    if (!answer) throw new Error('The agent wrote no suggestions')
    const actions = cleanActions(data.actions)
    const s = p.stack(o.chat)
    if (!s) return

    const first = threadOf(s).filter((m) => m.role === 'agent').length === 0
    push(p, o.chat, {
      role: 'agent',
      text: answer,
      created: Date.now(),
      ...(actions.length ? { actions } : {}),
    })
    const size = chatSize(answer)
    const title = String(data.title ?? '').trim().slice(0, 60)
    p.updateStack(o.chat, {
      ...(first && title && (!s.label || s.label === 'Agent' || s.label === 'Texture Extractor') ? { label: title } : {}),
      description: answer,
      busy: false,
      status: '',
      error: '',
      ...(first ? { w: s.w ?? size.w, h: size.h } : {}),
    })
    p.touch()
  },
  fail(p, o, error) {
    p.updateStack(o.chat, { busy: false, status: '', error })
    p.touch()
  },
})

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** Extract a seamless texture from a card:
 *  - With marks: generates a 1:1 seamless texture of the marked area.
 *  - Without marks: opens/uses the card's chat to describe what the AI sees and suggest seamless textures. */
export async function extractTexture(
  p: Project,
  o: { stack: string; text?: string; marks?: string; styles?: string[]; quality?: string; model?: string },
): Promise<{ queued?: number; chat?: string }> {
  const s = p.stack(o.stack)
  if (!s?.active_image) throw new Error('This card has no picture')
  const text = (o.text ?? '').trim()

  if (o.marks) {
    const marksImg = await p.addImage({
      data: decodeDataUrl(o.marks),
      op: 'annotate',
      parents: [s.active_image],
      prompt: text,
    })
    const queued = queue.enqueue(p, 'Extract texture', `${s.label || 'Texture'} extracted`, [
      {
        type: 'texture_extract',
        payload: {
          from: s.id,
          source: s.active_image,
          marks: marksImg.id,
          text,
          styles: o.styles,
          quality: o.quality,
          model: o.model,
        } satisfies ExtractPayload,
      },
    ])
    return { queued }
  }

  const linked = chatOf(p, s.id)
  let chatId: string
  if (linked) {
    if (linked.busy) throw new Error('The agent is still answering')
    chatId = linked.id
  } else {
    const n = p.insertStack('chat', { kind: 'chat', label: 'Texture Extractor', origin: s.id })
    chatId = n.id
    placeNextTo(p, s.id, { id: chatId, w: CHAT_W, h: 440 })
  }

  push(p, chatId, {
    role: 'you',
    text: text || 'What surfaces do you see in this reference that could be turned into seamless textures?',
    cards: [s.id],
    images: shown(p, [s.id]),
    created: Date.now(),
  })
  p.updateStack(chatId, { busy: true, status: 'Queued', error: '' })
  p.touch()

  queue.enqueue(p, 'Suggest textures', 'Texture suggestions ready', [
    {
      type: 'texture_suggest',
      payload: {
        chat: chatId,
        from: s.id,
        source: s.active_image,
        text,
        styles: o.styles,
        quality: o.quality,
      } satisfies SuggestPayload,
    },
  ])
  return { chat: chatId }
}
