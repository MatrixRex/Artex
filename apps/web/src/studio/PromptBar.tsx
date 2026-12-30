import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeftRight, Bot, Box, Check, ChevronDown, Compass, Film, Loader2, MessageSquare, Palette, PenLine, PenTool, PersonStanding, Presentation, Repeat, RotateCcw, Scissors, ScrollText, Settings2, Shuffle, Sparkles, Star, Wand2, X } from 'lucide-react'
import clsx from 'clsx'
import { api, fileUrl } from '../lib/api'
import { ASPECTS, hasPoster, kindSpec, type Aspect, type BoardStack, type Preset } from '../lib/types'
import { attempt, useStudio } from './store'
import { ANIM_HINTS, BAR_COMMANDS, expandPresetText, presetInserter, setDraft, setEditing, toggleContext, toggleStyle, usePrompt, VARY_HINTS, type Draft } from './prompt'
import { cardTitle, marksOn } from './boardView'
import { modelChoices, useAi, useJob } from './ai'
import { Approximate, SetUpAi } from '../components/AiNotice'
import { applyMarks, runExtract, slidesOf } from './CardActions'
import { RecipeEditor, type EditorDraft } from '../components/RecipeEditor'
import { RefInput, plainOf, refIdsOf, type RefInputHandle } from '../components/RefInput'
import { usePopover } from '../components/usePopover'
import { Segmented, Toggle } from '../components/ui'
import { useEditingCard } from '../leafer/openViews'
import { mountedLeafer } from '../leafer/LeaferCanvas'
import { useTools } from '../leafer/tools'
import { planDraft, useChatPlan } from '../kinds/chat'
import { AttachButton, AttachRow, attachCards, chatTarget, sendReply } from '../kinds/chatAttach'
import { ANIM_GRIDS } from '../kinds/image'
import { pageName, setPage, useDeck, useSlides } from '../kinds/slides'
import { liveModules, useProjectContext, whenLine } from './context'

const COUNTS = [1, 2, 4, 8, 16]
const VARY_COUNTS = [1, 2, 4, 8]
const STRENGTHS = [
  { value: 'subtle' as const, label: 'Close', title: 'Modest changes: it still reads as a sibling of the original' },
  { value: 'strong' as const, label: 'Bold', title: 'Big changes: clearly different takes' },
]
const CHARACTER_WHAT = 'A T-pose body and each part or weapon on its own, redrawn as new images for 3D: the parts you marked on the picture, or the ones the AI picks (/character)'
const TEXTURE_WHAT = 'Extract a seamless 1:1 tileable texture from the marked area, or let the AI describe the reference and suggest textures (/texture)'
const ANIMATE_WHAT = 'Say what it does (walk cycle, attack…): a sprite sheet of the selected image card, or a new animation from the text (/animate)'
const REPROMPT_WHAT = 'Edit the previous prompt with the agent and run the previous action again instead of editing the image (/reprompt)'
const MODEL3D_WHAT = 'Solid (untextured) 3D model from the selected image(s), or from the text prompt (/3d)'
const CHAT_WHAT = 'Talk first: the agent asks about what you need and settles the requirements with you. It edits or makes nothing until you tell it to go ahead'
const QUALITY = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Med' },
  { value: 'high', label: 'High' },
]
const MODES: { mode: Draft['mode']; icon: typeof Sparkles; name: string; what: string }[] = [
  { mode: 'plain', icon: Sparkles, name: 'Generate', what: 'Pictures (or vector cards) from the prompt' },
  { mode: 'explore', icon: Compass, name: 'Explore', what: 'The AI writes a different direction for each image' },
  {
    mode: 'chat',
    icon: MessageSquare,
    name: 'Chat',
    what: CHAT_WHAT,
  },
  {
    mode: 'agent',
    icon: Bot,
    name: 'Agent',
    what: 'Describe a goal and the AI plans a run (generate, check, fix, approve…) for you to approve; ask for words (a review of the selected cards, ideas, a question) and it answers in a chat beside it',
  },
]

/** The prompt bar: one line, `[ref chips][prompt…][Style ▾][⚙ ×4 · 1:1 · Med][Generate ▾]` (docs/ui-redesign.md §3.5).
 *  Nothing selected: generate. Selected cards are edited or references (prompt.ts sets which as you select: one card
 *  clicked is edited, a Shift-clicked card is edited with the ones before it as references, a box selection is all
 *  references; ⇄ on a chip swaps it). Cards edited: each is edited with the text and the references. Only references:
 *  generate with them. The text stays whatever is selected. Variations mode (the ▾ beside Edit or Generate, Shift+G): variations of the selected card(s), the
 *  text naming what changes (hint chips offer "different color", "different pose"…; blank: the AI picks). Make-animation
 *  mode (an image card's Make animation, the ▾ menus, /animate): the text says what the selected image card(s) do (a
 *  walk cycle, an attack…), each becoming a new animation card; nothing selected, a new animation is drawn from the
 *  text. It stays on until you leave it (× on its banner, or Esc in an empty bar). The card
 *  actions are on the selection toolbar and the right-click menu (CardActions.tsx). */
export function PromptBar() {
  const draft = usePrompt((s) => s.draft)
  const excluded = usePrompt((s) => s.excluded)
  const editIds = usePrompt((s) => s.editing)
  const presets = usePrompt((s) => s.presets)
  const selected = useStudio((s) => s.selected)
  const stacks = useStudio((s) => s.stacks)
  const [busy, setBusy] = useState('')
  const [stylesOpen, setStylesOpen] = useState(false)
  const [contextOpen, setContextOpen] = useState(false)
  const contextRoot = usePopover(contextOpen, () => setContextOpen(false))
  const [snippet, setSnippet] = useState<{ query: string } | null>(null)
  const [focused, setFocused] = useState(false)
  const [plan, setPlan] = useState<EditorDraft | null>(null)
  const area = useRef<RefInputHandle>(null)
  // Hidden while a card is edited: it would cover the card, and the board selection it acts on changes under you there
  // (painting clears it, a path picked in a vector card is no card).
  const editing = useEditingCard()

  // Only kinds edited as pictures (or vector cards) are edited here; a video's or a 3D model's picture is its poster
  // (it can be a reference).
  // A slide card is edited too: the agent rewrites its deck (kinds/slides.tsx), the page on show or the whole deck.
  const editable = (k: string) => !!kindSpec(k).caps.pictureEdits || kindSpec(k).media === 'vector' || kindSpec(k).media === 'slides'
  const canEdit = (s: BoardStack) => !!(s.image || s.box) && editable(s.kind)
  // A chat selected: the bar replies in it (kinds/chat.tsx); other cards selected with it go with the reply.
  const chat = chatTarget(selected, stacks)
  // Chat mode: whatever is selected is only talked about; no edit, reference or other work from the bar.
  // A slash command or menu that turns on another mode (/animate, Variations…) takes the bar out of it.
  const otherMode = usePrompt((st) => st.vary || st.animate || st.slides || st.character || st.reprompt || st.model3d || st.texture)
  const talk = draft.mode === 'chat' && !otherMode
  const quiet = !!chat || talk
  const sel = selected.map((id) => stacks[id]).filter(Boolean)
  // The cards edited; `target` when there is one (its marks, its deck page, Extract and Restyle go by it).
  const targets = quiet ? [] : sel.filter((s) => editIds.includes(s.id) && canEdit(s))
  const target = targets.length === 1 ? targets[0] : undefined
  // Marks drawn on a card go with its edit (a vector card or a deck takes text edits only).
  useStudio((st) => st.marksRev)
  const marksOf = (s: BoardStack) => (s.image && kindSpec(s.kind).media !== 'slides' && kindSpec(s.kind).media !== 'vector' ? marksOn(s).count : 0)
  const deckCard = target && kindSpec(target.kind).media === 'slides' ? target : undefined
  const marks = target ? marksOf(target) : 0
  // A slide card's edit goes to the page on show (Slides view, or the page playing in the card) unless cleared.
  const deck = useDeck(deckCard)
  const page = useSlides((st) => (deckCard ? st.pages[deckCard.id] ?? null : null))
  const pageLabel = deckCard ? pageName(deck, page) : ''
  const text = draft.text
  const setText = (t: string) => setDraft({ text: t })
  // A plan proposed in a chat (its Run button): opened here to check and start.
  const chatPlan = useChatPlan((st) => st.plan)
  useEffect(() => {
    if (!chatPlan) return
    setPlan(planDraft(chatPlan))
    useChatPlan.setState({ plan: null })
  }, [chatPlan])
  const refs = quiet ? [] : sel.filter((s) => s.image && !excluded.includes(s.id) && !targets.includes(s))
  // Variations mode: of the edited cards, or of each reference.
  const varyable = (s: BoardStack) => !!s.image && hasPoster(s.kind) && kindSpec(s.kind).media !== 'slides'
  const varyOf = (targets.length ? targets : refs).filter(varyable)
  const varyMode = usePrompt((st) => st.vary)
  const vary = varyMode && !quiet && varyOf.length > 0
  // Make-animation mode: each selected image card gets an animation card; with none, one is drawn from the text.
  const animOf = (targets.length ? targets : refs).filter((s) => s.kind === 'image' && !!s.image)
  const animating = usePrompt((st) => st.animate) && !vary && !quiet
  // Slides mode: a slide card of the selected pictures (edited and references).
  const slideOf = slidesOf([...targets, ...refs])
  const making = usePrompt((st) => st.slides) && !vary && !animating && !quiet && !deckCard
  // Split-character mode: each selected image card's character becomes a T-pose body card and a card per part or weapon.
  const splitOf = (targets.length ? targets : refs).filter((s) => s.kind === 'image' && !!s.image)
  const splitting = usePrompt((st) => st.character) && !vary && !animating && !making && !quiet && !deckCard
  // Re-prompt mode: the agent edits the card's previous prompt and runs the previous action again.
  const repromptable = (s: BoardStack) =>
    !!s.image && s.kind === 'image' && ['generate', 'variation', 'rerender', 'edit', 'inpaint', 'remove_bg', 'branch'].includes(s.image.op) && !!s.image.prompt
  const repromptOf = (targets.length ? targets : refs).filter(repromptable)
  const reprompting = usePrompt((st) => st.reprompt) && !vary && !animating && !making && !splitting && !quiet && !deckCard
  // 3D model mode: from the selected cards' pictures, or from the text (solid, no texture).
  const model3dOf = (targets.length ? targets : refs).filter((s) => !!s.image && hasPoster(s.kind) && s.kind !== 'model' && s.kind !== 'slides')
  const making3d = usePrompt((st) => st.model3d) && !vary && !animating && !making && !splitting && !reprompting && !quiet && !deckCard
  // Seamless texture extractor mode: with marks, extracts a 1:1 seamless texture of the marked area; without marks,
  // asks the AI what it sees in the reference and suggests textures in a chat card.
  const textureOf = (targets.length ? targets : refs).filter((s) => !!s.image && kindSpec(s.kind).media !== 'slides' && kindSpec(s.kind).media !== 'vector')
  const extractingTexture = usePrompt((st) => st.texture) && !vary && !animating && !making && !splitting && !reprompting && !making3d && !quiet && !deckCard
  const textureMarks = extractingTexture ? textureOf.reduce((n, s) => n + marksOn(s).count, 0) : 0
  const animGrid = gridOfDraft(draft.animGrid) ?? { cols: 4, rows: 2 }
  // Animation output: a sprite sheet of this grid (kinds/animation.tsx).
  const anim = draft.mode === 'plain' && !draft.seamless && !draft.vector ? gridOfDraft(draft.animation) : null
  // Selected empty cards are filled by Generate, one result each (kinds/empty.tsx).
  const into = targets.length ? [] : sel.filter((s) => s.kind === 'empty').map((s) => s.id)
  const styles = draft.styles.map((id) => presets.find((p) => p.id === id)).filter((p): p is Preset => !!p)
  // Context modules picked for new pictures (the ones still in the project).
  const ctx = useProjectContext((s) => s.ctx)
  const picked = useMemo(() => liveModules(ctx).filter((m) => draft.context.includes(m.id)), [ctx, draft.context])
  // Pictures with styles on, no text and no references: Edit becomes Restyle (a new version drawn in those styles).
  const restyle = targets.length > 0 && targets.every((s) => !!s.image && !!kindSpec(s.kind).caps.pictureEdits && !marksOf(s)) && !text.trim() && !refs.length && styles.length > 0
  const favorites = useMemo(() => presets.filter((p) => p.kind === 'snippet' && p.favorite), [presets])
  const snippets = useMemo(
    () => (snippet ? presets.filter((p) => p.kind === 'snippet' && p.name.toLowerCase().includes(snippet.query.toLowerCase())).slice(0, 8) : []),
    [snippet, presets],
  )

  const commands = snippet ? BAR_COMMANDS.filter((c) => c.name.startsWith(snippet.query.toLowerCase())) : []

  // `/name` before the caret opens the snippet picker (commands first).
  function onCaret() {
    const m = (area.current?.textBeforeCaret() ?? '').match(/(?:^|\s)\/([\w-]*)$/)
    setSnippet(m ? { query: m[1] } : null)
  }

  function insertSnippet(p: Preset) {
    if (!snippet) return
    area.current?.insertPreset(p.id, snippet.query.length + 1)
    setSnippet(null)
    area.current?.focus()
  }

  /** `/animate`: the typed command goes, the bar switches mode. */
  function runCommand(c: (typeof BAR_COMMANDS)[number]) {
    if (!snippet) return
    area.current?.replaceBeforeCaret(snippet.query.length + 1, '')
    setSnippet(null)
    c.run()
    area.current?.focus()
  }

  // Prompt presets go in as chips (from the starred list here and from the Presets tab).
  function insertPreset(id: string) {
    area.current?.insertPreset(id)
    area.current?.focus()
  }
  useEffect(() => {
    presetInserter.current = insertPreset
    return () => {
      presetInserter.current = null
    }
  })

  /** Agent mode: the AI turns the goal into a run plan, shown for you to check before it runs. A goal that asks for
   *  words (a review, ideas, a question) gets an answer in a chat card instead (about one card: its chat). */
  async function planGoal() {
    setBusy('Thinking…')
    const r = await attempt(() => api.planGoal(draft.text, selected))
    setBusy('')
    if (!r) return
    if ('answer' in r) return
    setPlan({ name: r.name, description: draft.text, input: 'both', steps: r.steps, explanation: r.explanation, maxImages: r.maxImages, goal: draft.text })
  }

  /** Chat mode: a briefing chat about the selected cards (and the pasted references): the agent asks about the
   *  requirements first. The chat is selected, so the next message of the bar replies in it. */
  async function startChat() {
    const goal = plainOf(text, false).replace(/ {2,}/g, ' ').trim()
    if (!goal) return
    setBusy('Starting…')
    const r = await attempt(() => api.planGoal(goal, [...new Set([...selected, ...refIdsOf(text)])], undefined, true))
    if (r && 'answer' in r) {
      setText('')
      mountedLeafer?.tools.selectWhenThere(r.answer)
    }
    setBusy('')
  }

  /** The text with the references as pasted cards ({{ref:id}}), for an edit to use them. */
  const withRefs = (t: string) => [t.trim(), ...refs.filter((r) => !t.includes(`{{ref:${r.id}}}`)).map((r) => `{{ref:${r.id}}}`)].filter(Boolean).join(' ')

  /** Edit each edited card (an asset with no image yet: Extract it). The text stays in the bar. */
  async function editTargets() {
    if (!targets.length || busy) return
    const d = usePrompt.getState().draft
    setBusy(target && !target.image ? 'Extracting…' : deckCard ? 'Queuing…' : restyle ? 'Restyling…' : d.agentEdit ? 'Thinking…' : 'Editing…')
    const t = withRefs(text)
    for (const s of targets) {
      const m = marksOf(s)
      await (!s.image
        ? attempt(() => runExtract(s, text))
        : kindSpec(s.kind).media === 'slides'
        ? text.trim() && attempt(() => api.edit({ stack: s.id, kind: 'edit', text, ...(s === deckCard && page ? { page } : {}) }))
        : restyle
        ? attempt(() => api.edit({ stack: s.id, kind: 'restyle', text: '', styles: d.styles, quality: d.quality, model: d.model || undefined }))
        : m
        ? applyMarks(s, t)
        : text.trim() && attempt(() => api.edit({ stack: s.id, kind: 'edit', text: t, styles: d.styles, quality: d.quality, model: d.model || undefined, agent: d.agentEdit })))
    }
    setBusy('')
  }

  /** Variations of each card, the text as their direction. */
  async function makeVariations() {
    const d = usePrompt.getState().draft
    const n = d.varyCount * varyOf.length
    setBusy('Queuing…')
    await attempt(
      () => api.variations({ stacks: varyOf.map((s) => s.id), count: d.varyCount, strength: d.varyStrength, prompt: expandPresetText(text), styles: d.styles, quality: d.quality, model: d.model || undefined }),
      `Queued ${n} variation${n > 1 ? 's' : ''}`,
    )
    setBusy('')
  }

  /** Slides mode: a slide card of the pictures (and their variations), the text saying what the page is for. */
  async function makeSlides() {
    setBusy('Queuing…')
    const ok = await attempt(() => api.makeSlides({ stacks: slideOf.map((s) => s.id), text: expandPresetText(text).trim() }), 'Writing the slides')
    if (ok) setText('')
    setBusy('')
  }

  /** Split-character mode: the marks on each picture are the parts to separate (none: the AI decides), the text steers it. */
  async function splitCharacters() {
    const d = usePrompt.getState().draft
    const t = expandPresetText(text).trim()
    setBusy('Queuing…')
    const ok = await attempt(async () => {
      for (const s of splitOf) {
        const m = marksOn(s)
        const flat = m.count ? await m.flatten() : ''
        await api.splitCharacter({ stack: s.id, text: [t, m.text].filter(Boolean).join('. '), marks: flat || undefined, quality: d.quality, model: d.model || undefined })
        if (m.count) m.pin()
      }
      return true
    }, `Splitting ${splitOf.length > 1 ? `${splitOf.length} characters` : 'the character'}`)
    if (ok) setText('')
    setBusy('')
  }

  /** Make-animation mode: an animation card for each selected image card (none: a new one drawn from the text). */
  async function makeAnimations() {
    const d = usePrompt.getState().draft
    const t = expandPresetText(text).trim()
    setBusy('Queuing…')
    if (!animOf.length)
      await attempt(() =>
        api.generate({ prompt: t, count: d.count, aspect: d.aspect, quality: d.quality, model: d.model || undefined, transparent: d.transparent, seamless: false, styles: d.styles, refs: refs.map((s) => s.id), mode: 'plain', animation: animGrid, context: d.context }),
      )
    else {
      await attempt(async () => {
        for (const s of animOf) await api.makeAnimation(s.id, { text: t, ...animGrid, quality: d.quality, model: d.model || undefined })
        return true
      }, `Animating ${animOf.length > 1 ? `${animOf.length} cards` : 'the card'}`)
    }
    setBusy('')
  }

  /** Re-prompt mode: the agent edits the card's previous prompt according to the text and runs the previous action again. */
  async function runReprompt() {
    const t = expandPresetText(text).trim()
    if (!t || !repromptOf.length) return
    setBusy('Rewriting prompt…')
    const extraRefs = refs.filter((r) => !repromptOf.includes(r)).map((r) => r.id)
    const ok = await attempt(async () => {
      for (const s of repromptOf) {
        await api.reprompt({ stack: s.id, image: s.image?.id, text: t, ...(extraRefs.length ? { refs: extraRefs } : {}) })
      }
      return true
    }, `Re-prompting ${repromptOf.length > 1 ? `${repromptOf.length} cards` : cardTitle(repromptOf[0])}`)
    if (ok) setText('')
    setBusy('')
  }

  /** Variations mode: a hint chip adds its direction to the text, or takes it out again. */
  function toggleHint(h: string) {
    const parts = text.split(/\s*,\s*/).filter((x) => x.trim())
    const has = parts.some((x) => x.trim().toLowerCase() === h)
    setText(has ? parts.filter((x) => x.trim().toLowerCase() !== h).join(', ') : [...parts, h].join(', '))
    area.current?.focus()
  }

  async function make3D() {
    setBusy('Queuing 3D…')
    const ok = await attempt(async () => {
      if (model3dOf.length) await api.make3D({ stacks: model3dOf.map((s) => s.id) })
      else await api.make3D({ text: plainOf(text, false).trim(), count: draft.count })
      return true
    }, 'Making 3D model')
    if (ok && !model3dOf.length) setText('')
    setBusy('')
  }

  /** Extract-texture mode: with marks, extracts a 1:1 seamless texture of the marked area; without marks, asks the AI
   *  what it sees in the reference and suggests seamless textures in a chat card. */
  async function extractTextures() {
    const d = usePrompt.getState().draft
    const t = expandPresetText(text).trim()
    setBusy(textureMarks > 0 ? 'Extracting texture…' : 'Inspecting reference…')
    let lastChat = ''
    const ok = await attempt(async () => {
      for (const s of textureOf) {
        const m = marksOn(s)
        const flat = m.count ? await m.flatten() : ''
        const res = await api.extractTexture({
          stack: s.id,
          text: [t, m.text].filter(Boolean).join('. '),
          marks: flat || undefined,
          styles: d.styles,
          quality: d.quality,
          model: d.model || undefined,
        })
        if (m.count) m.pin()
        if (res.chat) lastChat = res.chat
      }
      return true
    }, textureMarks > 0 ? `Extracting texture${textureOf.length > 1 ? `s (×${textureOf.length})` : ''}` : 'Inspecting reference for textures')
    if (ok) {
      if (lastChat) mountedLeafer?.tools.selectWhenThere(lastChat)
      setText('')
    }
    setBusy('')
  }

  async function run() {
    if (busy) return
    // Generating hands the board back to Select (from the marker an edit was drawn with, say).
    if (useTools.getState().tool !== 'select') mountedLeafer?.tools.set('select')
    if (vary) return makeVariations()
    if (animating) return makeAnimations()
    if (making) return makeSlides()
    if (splitting) return splitCharacters()
    if (reprompting) return runReprompt()
    if (making3d) return make3D()
    if (extractingTexture) return extractTextures()
    if (targets.length) return editTargets()
    if (chat) {
      // Reference chips in the text go with the reply as attachments.
      const reply = plainOf(text, false).replace(/ {2,}/g, ' ').trim()
      if (!reply || chat.busy) return
      setBusy('Sending…')
      attachCards(chat.id, refIdsOf(text))
      const ok = await sendReply(chat.id, reply, talk)
      if (ok) setText('')
      setBusy('')
      return
    }
    if (talk) return startChat()
    if (draft.mode === 'agent') return planGoal()
    setBusy('Queuing…')
    await attempt(() =>
      api.generate({
        prompt: draft.text, count: draft.count, aspect: draft.aspect, quality: draft.quality, model: draft.model || undefined,
        transparent: draft.transparent, seamless: draft.seamless, styles: draft.styles, refs: refs.map((s) => s.id), mode: draft.mode === 'explore' ? 'explore' : 'plain',
        vector: draft.mode === 'plain' && !draft.seamless && draft.vector ? draft.vector : undefined,
        ...(anim ? { animation: anim } : {}),
        ...(into.length && draft.mode === 'plain' ? { into } : {}),
        ...(picked.length ? { context: picked.map((m) => m.id) } : {}),
      }),
    )
    setBusy('')
  }

  async function enhance() {
    if (!text.trim()) return
    setBusy('Enhancing…')
    // Pasted references travel as [[REFn]] markers and come back as the same cards.
    const ids: string[] = []
    const marked = expandPresetText(text).replace(/\{\{ref:([\w-]+)\}\}/g, (_, id) => `[[REF${ids.push(id)}]]`)
    const r = await attempt(() => api.enhance(marked, draft.styles))
    if (r) {
      let next = r.prompt.replace(/\[\[REF(\d+)\]\]/g, (_, n) => (ids[Number(n) - 1] ? `{{ref:${ids[Number(n) - 1]}}}` : ''))
      // Any reference the rewrite dropped goes back at the end.
      for (const id of ids) if (!next.includes(`{{ref:${id}}}`)) next += ` {{ref:${id}}}`
      setText(next)
    }
    setBusy('')
  }

  const vector = !targets.length && draft.mode === 'plain' && !draft.seamless ? draft.vector : ''
  // The job the button would start: with no working model for it, it is off and a link sets one up.
  const textJob = useJob('text')
  const imageJob = useJob('image', draft.model)
  const writes = talk || !!chat || making || !!deckCard || vector === 'icon' || draft.mode === 'agent' || (extractingTexture && !textureMarks)
  const model3dJob = useJob('model3d')
  const noModel = !(making3d ? model3dJob : writes ? textJob : imageJob).ready
  const canRun = !noModel && (extractingTexture ? textureOf.length > 0 && !textureOf.some((s) => s.busy) : making3d ? (model3dOf.length ? !model3dOf.some((s) => s.busy) : !!plainOf(text, false).trim()) : splitting ? splitOf.length > 0 && !splitOf.some((s) => s.busy) : reprompting ? repromptOf.length > 0 && !repromptOf.some((s) => s.busy) && !!text.trim() : making ? slideOf.length > 0 && !slideOf.some((s) => s.busy) : vary ? !varyOf.some((s) => s.busy) : animating ? (animOf.length ? !animOf.some((s) => s.busy) : !!text.trim()) : chat ? !chat.busy && !!text.trim() : talk ? !!plainOf(text, false).trim() : targets.length ? !targets.some((s) => s.busy) && ((!!target && !target.image) || !!text.trim() || marks > 0 || restyle) : draft.mode === 'agent' || vector ? !!draft.text.trim() : !!draft.text.trim() || refs.length > 0)
  if (editing) return null

  const name = target ? cardTitle(target) : `${targets.length} cards`
  const hints = vary ? VARY_HINTS : animating ? ANIM_HINTS : null
  const showFavorites = focused && !hints && !text.trim() && !snippet && favorites.length > 0
  const hintsOn = new Set(text.split(/\s*,\s*/).map((x) => x.trim().toLowerCase()))

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-3 z-(--z-ui) flex justify-center px-3 @3xl:px-16">
      <div
        data-covers-board
        className={clsx(
          'material-bar pointer-events-auto relative flex w-full max-w-[720px] flex-col transition-colors',
          focused ? 'border-line-strong' : 'border-line',
        )}
        onKeyDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {animating && (
          <div className="flex items-center gap-2 h-8 rounded-t-bar border-b border-ai/30 bg-ai/10 px-3 text-callout">
            <Film className="size-3.5 shrink-0 text-ai-fg" />
            <span className="font-medium text-fg">Make animation</span>
            <span className="min-w-0 flex-1 truncate text-fg-faint">
              {animOf.length
                ? `${animGrid.cols * animGrid.rows}-frame sprite sheet of ${animOf.length > 1 ? `each of the ${animOf.length} cards` : 'the selected card'}`
                : 'Nothing selected: a new animation from the text (select an image card to animate it)'}
            </span>
            <button onClick={() => usePrompt.setState({ animate: false })} className="btn-ghost btn-sm btn-icon" aria-label="Leave Make animation" title="Leave Make animation (Esc in an empty bar)">
              <X className="size-3" />
            </button>
          </div>
        )}
        {making && (
          <div className="flex items-center gap-2 h-8 rounded-t-bar border-b border-ai/30 bg-ai/10 px-3 text-callout">
            <Presentation className="size-3.5 shrink-0 text-ai-fg" />
            <span className="font-medium text-fg">Make slides</span>
            <span className="min-w-0 flex-1 truncate text-fg-faint">
              {slideOf.length ? `A 16:9 ideation page of ${slideOf.length > 1 ? `the ${slideOf.length} cards` : 'the card'} and their variations` : 'Select the picture cards to put on the slides'}
            </span>
            <button onClick={() => usePrompt.setState({ slides: false })} className="btn-ghost btn-sm btn-icon" aria-label="Leave Make slides" title="Leave Make slides (Esc in an empty bar)">
              <X className="size-3" />
            </button>
          </div>
        )}
        {splitting && (
          <div className="flex items-center gap-2 h-8 rounded-t-bar border-b border-ai/30 bg-ai/10 px-3 text-callout">
            <PersonStanding className="size-3.5 shrink-0 text-ai-fg" />
            <span className="font-medium text-fg">Split character</span>
            <span className="min-w-0 flex-1 truncate text-fg-faint">
              {splitOf.length
                ? `A T-pose body and its parts and weapons as new images, from ${splitOf.length > 1 ? `each of the ${splitOf.length} cards` : 'the selected card'}`
                : 'Select the picture card of a character'}
            </span>
            <button onClick={() => usePrompt.setState({ character: false })} className="btn-ghost btn-sm btn-icon" aria-label="Leave Split character" title="Leave Split character (Esc in an empty bar)">
              <X className="size-3" />
            </button>
          </div>
        )}
        {extractingTexture && (
          <div className="flex items-center gap-2 h-8 rounded-t-bar border-b border-ai/30 bg-ai/10 px-3 text-callout">
            <Repeat className="size-3.5 shrink-0 text-ai-fg" />
            <span className="font-medium text-fg">Extract texture</span>
            <span className="min-w-0 flex-1 truncate text-fg-faint">
              {!textureOf.length
                ? 'Select an image card to extract a seamless texture from'
                : textureMarks > 0
                ? `Marked area on ${textureOf.length > 1 ? `the ${textureOf.length} cards` : cardTitle(textureOf[0])} will become a seamless 1:1 texture`
                : `No marks: AI will describe ${textureOf.length > 1 ? 'the references' : cardTitle(textureOf[0])} and suggest seamless textures`}
            </span>
            <button onClick={() => usePrompt.setState({ texture: false })} className="btn-ghost btn-sm btn-icon" aria-label="Leave Extract texture" title="Leave Extract texture (Esc in an empty bar)">
              <X className="size-3" />
            </button>
          </div>
        )}
        {making3d && (
          <div className="flex items-center gap-2 h-8 rounded-t-bar border-b border-ai/30 bg-ai/10 px-3 text-callout">
            <Box className="size-3.5 shrink-0 text-ai-fg" />
            <span className="font-medium text-fg">Make 3D</span>
            <span className="min-w-0 flex-1 truncate text-fg-faint">
              {model3dOf.length
                ? `Solid untextured 3D model from ${model3dOf.length > 1 ? `each of the ${model3dOf.length} cards` : cardTitle(model3dOf[0])} (uses turnaround views when present)`
                : 'Solid untextured 3D model from the prompt'}
            </span>
            <button onClick={() => usePrompt.setState({ model3d: false })} className="btn-ghost btn-sm btn-icon" aria-label="Leave Make 3D" title="Leave Make 3D (Esc in an empty bar)">
              <X className="size-3" />
            </button>
          </div>
        )}
        {reprompting && (
          <div className="flex items-center gap-2 h-8 rounded-t-bar border-b border-ai/30 bg-ai/10 px-3 text-callout">
            <RotateCcw className="size-3.5 shrink-0 text-ai-fg" />
            <span className="font-medium text-fg">Re-prompt</span>
            <span className="min-w-0 flex-1 truncate text-fg-faint">
              {repromptOf.length
                ? `Agent edits the prompt of ${repromptOf.length > 1 ? `each of the ${repromptOf.length} cards` : cardTitle(repromptOf[0])} and runs it again`
                : 'Select a generated or edited card whose prompt you want to change'}
            </span>
            <button onClick={() => usePrompt.setState({ reprompt: false })} className="btn-ghost btn-sm btn-icon" aria-label="Leave Re-prompt" title="Leave Re-prompt (Esc in an empty bar)">
              <X className="size-3" />
            </button>
          </div>
        )}
        {talk && !chat && (
          <div className="flex items-center gap-2 px-3 pt-3">
            <span className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-pop bg-ai/10 px-3 ring-1 ring-ai/35 text-callout text-ai-fg">
              <MessageSquare className="size-4 shrink-0" />
              <span className="min-w-0 truncate">
                Chat mode: discuss edits and get an immediate run plan, without auto-running
                {sel.length ? ` · ${sel.length === 1 ? '1 card' : `${sel.length} cards`} along` : ''}
              </span>
            </span>
            <button onClick={() => setDraft({ mode: 'plain' })} className="btn-ghost btn-sm btn-icon" aria-label="Leave Chat mode" title="Leave Chat mode (back to Generate)">
              <X className="size-3" />
            </button>
          </div>
        )}
        {chat && (
          <div className="flex items-center gap-2 px-3 pt-3">
            <span className="flex h-10 min-w-0 shrink-0 items-center gap-2 rounded-pop bg-ai/10 py-1 pl-1 pr-3 ring-1 ring-ai/35" title={`The bar replies in ${chat.label || 'the agent'}`}>
              <span className="grid size-8 place-items-center rounded-btn bg-ai/15"><Bot className="size-4 text-ai-fg" /></span>
              <span className="flex min-w-0 flex-col leading-tight">
                <span className="text-caption text-ai-fg/80">Replying in</span>
                <span className="max-w-40 truncate text-callout font-medium text-fg">{chat.label || 'Agent'}</span>
              </span>
            </span>
            <AttachRow chat={chat.id} className="min-w-0" />
            <AttachButton chat={chat.id} />
          </div>
        )}
        {(refs.length > 0 || styles.length > 0 || picked.length > 0 || targets.length > 0) && (
          <div className="flex flex-wrap items-center gap-2 px-3 pt-3">
            {targets.map((s) => (
              <span key={s.id} className="flex h-10 min-w-0 items-center gap-2 rounded-pop bg-ai/10 py-1 pl-1 pr-1 ring-1 ring-ai/35" title={`The bar edits ${cardTitle(s)}`}>
                {s.image ? (
                  <img src={fileUrl(s.image.thumb)} className="checker size-8 rounded-btn object-contain" />
                ) : (
                  <span className="grid size-8 place-items-center rounded-btn bg-ai/15"><Scissors className="size-4 text-ai-fg" /></span>
                )}
                <span className="flex min-w-0 flex-col leading-tight">
                  <span className="text-caption text-ai-fg/80">{reprompting && repromptOf.includes(s) ? 'Re-prompting' : making ? 'On the slides' : vary ? 'Variations of' : animating ? 'Animating' : s === deckCard ? (pageLabel ? `Editing · ${pageLabel.split(' · ')[0]}` : 'Editing · all pages') : s.image ? (marksOf(s) ? `Editing · ${marksOf(s)} mark${marksOf(s) > 1 ? 's' : ''}` : 'Editing') : 'Extracting'}</span>
                  <span className="max-w-40 truncate text-callout font-medium text-fg">{cardTitle(s)}</span>
                </span>
                {s === deckCard && page ? (
                  <button onClick={() => setPage(s.id, null)} className="btn-ghost btn-sm btn-icon ml-1" aria-label="Edit every page" title={`The edit goes to ${pageLabel}; click to aim it at the whole deck`}>
                    <X className="size-3" />
                  </button>
                ) : (
                  <button onClick={() => setEditing(s.id, false)} className="btn-ghost btn-sm btn-icon ml-1" aria-label="Use as a reference instead" title="Use it as a reference instead">
                    <ArrowLeftRight className="size-3" />
                  </button>
                )}
              </span>
            ))}
            {refs.map((s) => (
              <span key={s.id} className={clsx('group relative flex h-10 items-center gap-2 rounded-pop bg-control/60 py-1 pl-1 ring-1 ring-line-strong', canEdit(s) ? 'pr-1' : 'pr-3')} title={vary ? 'Variations are made of this card' : 'Reference (selected card)'}>
                <img src={fileUrl(s.image!.thumb)} className="checker size-8 rounded-btn object-contain" />
                <span className="flex min-w-0 flex-col leading-tight">
                  <span className="text-caption text-fg-faint">{reprompting && repromptOf.includes(s) ? 'Re-prompting' : making && slideOf.includes(s) ? 'On the slides' : vary && varyable(s) ? 'Variations of' : animating && animOf.includes(s) ? 'Animating' : 'Reference'}</span>
                  <span className="max-w-28 truncate text-callout text-fg-2">{s.label || s.image?.prompt || s.id}</span>
                </span>
                {canEdit(s) && (
                  <button onClick={() => setEditing(s.id, true)} className="btn-ghost btn-sm btn-icon" aria-label="Edit it instead" title="Edit this card instead (with the other references)">
                    <ArrowLeftRight className="size-3" />
                  </button>
                )}
                <button
                  onClick={() => usePrompt.setState({ excluded: [...excluded, s.id] })}
                  className="absolute -right-1.5 -top-1.5 grid size-4 place-items-center rounded-full bg-control-on text-fg opacity-0 shadow-pop ring-1 ring-raised transition group-hover:opacity-100 focus-visible:opacity-100"
                  aria-label="Don't use as a reference"
                  title="Don't use as a reference"
                >
                  <X className="size-2.5" />
                </button>
              </span>
            ))}
            {styles.map((p) => (
              <span key={p.id} className="flex h-7 items-center gap-1 rounded-full bg-control/60 pl-2 pr-1 text-caption text-fg-2 ring-1 ring-line-strong" title={p.prompt}>
                <Sparkles className="size-3 text-fg-muted" /> <span className="max-w-24 truncate">{p.name}</span>
                <button onClick={() => toggleStyle(p)} className="grid size-5 place-items-center rounded-full text-fg-faint transition hover:bg-hover hover:text-fg active:bg-press" aria-label="Remove this style" title="Remove this style">
                  <X className="size-3" />
                </button>
              </span>
            ))}
            {picked.map((m) => (
              <span key={m.id} className="flex h-7 items-center gap-1 rounded-full bg-control/60 pl-2 pr-1 text-caption text-fg-2 ring-1 ring-line-strong" title={`Context module for new pictures: ${m.when || m.name}`}>
                <ScrollText className="size-3 text-fg-muted" /> <span className="max-w-24 truncate">{m.name}</span>
                <button onClick={() => toggleContext(m.id)} className="grid size-5 place-items-center rounded-full text-fg-faint transition hover:bg-hover hover:text-fg active:bg-press" aria-label="Don't use this module" title="Don't use this module">
                  <X className="size-3" />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="min-w-0" onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
          <RefInput
            ref={area}
            marker="prompt-input"
            value={text}
            onChange={setText}
            onCaret={onCaret}
            onKeyDown={(e) => {
              if (snippet && (commands.length || snippets.length) && (e.key === 'Enter' || e.key === 'Tab')) {
                e.preventDefault()
                if (commands.length) runCommand(commands[0])
                else insertSnippet(snippets[0])
              } else if (e.key === 'Escape') {
                if (snippet) setSnippet(null)
                else if (animating && !text.trim()) usePrompt.setState({ animate: false })
                else if (making && !text.trim()) usePrompt.setState({ slides: false })
                else if (splitting && !text.trim()) usePrompt.setState({ character: false })
                else if (reprompting && !text.trim()) usePrompt.setState({ reprompt: false })
                else if (making3d && !text.trim()) usePrompt.setState({ model3d: false })
                else if (extractingTexture && !text.trim()) usePrompt.setState({ texture: false })
                else (e.target as HTMLElement).blur()
              }
              // Enter runs; Shift+Enter falls through to RefInput as a new line.
              else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                if (canRun) run()
              }
            }}
            placeholder={
              extractingTexture
                ? textureMarks > 0
                  ? 'Optional: describe or refine the marked texture…  (Enter to extract)'
                  : 'Optional: focus on a surface, or press Enter for AI texture suggestions…'
                : making3d
                ? model3dOf.length
                  ? 'Ready: press Make 3D (a solid untextured mesh from the selected card)'
                  : 'Describe the 3D object to create (solid untextured mesh)…'
                : splitting
                ? 'Which parts? e.g. the sword and shield, the cape…  (blank: marked parts are separated, else the AI decides)'
                : reprompting
                ? 'What should change in the prompt? e.g. warmer lighting, remove the helmet, more stylized…'
                : making
                ? 'What is the page for? e.g. one slide of teapot ideas for review, with the prompts…  (blank: an ideation page)'
                : deckCard
                ? pageLabel
                  ? `Change ${pageLabel.split(' · ')[0].toLowerCase()}: e.g. bigger title, drop the third picture, make it a grid…`
                  : 'Change the slides: e.g. add a cover, show the prompts, on page 2 make the title shorter…'
                : vary
                ? `What should change? e.g. ${VARY_HINTS[0]}, ${VARY_HINTS[1]}…  (blank: the AI picks)`
                : animating
                ? animOf.length
                  ? `What should it do? e.g. ${ANIM_HINTS[1]}, ${ANIM_HINTS[4]}…  (blank: an ${ANIM_HINTS[0]})`
                  : 'Describe the animation, e.g. a knight swinging a sword…'
                : chat
                ? `Reply to ${chat.label || 'the agent'}… (the agent sees the chat so far)`
                : talk
                ? 'Tell the agent what you need, the selected cards included: it asks before it makes anything…'
                : targets.length
                ? target && !target.image
                  ? `Instructions for extracting ${name}…`
                  : `Edit ${name}${refs.length ? ` with the reference${refs.length > 1 ? 's' : ''}` : ''}…${restyle || (styles.length && !refs.length && targets.every((s) => kindSpec(s.kind).caps.pictureEdits)) ? `  (blank: restyle in ${styles.map((s) => s.name).join(' + ')})` : ''}`
                : draft.mode === 'agent'
                ? 'Describe a goal, or ask for a review, ideas or an answer…'
                : draft.mode === 'explore'
                ? 'Describe a brief: the AI tries a different direction for each…'
                : vector === 'icon'
                ? 'Describe an icon or logo (written as SVG)…'
                : vector === 'illustration'
                ? 'Describe an illustration (drawn flat, then traced)…'
                : refs.length
                  ? 'Describe what to make from the references…'
                  : 'Describe an image…  (type / for snippets)'
            }
            className="block max-h-[220px] min-h-[52px] w-full overflow-y-auto bg-transparent px-3 pb-1 pt-3 text-body leading-6 text-fg data-[empty=true]:overflow-hidden"
          />
          {plan && createPortal(<RecipeEditor draft={plan} onClose={() => setPlan(null)} />, document.body)}
          {snippet && (commands.length > 0 || snippets.length > 0) && (
            <div className="menu absolute bottom-full left-0 mb-2 w-72">
              {commands.map((c) => (
                <button key={c.name} className="menu-item group h-auto items-start py-1 flex-col gap-0" onMouseDown={(e) => (e.preventDefault(), runCommand(c))}>
                  <div className="flex items-center gap-1 text-body text-fg group-hover:text-on-accent"><Film className="size-3 text-ai-fg group-hover:text-on-accent" />/{c.name}</div>
                  <div className="line-clamp-2 text-caption text-fg-faint group-hover:text-on-accent/80">{c.what}</div>
                </button>
              ))}
              {snippets.map((p) => (
                <button key={p.id} className="menu-item group h-auto items-start py-1 flex-col gap-0" onMouseDown={(e) => (e.preventDefault(), insertSnippet(p))}>
                  <div className="flex w-full items-center gap-1 text-body text-fg group-hover:text-on-accent">{p.favorite && <Star className="size-3 fill-star text-star" />}{p.name}</div>
                  <div className="w-full truncate text-caption text-fg-faint group-hover:text-on-accent/80">{p.prompt}</div>
                </button>
              ))}
            </div>
          )}
          {showFavorites && (
            <div className="absolute bottom-full left-0 mb-2 material-pop flex max-w-full flex-wrap items-center gap-1 p-1" title="Starred snippets: click to insert (star more in the Presets tab, or type / to search)">
              {favorites.map((p) => (
                <button key={p.id} className="chip" onMouseDown={(e) => e.preventDefault()} onClick={() => insertPreset(p.id)} title={p.prompt}>
                  <Star className="size-3 fill-star/70 text-star/70" /> {p.name}
                </button>
              ))}
            </div>
          )}
        </div>
        {hints && (
          <div className="flex flex-wrap items-center gap-1 px-3 pb-2" title={vary ? 'Directions: click to add one to the text (or take it out); combine them, or type your own' : 'Moves: click to add one to the text (or take it out), or type your own'}>
            {hints.map((h) => (
              <button key={h} className={clsx('chip', hintsOn.has(h) && 'chip-on')} onMouseDown={(e) => e.preventDefault()} onClick={() => toggleHint(h)}>
                {h}
              </button>
            ))}
          </div>
        )}
        <div className="flex min-w-0 items-center gap-1 px-2 pb-2">
          <div>
            <button className={clsx('bar-btn', stylesOpen && 'bar-btn-on', styles.length > 0 && 'text-fg-2')} onClick={() => setStylesOpen((v) => !v)} title="Art styles: their direction is added to every image you generate or edit (stackable)">
              <Palette className="size-3.5" /> Style{styles.length > 0 && <span className="text-fg-faint">{styles.length}</span>}
            </button>
            {stylesOpen && <StylePicker onClose={() => setStylesOpen(false)} />}
          </div>
          {liveModules(ctx).some((m) => m.use !== 'always') && (
            <div ref={contextRoot} className="relative">
              <button
                className={clsx('bar-btn', contextOpen && 'bar-btn-on', picked.length > 0 && 'text-fg-2')}
                onClick={() => setContextOpen((v) => !v)}
                title="Project context modules for new pictures: pick them, or leave it to each picture's type, frame and the AI"
              >
                <ScrollText className="size-3.5" /> Context{picked.length > 0 && <span className="text-fg-faint">{picked.length}</span>}
              </button>
              {contextOpen && <ContextPicker />}
            </div>
          )}
          <Settings target={targets[0]} vary={vary} animating={animating ? animOf.length : -1} />
          <button className="bar-btn btn-icon justify-center" disabled={!text.trim() || !!busy} onClick={enhance} title="Enhance: let the AI rewrite the prompt with more detail" aria-label="Enhance prompt">
            <Wand2 className="size-4" />
          </button>
          <span className="flex-1" />
          {busy ? (
            <span className="whitespace-nowrap px-1 text-callout text-fg-faint">{busy}</span>
          ) : noModel ? (
            <SetUpAi />
          ) : (
            <span className="hidden whitespace-nowrap px-1 text-caption text-fg-ghost @2xl:inline">{focused ? 'Enter · Shift+Enter new line' : ''}</span>
          )}
          {extractingTexture ? (
            <ModeSplit
              onRun={run}
              disabled={!canRun || !!busy}
              title={
                textureMarks > 0
                  ? `Extract a seamless 1:1 texture from the marked area on ${textureOf.length > 1 ? `the ${textureOf.length} cards` : 'the card'} (Enter)`
                  : `Inspect ${textureOf.length > 1 ? 'the references' : 'the reference'} and suggest seamless textures in chat (Enter)`
              }
              main={<>{busy ? <Loader2 className="size-4 animate-spin" /> : <Repeat className="size-4" />} {textureMarks > 0 ? `Extract texture${textureOf.length > 1 ? ` ×${textureOf.length}` : ''}` : 'Suggest textures'}</>}
              items={[
                { icon: targets.length ? (draft.agentEdit ? Bot : PenLine) : Sparkles, name: targets.length ? 'Edit' : 'Generate', what: targets.length ? 'Change the edited cards with the text' : 'New images with the selected cards as references', on: false, pick: () => usePrompt.setState({ texture: false }) },
                { icon: Repeat, name: 'Extract texture', what: TEXTURE_WHAT, on: true, pick: () => {} },
              ]}
            />
          ) : making3d ? (
            <ModeSplit
              onRun={run}
              disabled={!canRun || !!busy}
              title={model3dOf.length ? `Generate solid 3D model(s) from ${model3dOf.length > 1 ? `the ${model3dOf.length} cards` : 'the card'} (Enter)` : 'Generate a solid 3D model from the prompt (Enter)'}
              main={<>{busy ? <Loader2 className="size-4 animate-spin" /> : <Box className="size-4" />} Make 3D {model3dOf.length > 1 ? `×${model3dOf.length}` : !model3dOf.length && draft.count > 1 ? `×${draft.count}` : ''}</>}
              items={[
                { icon: targets.length ? (draft.agentEdit ? Bot : PenLine) : Sparkles, name: targets.length ? 'Edit' : 'Generate', what: targets.length ? 'Change the edited cards with the text' : 'New images from the prompt', on: false, pick: () => usePrompt.setState({ model3d: false }) },
                { icon: Box, name: 'Make 3D', what: MODEL3D_WHAT, on: true, pick: () => {} },
              ]}
            />
          ) : splitting ? (
            <ModeSplit
              onRun={run}
              disabled={!canRun || !!busy}
              title={`Redraw ${splitOf.length > 1 ? `each of the ${splitOf.length} characters` : 'the character'} as a T-pose body plus its parts and weapons, new images made from the picture (Enter)`}
              main={<>{busy ? <Loader2 className="size-4 animate-spin" /> : <PersonStanding className="size-4" />} Split character{splitOf.length > 1 ? ` ×${splitOf.length}` : ''}</>}
              items={[
                { icon: targets.length ? (draft.agentEdit ? Bot : PenLine) : Sparkles, name: targets.length ? 'Edit' : 'Generate', what: targets.length ? 'Change the edited cards with the text' : 'New images with the selected cards as references', on: false, pick: () => usePrompt.setState({ character: false }) },
                { icon: PersonStanding, name: 'Split character', what: CHARACTER_WHAT, on: true, pick: () => {} },
              ]}
            />
          ) : reprompting ? (
            <ModeSplit
              onRun={run}
              disabled={!canRun || !!busy}
              title={`Edit the prompt with the agent and run the previous action again for ${repromptOf.length > 1 ? `each of the ${repromptOf.length} cards` : 'the card'} (Enter)`}
              main={<>{busy ? <Loader2 className="size-4 animate-spin" /> : <RotateCcw className="size-4" />} Re-prompt{repromptOf.length > 1 ? ` ×${repromptOf.length}` : ''}</>}
              items={[
                { icon: targets.length ? (draft.agentEdit ? Bot : PenLine) : Sparkles, name: targets.length ? 'Edit' : 'Generate', what: targets.length ? 'Change the edited cards with the text' : 'New images with the selected cards as references', on: false, pick: () => usePrompt.setState({ reprompt: false }) },
                { icon: RotateCcw, name: 'Re-prompt', what: REPROMPT_WHAT, on: true, pick: () => {} },
                ...(varyOf.length ? [{ icon: Shuffle, name: 'Variations', what: 'Several takes on the card, changing what you name (a colour, a pose…)', on: false, pick: () => usePrompt.setState({ vary: true, reprompt: false, animate: false, slides: false, character: false }) }] : []),
              ]}
            />
          ) : making ? (
            <ModeSplit
              onRun={run}
              disabled={!canRun || !!busy}
              title={`A slide card of ${slideOf.length > 1 ? `the ${slideOf.length} cards` : 'the card'} and their variations, laid out as the text asks (Enter)`}
              main={<>{busy ? <Loader2 className="size-4 animate-spin" /> : <Presentation className="size-4" />} Make slides</>}
              items={[
                { icon: targets.length ? (draft.agentEdit ? Bot : PenLine) : Sparkles, name: targets.length ? 'Edit' : 'Generate', what: targets.length ? 'Change the edited cards with the text' : 'New images with the selected cards as references', on: false, pick: () => usePrompt.setState({ slides: false }) },
                { icon: Presentation, name: 'Make slides', what: 'An ideation page of the selected cards for review (/slides)', on: true, pick: () => {} },
              ]}
            />
          ) : animating ? (
            <ModeSplit
              onRun={run}
              disabled={!canRun || !!busy}
              title={animOf.length ? `A ${animGrid.cols} × ${animGrid.rows} sprite sheet of ${animOf.length > 1 ? `each of the ${animOf.length} cards` : 'the card'}, doing what the text says (Enter)` : 'Draw a new animation from the text (Enter)'}
              main={<>{busy ? <Loader2 className="size-4 animate-spin" /> : <Film className="size-4" />} Animate {animOf.length > 1 ? `×${animOf.length}` : !animOf.length && draft.count > 1 ? `×${draft.count}` : ''}</>}
              items={[
                { icon: targets.length ? (draft.agentEdit ? Bot : PenLine) : Sparkles, name: targets.length ? 'Edit' : 'Generate', what: targets.length ? 'Change the edited cards with the text' : 'New images from the prompt', on: false, pick: () => usePrompt.setState({ animate: false }) },
                { icon: Film, name: 'Make animation', what: ANIMATE_WHAT, on: true, pick: () => {} },
              ]}
            />
          ) : vary ? (
            <ModeSplit
              onRun={run}
              disabled={!canRun || !!busy}
              title={`Make ${draft.varyCount} variation${draft.varyCount > 1 ? 's' : ''} of ${varyOf.length > 1 ? `each of the ${varyOf.length} cards` : 'the card'}, changing what the text names (Enter)`}
              main={<>{busy ? <Loader2 className="size-4 animate-spin" /> : <Shuffle className="size-4" />} Variations ×{draft.varyCount * varyOf.length}</>}
              items={[
                { icon: targets.length ? (draft.agentEdit ? Bot : PenLine) : Sparkles, name: targets.length ? 'Edit' : 'Generate', what: targets.length ? 'Change the edited cards with the text' : 'New images with the selected cards as references', on: false, pick: () => usePrompt.setState({ vary: false }) },
                { icon: Shuffle, name: 'Variations', what: 'Several takes on the card, changing what you name (a colour, a pose…)', on: true, pick: () => {} },
                ...(animOf.length ? [{ icon: Film, name: 'Make animation', what: ANIMATE_WHAT, on: false, pick: () => usePrompt.setState({ animate: true, vary: false, character: false }) }] : []),
              ]}
            />
          ) : targets.length ? (
            <ModeSplit
              onRun={run}
              disabled={!canRun || !!busy}
              title={deckCard ? (page ? `The agent changes ${pageLabel} only; every other page stays as it is (Enter)` : 'The agent changes the deck as the text asks; pages it is not asked about stay as they are (Enter)') : target && !target.image ? 'Extract: draw this box as its own picture (Enter)' : restyle ? `Redraw ${targets.length > 1 ? 'each' : 'it'} in ${styles.map((s) => s.name).join(' + ')}: a new version, same subject and composition (Enter)` : marks ? 'Edit with the marks drawn on the card and the text (Enter)' : `Apply the text as an edit${targets.length > 1 ? ` to each of the ${targets.length} cards` : ''}${refs.length ? `, with the ${refs.length > 1 ? `${refs.length} references` : 'reference'}` : ''} (Enter)`}
              main={
                <>
                  {busy || targets.some((s) => s.busy) ? <Loader2 className="size-4 animate-spin" /> : deckCard ? <Presentation className="size-4" /> : target && !target.image ? <Scissors className="size-4" /> : restyle ? <Palette className="size-4" /> : draft.agentEdit ? <Bot className="size-4" /> : <PenLine className="size-4" />}
                  {deckCard ? (page ? `Edit ${pageLabel.split(' · ')[0].toLowerCase()}` : 'Edit slides') : target && !target.image ? 'Extract' : restyle ? 'Restyle' : draft.agentEdit ? 'Agent edit' : 'Edit'}
                  {targets.length > 1 ? ` ×${targets.length}` : ''}
                </>
              }
              items={[
                { icon: draft.agentEdit ? Bot : PenLine, name: 'Edit', what: 'Change the edited cards with the text', on: true, pick: () => {} },
                { icon: MessageSquare, name: 'Chat', what: CHAT_WHAT, on: false, pick: () => setDraft({ mode: 'chat', vector: '' }) },
                ...(repromptOf.length ? [{ icon: RotateCcw, name: 'Re-prompt', what: REPROMPT_WHAT, on: false, pick: () => usePrompt.setState({ reprompt: true, vary: false, animate: false, slides: false, character: false }) }] : []),
                ...(varyOf.length ? [{ icon: Shuffle, name: 'Variations', what: 'Several takes on the card, changing what you name (a colour, a pose…)', on: false, pick: () => usePrompt.setState({ vary: true, character: false, reprompt: false }) }] : []),
                ...(animOf.length ? [{ icon: Film, name: 'Make animation', what: ANIMATE_WHAT, on: false, pick: () => usePrompt.setState({ animate: true, character: false, reprompt: false }) }] : []),
              ]}
            />
          ) : talk && !chat ? (
            <button className="btn-ai btn-lg" onClick={run} disabled={!canRun || !!busy} title="Start the chat (Enter)">
              {busy ? <Loader2 className="size-4 animate-spin" /> : <MessageSquare className="size-4" />} Chat
            </button>
          ) : chat ? (
            <button className="btn-ai btn-lg" onClick={run} disabled={!canRun || !!busy} title="Send the reply (Enter)">
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Bot className="size-4" />} Reply
            </button>
          ) : (
            <GenerateButton draft={draft} vector={vector} busy={!!busy} disabled={!canRun || !!busy} onRun={run} into={into.length} canVary={varyOf.length} canReprompt={repromptOf.length} />
          )}
        </div>
      </div>
    </div>
  )
}

/** The ⚙ chip: a summary of the settings, and one popover with all of them. */
function Settings({ target, vary, animating = -1 }: { target: { image: unknown } | undefined; vary: boolean; animating?: number }) {
  const draft = usePrompt((s) => s.draft)
  const ai = useAi((s) => s.state)
  const models = modelChoices(ai, 'image')
  // A model kept in the draft that can't be used any more counts as the default (as the server does).
  const picked = models.find((m) => m.ref === draft.model)
  const { caps } = useJob('image', draft.model)
  // Controls the image model does not take are left out.
  const hasQuality = caps?.quality !== false
  const [open, setOpen] = useState(false)
  const root = usePopover(open, () => setOpen(false))
  const q = hasQuality ? (QUALITY.find((x) => x.value === draft.quality)?.label ?? draft.quality) : ''
  const vector = draft.mode === 'plain' && !draft.seamless ? draft.vector : ''
  const anim = draft.mode === 'plain' && !draft.seamless && !draft.vector ? gridOfDraft(draft.animation) : null
  // Make-animation mode (animating = how many cards; 0: a new animation from the text): the grid.
  const summary = animating >= 0 ? `${draft.animGrid.replace('x', ' × ')}${animating ? '' : ` · ×${draft.count}`} · ${q}` : vary ? `×${draft.varyCount} · ${draft.varyStrength === 'strong' ? 'Bold' : 'Close'} · ${q}` : target ? `${target.image ? (draft.agentEdit ? 'Agent · ' : 'Plain · ') : ''}${q}` : `×${draft.count} · ${draft.seamless ? '1:1' : draft.aspect} · ${q}`
  return (
    <div className="min-w-0" ref={root}>
      <button className={clsx('bar-btn max-w-full whitespace-nowrap', open && 'bar-btn-on')} onClick={() => setOpen((v) => !v)} title="Settings: count, aspect, quality, model and output" data-prompt-settings>
        <Settings2 className="size-3.5 shrink-0" />
        <span className="truncate">{summary.replace(/(^| · )$/, '')}</span>
        {!target && !vary && animating < 0 && draft.seamless && <Repeat className="size-3 text-fg-muted" />}
        {!target && !vary && animating < 0 && draft.transparent && <span className="checker inline-block size-3 rounded-xs" />}
        {!target && !vary && animating < 0 && vector && <PenTool className="size-3 text-fg-muted" />}
        {!target && !vary && animating < 0 && anim && <Film className="size-3 text-fg-muted" />}
        {picked && <span className="max-w-20 truncate text-fg-faint">{picked.label}</span>}
      </button>
      {open && (
        <div className="popover absolute bottom-full left-0 mb-2 flex w-80 flex-col gap-2 text-callout">
          {animating >= 0 ? (
            <>
              <Row label="Frames">
                <Segmented value={draft.animGrid} onChange={(v) => setDraft({ animGrid: v })} options={ANIM_GRIDS.map(([c, r]) => ({ value: `${c}x${r}`, label: `${c} × ${r}`, title: `${c * r} frames` }))} />
              </Row>
              {animating === 0 && (
                <Row label="Count">
                  <Segmented value={String(draft.count)} onChange={(v) => setDraft({ count: Number(v) })} options={COUNTS.map((n) => ({ value: String(n), label: `×${n}` }))} />
                </Row>
              )}
            </>
          ) : vary ? (
            <>
              <Row label="Count">
                <Segmented value={String(draft.varyCount)} onChange={(v) => setDraft({ varyCount: Number(v) })} options={VARY_COUNTS.map((n) => ({ value: String(n), label: `×${n}`, title: `${n} of each selected card` }))} />
              </Row>
              <Row label="Range">
                <Segmented value={draft.varyStrength} onChange={(v) => setDraft({ varyStrength: v })} options={STRENGTHS} />
              </Row>
            </>
          ) : target ? (
            target.image ? (
              <Row label="Agent">
                <Toggle
                  on={draft.agentEdit}
                  onChange={(on) => setDraft({ agentEdit: on })}
                  title="On: the AI looks at the image, works out your short request, writes the edit and checks the result (tries again if it missed); ask for a review, ideas or a question and it answers in the card's chat. Off: your text goes to the image model as it is."
                >
                  {draft.agentEdit ? 'On: the agent writes the edit' : 'Off: your exact text'}
                </Toggle>
              </Row>
            ) : null
          ) : (
            <>
              <Row label="Count">
                <Segmented value={String(draft.count)} onChange={(v) => setDraft({ count: Number(v) })} options={COUNTS.map((n) => ({ value: String(n), label: `×${n}` }))} />
              </Row>
              <Row label="Aspect">
                <div className={clsx('flex-1', draft.seamless && 'pointer-events-none opacity-40')} title={draft.seamless ? 'Seamless textures are square' : 'Aspect ratio'}>
                  <Segmented value={draft.seamless ? '1:1' : draft.aspect} onChange={(v) => setDraft({ aspect: v as Aspect })} options={ASPECTS.map((a) => ({ value: a, label: a }))} />
                </div>
              </Row>
            </>
          )}
          {hasQuality && (
            <Row label="Quality">
              <Segmented value={draft.quality} onChange={(v) => setDraft({ quality: v })} options={QUALITY.map((x) => ({ ...x, title: x.value === 'low' ? 'Fastest' : undefined }))} />
            </Row>
          )}
          <Row label="Model">
            <select className="chip-select min-w-0 flex-1" value={picked?.ref ?? ''} onChange={(e) => setDraft({ model: e.target.value })} title="Image model">
              <option value="">Default model</option>
              {models.map((m) => (
                <option key={m.ref} value={m.ref}>
                  {m.label}
                </option>
              ))}
            </select>
          </Row>
          {!target && !vary && animating < 0 && (
            <>
              <div className="border-t border-line pt-2 text-caption text-fg-muted">Output</div>
              <div className="grid grid-cols-2 gap-1">
                <Toggle on={draft.seamless} onChange={(on) => setDraft({ seamless: on, vector: '', animation: '' })} title="Seamless texture: square, made to tile, then its seams are repainted so it tiles exactly (check it with Tile preview)">
                  <span className="inline-flex items-center gap-1"><Repeat className="size-3" /> Seamless</span>
                </Toggle>
                <Toggle on={draft.transparent} onChange={(on) => setDraft({ transparent: on })} title="Transparent background (isolated subject)">
                  <span className="inline-flex items-center gap-1"><span className="checker inline-block size-3 rounded-xs" /> Transparent</span>
                </Toggle>
                <Toggle
                  on={!!vector}
                  onChange={(on) => setDraft(on ? { vector: 'icon', mode: 'plain', seamless: false, animation: '' } : { vector: '' })}
                  title="Vector: make vector cards instead of pictures (an icon or logo written as SVG, or an illustration drawn flat and traced)"
                >
                  <span className="inline-flex items-center gap-1"><PenTool className="size-3" /> Vector</span>
                </Toggle>
                <Toggle
                  on={!!anim}
                  onChange={(on) => setDraft(on ? { animation: '4x2', mode: 'plain', seamless: false, vector: '' } : { animation: '' })}
                  title="Animation: the image model draws a sprite sheet (frames in a grid) that plays on its card"
                >
                  <span className="inline-flex items-center gap-1"><Film className="size-3" /> Animation</span>
                </Toggle>
              </div>
              {draft.transparent && caps?.transparent === false && (
                <div className="flex items-center gap-2 text-caption text-fg-muted">
                  Transparency <Approximate what="transparency" />
                </div>
              )}
              {anim && (
                <Segmented
                  value={draft.animation!}
                  onChange={(v) => setDraft({ animation: v })}
                  options={ANIM_GRIDS.map(([c, r]) => ({ value: `${c}x${r}`, label: `${c} × ${r}`, title: `${c * r} frames` }))}
                />
              )}
              {vector && (
                <Segmented
                  value={vector}
                  onChange={(v) => setDraft({ vector: v })}
                  options={[
                    { value: 'icon', label: 'Icon / logo (SVG)', title: 'The chat model writes the SVG (cheap, clean shapes)' },
                    { value: 'illustration', label: 'Illustration (traced)', title: 'The image model draws flat art and it is traced (16 colours)' },
                  ]}
                />
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** '4x2' → { cols: 4, rows: 2 }. */
function gridOfDraft(a: string | undefined) {
  const m = a?.match(/^(\d+)x(\d+)$/)
  return m ? { cols: Number(m[1]), rows: Number(m[2]) } : null
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-12 shrink-0 text-caption text-fg-muted">{label}</span>
      <div className="flex min-w-0 flex-1">{children}</div>
    </div>
  )
}

/** Generate as a split button: the main part runs the current mode, ▾ picks Generate, Explore or Agent. */
function GenerateButton({ draft, vector, busy, disabled, onRun, into = 0, canVary = 0, canReprompt = 0 }: { draft: Draft; vector: string; busy: boolean; disabled: boolean; onRun: () => void; into?: number; canVary?: number; canReprompt?: number }) {
  const [open, setOpen] = useState(false)
  const root = usePopover(open, () => setOpen(false))
  const mode = MODES.find((m) => m.mode === draft.mode) ?? MODES[0]
  const label = draft.mode === 'agent' ? 'Plan' : draft.mode === 'explore' ? 'Explore' : vector ? 'Draw vector' : draft.animation && !draft.seamless ? 'Generate animation' : 'Generate'
  return (
    <div className="flex" ref={root}>
      <button className="btn-ai btn-lg rounded-r-none pr-3" onClick={onRun} disabled={disabled} title={`${mode.name}: ${mode.what} (Enter)`} data-generate>
        {busy ? <Loader2 className="size-4 animate-spin" /> : <mode.icon className="size-4" />}
        {label} {draft.mode === 'plain' && into ? `into ${into === 1 ? 'the card' : `${into} cards`}` : draft.mode !== 'agent' && draft.count > 1 && `×${draft.count}`}
      </button>
      <button className="btn-ai btn-lg btn-icon rounded-l-none border-l border-ink/20" onClick={() => setOpen((v) => !v)} aria-label="Choose what Generate does" title="Generate, Explore, Chat or Agent" data-generate-mode>
        <ChevronDown className="size-4" />
      </button>
      {open && (
        <div className="menu absolute bottom-full right-0 mb-2 w-72">
          {MODES.map((m) => (
            <button
              key={m.mode}
              className="menu-item group h-auto items-start py-1"
              onClick={() => {
                setDraft(m.mode === 'plain' ? { mode: 'plain' } : { mode: m.mode, vector: '' })
                setOpen(false)
              }}
            >
              <m.icon className="mt-0.5 size-4 shrink-0 text-fg-muted group-hover:text-on-accent" />
              <span className="min-w-0 flex-1">
                <span className="block text-body text-fg group-hover:text-on-accent">{m.name}</span>
                <span className="line-clamp-2 text-caption text-fg-faint group-hover:text-on-accent/80">{m.what}</span>
              </span>
              {draft.mode === m.mode && <Check className="mt-0.5 size-4 shrink-0 text-sel group-hover:text-on-accent" />}
            </button>
          ))}
          <div className="menu-sep" />
          <button className="menu-item group h-auto items-start py-1" onClick={() => (usePrompt.setState({ model3d: true, animate: false, vary: false, character: false, slides: false, reprompt: false }), setOpen(false))}>
            <Box className="mt-0.5 size-4 shrink-0 text-fg-muted group-hover:text-on-accent" />
            <span className="min-w-0 flex-1">
              <span className="block text-body text-fg group-hover:text-on-accent">Make 3D</span>
              <span className="line-clamp-2 text-caption text-fg-faint group-hover:text-on-accent/80">{MODEL3D_WHAT}</span>
            </span>
          </button>
          <button className="menu-item group h-auto items-start py-1" onClick={() => (usePrompt.setState({ animate: true, vary: false, character: false, model3d: false }), setOpen(false))}>
            <Film className="mt-0.5 size-4 shrink-0 text-fg-muted group-hover:text-on-accent" />
            <span className="min-w-0 flex-1">
              <span className="block text-body text-fg group-hover:text-on-accent">Make animation</span>
              <span className="line-clamp-2 text-caption text-fg-faint group-hover:text-on-accent/80">{ANIMATE_WHAT}</span>
            </span>
          </button>
          {canVary > 0 && (
            <>
            <div className="menu-sep" />
            <button className="menu-item group h-auto items-start py-1" onClick={() => (usePrompt.setState({ texture: true, character: false, slides: false, animate: false, vary: false, reprompt: false, model3d: false }), setOpen(false))}>
              <Repeat className="mt-0.5 size-4 shrink-0 text-fg-muted group-hover:text-on-accent" />
              <span className="min-w-0 flex-1">
                <span className="block text-body text-fg group-hover:text-on-accent">Extract texture</span>
                <span className="line-clamp-2 text-caption text-fg-faint group-hover:text-on-accent/80">{TEXTURE_WHAT}</span>
              </span>
            </button>
            <button className="menu-item group h-auto items-start py-1" onClick={() => (usePrompt.setState({ character: true, slides: false, animate: false, vary: false }), setOpen(false))}>
              <PersonStanding className="mt-0.5 size-4 shrink-0 text-fg-muted group-hover:text-on-accent" />
              <span className="min-w-0 flex-1">
                <span className="block text-body text-fg group-hover:text-on-accent">Split character</span>
                <span className="line-clamp-2 text-caption text-fg-faint group-hover:text-on-accent/80">{CHARACTER_WHAT}</span>
              </span>
            </button>
            <button className="menu-item group h-auto items-start py-1" onClick={() => (usePrompt.setState({ slides: true, animate: false, vary: false, character: false }), setOpen(false))}>
              <Presentation className="mt-0.5 size-4 shrink-0 text-fg-muted group-hover:text-on-accent" />
              <span className="min-w-0 flex-1">
                <span className="block text-body text-fg group-hover:text-on-accent">Make slides</span>
                <span className="line-clamp-2 text-caption text-fg-faint group-hover:text-on-accent/80">An ideation page of {canVary > 1 ? `the ${canVary} selected cards` : 'the selected card'} and their variations, for review</span>
              </span>
            </button>
            <button className="menu-item group h-auto items-start py-1" onClick={() => (usePrompt.setState({ vary: true, character: false, reprompt: false }), setOpen(false))}>
              <Shuffle className="mt-0.5 size-4 shrink-0 text-fg-muted group-hover:text-on-accent" />
              <span className="min-w-0 flex-1">
                <span className="block text-body text-fg group-hover:text-on-accent">Variations</span>
                <span className="line-clamp-2 text-caption text-fg-faint group-hover:text-on-accent/80">Several takes on {canVary > 1 ? `each of the ${canVary} selected cards` : 'the selected card'}, changing what you name</span>
              </span>
            </button>
            {canReprompt > 0 && (
              <button className="menu-item group h-auto items-start py-1" onClick={() => (usePrompt.setState({ reprompt: true, vary: false, animate: false, slides: false, character: false }), setOpen(false))}>
                <RotateCcw className="mt-0.5 size-4 shrink-0 text-fg-muted group-hover:text-on-accent" />
                <span className="min-w-0 flex-1">
                  <span className="block text-body text-fg group-hover:text-on-accent">Re-prompt</span>
                  <span className="line-clamp-2 text-caption text-fg-faint group-hover:text-on-accent/80">Edit the prompt with the agent and run the previous action again</span>
                </span>
              </button>
            )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** A split button: the main part runs, ▾ (when there is a choice) picks what it does. */
function ModeSplit({ main, title, disabled, onRun, items }: {
  main: React.ReactNode
  title: string
  disabled: boolean
  onRun: () => void
  items?: { icon: typeof Sparkles; name: string; what: string; on: boolean; pick: () => void }[]
}) {
  const [open, setOpen] = useState(false)
  const root = usePopover(open, () => setOpen(false))
  if (!items)
    return (
      <button className="btn-ai btn-lg" onClick={onRun} disabled={disabled} title={title}>
        {main}
      </button>
    )
  return (
    <div className="flex" ref={root}>
      <button className="btn-ai btn-lg rounded-r-none pr-3" onClick={onRun} disabled={disabled} title={title}>
        {main}
      </button>
      <button className="btn-ai btn-lg btn-icon rounded-l-none border-l border-ink/20" onClick={() => setOpen((v) => !v)} aria-label="Choose what the button does" title="Edit, chat or make variations" data-card-mode>
        <ChevronDown className="size-4" />
      </button>
      {open && (
        <div className="menu absolute bottom-full right-0 mb-2 w-72">
          {items.map((m) => (
            <button key={m.name} className="menu-item group h-auto items-start py-1" onClick={() => (m.pick(), setOpen(false))}>
              <m.icon className="mt-0.5 size-4 shrink-0 text-fg-muted group-hover:text-on-accent" />
              <span className="min-w-0 flex-1">
                <span className="block text-body text-fg group-hover:text-on-accent">{m.name}</span>
                <span className="line-clamp-2 text-caption text-fg-faint group-hover:text-on-accent/80">{m.what}</span>
              </span>
              {m.on && <Check className="mt-0.5 size-4 shrink-0 text-sel group-hover:text-on-accent" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** The Context menu: the project's modules that don't always apply, to pick for the next pictures. */
function ContextPicker() {
  const ctx = useProjectContext((s) => s.ctx)
  const active = usePrompt((s) => s.draft.context)
  const mods = liveModules(ctx).filter((m) => m.use !== 'always')
  const always = liveModules(ctx).filter((m) => m.use === 'always')
  return (
    <div className="menu absolute bottom-full left-0 mb-2 w-80">
      <div className="flex max-h-80 flex-col overflow-y-auto">
        {mods.map((m) => (
          <button key={`${m.folder}:${m.id}`} onClick={() => toggleContext(m.id)} className={clsx('menu-item group h-auto flex-col items-start gap-0 py-1', active.includes(m.id) && 'bg-control-on')}>
            <span className={clsx('flex w-full items-center gap-1 text-body group-hover:text-on-accent', active.includes(m.id) ? 'text-fg' : 'text-fg-2')}>
              {active.includes(m.id) && <Check className="size-3" />}
              {m.name}
            </span>
            <span className="line-clamp-1 w-full text-caption text-fg-faint group-hover:text-on-accent/80">{m.when || whenLine(m)}</span>
          </button>
        ))}
      </div>
      <div className="menu-sep" />
      <div className="px-2 py-1 text-caption leading-snug text-fg-faint">
        {active.length ? 'Picked ones go with every new picture until you take them off.' : 'None picked: each picture gets the ones its type and frame call for, or that the AI finds fit.'}
        {always.length > 0 && ` Always on: ${always.map((m) => m.name).join(', ')}.`}
      </div>
    </div>
  )
}

function StylePicker({ onClose }: { onClose: () => void }) {
  // Select the stable array and filter here: a selector returning a new array each time loops forever.
  const all = usePrompt((s) => s.presets)
  const presets = useMemo(() => all.filter((p) => p.kind === 'style'), [all])
  const active = usePrompt((s) => s.draft.styles)
  useEffect(() => {
    const close = () => onClose()
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    const t = setTimeout(() => addEventListener('pointerdown', close), 0)
    addEventListener('keydown', onKey, true)
    return () => {
      clearTimeout(t)
      removeEventListener('pointerdown', close)
      removeEventListener('keydown', onKey, true)
    }
  }, [onClose])
  return (
    <div className="menu absolute bottom-full left-0 mb-2 w-80" onPointerDown={(e) => e.stopPropagation()}>
      <div className="flex max-h-80 flex-col overflow-y-auto">
        {presets.map((p) => (
          <button key={p.id} onClick={() => toggleStyle(p)} className={clsx('menu-item group h-auto items-start py-1 flex-col gap-0', active.includes(p.id) && 'bg-control-on')}>
            <div className={clsx('flex w-full items-center gap-1 text-body group-hover:text-on-accent', active.includes(p.id) ? 'text-fg' : 'text-fg-2')}>
              {p.favorite && <Star className="size-3 fill-star text-star" />}
              {p.name}
            </div>
            <div className="line-clamp-2 w-full text-caption text-fg-faint group-hover:text-on-accent/80">{p.prompt}</div>
          </button>
        ))}
        {!presets.length && <div className="px-2 py-1 text-body text-fg-faint">No styles yet: add one in the Presets tab.</div>}
      </div>
    </div>
  )
}
