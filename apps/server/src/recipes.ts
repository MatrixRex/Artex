/** Recipes and their runs: chains of steps that run on their own, over a set of cards.
 *
 * A run keeps its current set (card ids), the step it is on and a log. Starting a step usually queues jobs; the
 * runner checks every few seconds whether those jobs and cards are done, then finishes the step and starts the
 * next. 'ask_me' pauses the run until you pick. Each run has an image budget. Runs survive restarts.
 */
import {
  ASPECTS, BUILTIN_RECIPES, boxStr, caps, hasOldSteps, OLD_RECIPE_NAMES, prompts, STEPS, upgradeSteps, type Box, type Recipe, type RecipeRunView, type RunLog, type Step, type StepType,
} from '@studio/core'
import { json } from './db.ts'
import { rerun, runEdit } from './edit.ts'
import { events } from './events.ts'
import { closestAspect, optAspect, runGenerate, runRestyle, runVariations, type GenPayload } from './gen.ts'
import { isTransparent } from './imaging.ts'
import { cropOf, runDetect, runExtract } from './jobs.ts'
import { addToFrame, cardSize, newFrame, stackCardSize, versionCardSize } from './layout.ts'
import { getPresets, getSettings, lib, listPresets } from './library.ts'
import { NotFound, Project, type StackRow } from './project.ts'
import { describeCards, queue } from './queue.ts'
import { askJson } from './ai/index.ts'
import { chatCards, linkRunResult, startAnswer } from './chat.ts'
import { readChatSoon } from './memory.ts'
import { refIds } from './refs.ts'
import { runVectorize } from './vectorAI.ts'
import { makeViews } from './views.ts'
import { runMakeSlides } from './slides.ts'
import { contextBlock } from './context.ts'

lib.exec(`CREATE TABLE IF NOT EXISTS recipes (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', input TEXT NOT NULL DEFAULT 'text',
  steps TEXT NOT NULL, builtin INTEGER NOT NULL DEFAULT 0, updated REAL NOT NULL);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, recipe TEXT NOT NULL DEFAULT '', name TEXT NOT NULL,
  steps TEXT NOT NULL, input TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, step INTEGER NOT NULL DEFAULT 0,
  sub TEXT NOT NULL DEFAULT '{}', memo TEXT NOT NULL DEFAULT '{}', cards TEXT NOT NULL DEFAULT '[]', wait TEXT NOT NULL DEFAULT '{}',
  log TEXT NOT NULL DEFAULT '[]', images INTEGER NOT NULL DEFAULT 0, max_images INTEGER NOT NULL DEFAULT 60,
  question TEXT NOT NULL DEFAULT '', created REAL NOT NULL, updated REAL NOT NULL);`)

{
  const ins = lib.prepare('INSERT OR IGNORE INTO recipes (id, name, description, input, steps, builtin, updated) VALUES (?,?,?,?,?,1,?)')
  for (const r of BUILTIN_RECIPES) ins.run(r.id, r.name, r.description, r.input, JSON.stringify(r.steps), Date.now())
  // Built-ins saved with the steps from before the presets get the current ones; ones with their old name get the
  // current name and description.
  const upd = lib.prepare('UPDATE recipes SET description = ?, steps = ?, updated = ? WHERE id = ? AND builtin = 1')
  const rename = lib.prepare('UPDATE recipes SET name = ?, description = ?, updated = ? WHERE id = ? AND builtin = 1 AND name = ?')
  for (const r of BUILTIN_RECIPES) {
    const row = lib.prepare('SELECT steps FROM recipes WHERE id = ?').get(r.id) as { steps: string } | undefined
    if (row && hasOldSteps(json(row.steps, []))) upd.run(r.description, JSON.stringify(r.steps), Date.now(), r.id)
    if (OLD_RECIPE_NAMES[r.id]) rename.run(r.name, r.description, Date.now(), r.id, OLD_RECIPE_NAMES[r.id])
  }
}

// ---------------------------------------------------------------------------
// Recipe library
// ---------------------------------------------------------------------------

export function listRecipes(): Recipe[] {
  return (lib.prepare('SELECT * FROM recipes ORDER BY builtin DESC, name').all() as any[]).map((r) => ({
    id: r.id, name: r.name, description: r.description, input: r.input, steps: upgradeSteps(json(r.steps, [])), builtin: !!r.builtin,
  }))
}

const validSteps = (steps: unknown): Step[] =>
  upgradeSteps(steps)
    .filter((s): s is Step => !!s && typeof s === 'object' && (s as Step).type in STEPS)
    .map((s) => ({ type: s.type, params: s.params && typeof s.params === 'object' ? s.params : {}, note: s.note }))

export function saveRecipe(r: Partial<Recipe> & { name: string }): Recipe {
  const id = r.id || `recipe-${Date.now().toString(36)}`
  const steps = validSteps(r.steps)
  if (!steps.length) throw new Error('A recipe needs at least one step')
  const cur = lib.prepare('SELECT builtin FROM recipes WHERE id = ?').get(id) as { builtin: number } | undefined
  lib
    .prepare(`INSERT INTO recipes (id, name, description, input, steps, builtin, updated) VALUES (?,?,?,?,?,?,?)
              ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description, input=excluded.input, steps=excluded.steps, updated=excluded.updated`)
    .run(id, r.name.trim() || 'Recipe', r.description ?? '', r.input ?? 'text', JSON.stringify(steps), cur?.builtin ?? 0, Date.now())
  return listRecipes().find((x) => x.id === id)!
}

export function deleteRecipe(id: string) {
  lib.prepare('DELETE FROM recipes WHERE id = ? AND builtin = 0').run(id)
}

export function resetRecipe(id: string) {
  const b = BUILTIN_RECIPES.find((r) => r.id === id)
  if (b) saveRecipe(b)
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

interface Wait {
  batches?: number[]
  stacks?: string[]
}

interface Run {
  id: number
  project: string
  name: string
  steps: Step[]
  input: string
  status: RecipeRunView['status']
  step: number
  sub: Record<string, any> // state of the current step
  memo: Record<string, any> // shared across steps (scores, concept)
  set: string[]
  wait: Wait
  log: RunLog[]
  images: number
  maxImages: number
  question: RecipeRunView['question'] | null
  created: number
}

/** A run saved with older steps: they are upgraded (a done one stays one step), and the step number moves back past
 *  the steps that are gone. */
function upgradeStepsOfRun(steps: Step[], step: number) {
  const past = steps.slice(0, step + 1).flatMap((s) => (hasOldSteps([s]) ? upgradeSteps([s]).slice(0, 1) : [s]))
  const dropped = steps.slice(0, step).filter((s) => !upgradeSteps([s]).length).length
  return { steps: [...past, ...upgradeSteps(steps.slice(step + 1))], step: step - dropped }
}

function load(id: number): Run | null {
  const r = lib.prepare('SELECT * FROM runs WHERE id = ?').get(id) as any
  if (!r) return null
  return {
    id: r.id, project: r.project, name: r.name, ...upgradeStepsOfRun(json(r.steps, []), r.step), input: r.input, status: r.status,
    sub: json(r.sub, {}), memo: json(r.memo, {}), set: json(r.cards, []), wait: json(r.wait, {}), log: json(r.log, []),
    images: r.images, maxImages: r.max_images, question: json(r.question, null), created: r.created,
  }
}

function save(run: Run) {
  lib
    .prepare('UPDATE runs SET status=?, steps=?, step=?, sub=?, memo=?, cards=?, wait=?, log=?, images=?, question=?, updated=? WHERE id=?')
    .run(run.status, JSON.stringify(run.steps), run.step, JSON.stringify(run.sub), JSON.stringify(run.memo), JSON.stringify(run.set), JSON.stringify(run.wait),
      JSON.stringify(run.log.slice(-200)), run.images, JSON.stringify(run.question), Date.now(), run.id)
  events.emit({ type: 'runs', project: run.project })
}

const say = (run: Run, text: string) => run.log.push({ t: Date.now(), text })

/** One notification for a whole run (its batches stay quiet: queue.forRun), naming the cards it ends with. */
function notifyRun(run: Run, title: string, body?: string) {
  let cards: string[] = []
  try {
    const p = Project.get(run.project)
    cards = run.set.filter((id) => p.stack(id) && !p.stack(id)!.hidden)
    body ??= cards.length ? `${cards.length} card${cards.length === 1 ? '' : 's'}: ${describeCards(p, cards)}` : 'No cards in the result'
  } catch {}
  events.emit({ type: 'notify', project: run.project, title, body: body ?? '', cards })
}

export function toView(run: Run): RecipeRunView {
  return {
    id: run.id, project: run.project, name: run.name, status: run.status, step: run.step, steps: run.steps, set: run.set, log: run.log,
    images: run.images, maxImages: run.maxImages, question: run.question ?? undefined, created: run.created, updated: Date.now(),
  }
}

export function listRuns(projectId: string, limit = 50): RecipeRunView[] {
  return (lib.prepare('SELECT id FROM runs WHERE project = ? ORDER BY id DESC LIMIT ?').all(projectId, limit) as { id: number }[])
    .map((r) => load(r.id)!)
    .map(toView)
}

export interface StartRun {
  recipe?: string
  steps?: Step[]
  name?: string
  input?: string
  selection?: string[]
  /** Started from a chat's plan: the run's set is the cards the chat is linked to (not the board selection). */
  chat?: string
  maxImages?: number
}

export async function startRun(p: Project, r: StartRun) {
  const recipe = r.recipe ? listRecipes().find((x) => x.id === r.recipe) : null
  const steps = validSteps(r.steps ?? recipe?.steps)
  if (!steps.length) throw new Error('Nothing to run')
  const input = (r.input ?? '').trim()
  const chat = r.chat ? p.stack(r.chat) : null
  // From a chat: the cards its agent sees (the pictures attached to its replies).
  const selection = chat ? chatCards(p, chat).map((s) => s.id) : (r.selection ?? []).filter((id) => {
    const s = p.stack(id)
    return !!s && !s.hidden && s.kind !== 'chat'
  })
  if (recipe?.input === 'text' && !input) throw new Error(`"${recipe.name}" needs a text input`)
  if (recipe?.input === 'selection' && !selection.length) throw new Error(`"${recipe.name}" needs selected cards`)
  const now = Date.now()
  const id = Number(
    lib
      .prepare('INSERT INTO runs (project, recipe, name, steps, input, status, cards, max_images, created, updated) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(p.id, recipe?.id ?? '', r.name || recipe?.name || 'Run', JSON.stringify(steps), input, 'running', JSON.stringify(selection),
        Math.max(1, Math.min(1000, Math.round(r.maxImages ?? 60))), now, now).lastInsertRowid,
  )
  const run = load(id)!
  // Each card's picture at the start, for steps that go back to it (refs / against "start").
  run.memo.start = pictureMap(p, selection)
  // The chat the plan came from gets the result (linkRunResult).
  if (chat) run.memo.chat = chat.id
  // Running the plan is agreeing to it: the memory reads the chat now.
  if (chat) readChatSoon(p, chat.id)
  say(run, `Started${input ? `: "${input.slice(0, 80)}"` : ''}${selection.length ? ` with ${selection.length} card(s)${chat ? ' from the chat' : ''}` : ''}`)
  save(run)
  await advance(run)
  return id
}

export function cancelRun(projectId: string, id: number) {
  const run = load(id)
  if (!run || run.project !== projectId) throw new Error('No such run')
  if (run.status === 'running' || run.status === 'waiting') {
    run.status = 'cancelled'
    run.question = null
    say(run, 'Cancelled')
    save(run)
    queue.cancelRun(projectId, id)
  }
}

export async function resolveRun(projectId: string, id: number, chosen: string[]) {
  const run = load(id)
  if (!run || run.project !== projectId || run.status !== 'waiting') throw new Error('This run is not waiting for you')
  run.set = chosen.filter((c) => run.question?.choices.includes(c))
  if (!run.set.length) throw new Error('Pick at least one')
  say(run, `You picked ${run.set.length}`)
  run.question = null
  run.status = 'running'
  run.step++
  run.sub = {}
  save(run)
  await advance(run)
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

interface Ctx {
  p: Project
  run: Run
  params: Record<string, any>
  stacks: () => StackRow[]
}

type Outcome = { set?: string[]; wait?: Wait; question?: Run['question'] }

interface Impl {
  /** Rough image count, checked against the budget before the step starts. */
  estimate?(c: Ctx): number
  start(c: Ctx): Promise<Outcome> | Outcome
  /** Called once the awaited jobs are done; may wait again (loops). Default: keep the set. */
  finish?(c: Ctx): Promise<Outcome> | Outcome
}

const withImage = (c: Ctx) => c.stacks().filter((s) => s.active_image)
/** Picture cards of the set (with or without a picture yet). */
const pictures = (c: Ctx) => c.stacks().filter((s) => caps(s.kind).pictureEdits)
/** Cards still to draw: a box on a source, or a planned card. */
const toExtract = (c: Ctx) => pictures(c).filter((s) => !s.active_image)
/** The cards an edit step changes: the ones its "cards" names (ids or labels), else the whole set. Names that match no
 *  card of the set (a pasted reference's id, a name the planner made up) fall back to the whole set too. */
const editTargets = (c: Ctx) => {
  const names = String(c.params.cards ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)
  const cards = withImage(c)
  const named = cards.filter((s) => names.includes(s.id.toLowerCase()) || (!!s.label && names.includes(s.label.toLowerCase())))
  return { cards: named.length ? named : cards, missed: names.length > 0 && !named.length }
}
/** The prompt preset a run_preset step names. */
const presetOf = (c: Ctx) => listPresets().find((p) => p.kind === 'snippet' && p.id === String(c.params.preset ?? ''))
const num = (v: unknown, d: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d)
const lastBatch = () => queue.lastBatch

/** A Generate step that makes new cards (one into new versions runs on its own). */
const newCards = (step: Step | undefined) => step?.type === 'generate' && step.params?.into !== 'new version'

/** Params of each Generate step from the current one to the last of the row. */
const generateRow = (c: Ctx) => {
  const out: Record<string, any>[] = []
  for (let i = c.run.step; newCards(c.run.steps[i]); i++) out.push(paramsOf(c.run.steps[i], c.run.input))
  return out
}

/** The reference pictures of a row of Generate steps that make new cards, as the first of the row picks them. */
async function rowRefs(c: Ctx) {
  const cards = c.params.refs === 'start' ? Object.keys(c.run.memo.start ?? {}).map((id) => c.p.stack(id)).filter((s): s is StackRow => !!s) : c.params.refs === 'none' ? [] : withImage(c)
  const images = c.params.refs === 'start' ? cards.map((s) => startOf(c, s)) : cards.map((s) => s.active_image)
  if (c.params.original) for (const s of cards) images.push(await originalOf(c, s))
  return [...new Set(images.filter((x): x is string => !!x))]
}

const IMPL: Record<StepType, Impl> = {
  // Generate steps in a row are siblings: each uses the references the first one had (not the one before's result),
  // and the set after them is all their results. Nothing waits on a sibling, so the whole row starts at once.
  generate: {
    estimate: (c) => (newCards(c.run.steps[c.run.step]) ? generateRow(c).reduce((n, params) => n + num(params.count, 4), 0) : withImage(c).filter((s) => !s.busy).length),
    async start(c) {
      if (!newCards(c.run.steps[c.run.step])) return generateVersions(c)
      if (!newCards(c.run.steps[c.run.step - 1]) || !c.run.memo.gen) c.run.memo.gen = { images: await rowRefs(c), out: [] }
      const row = generateRow(c)
      const ids: string[] = []
      const batches: number[] = []
      const refId = (c.run.memo.gen.images as string[] | undefined)?.[0]
      const refImg = refId ? c.p.image(refId) : undefined
      const fallbackAspect = refImg ? closestAspect(refImg.w / refImg.h) : '1:1'
      for (let i = 0; i < row.length; i++) {
        const params = row[i]
        const seamless = !!params.seamless
        const rawAspect = optAspect(c.run.steps[c.run.step + i]?.params?.aspect)
        ids.push(...(await runGenerate(c.p, {
          prompt: params.prompt ?? c.run.input, name: params.name, count: num(params.count, 4), aspect: seamless ? '1:1' : (rawAspect ?? fallbackAspect), quality: params.quality ?? 'medium',
          // Runs saved before the refs option kept card ids.
          seamless, transparent: seamless ? false : !!params.transparent, styles: params.styles ?? [], refs: c.run.memo.gen.refs ?? [], refImages: c.run.memo.gen.images, mode: 'plain',
          vector: !seamless && (params.vector === 'icon' || params.vector === 'illustration') ? params.vector : undefined,
        })))
        batches.push(lastBatch())
      }
      c.run.sub.result = ids
      c.run.sub.last = c.run.step + row.length - 1
      if (row.length > 1) say(c.run, `Generate steps ${c.run.step + 1}–${c.run.sub.last + 1} run together`)
      return { wait: { batches, stacks: ids } }
    },
    finish(c) {
      if (!newCards(c.run.steps[c.run.step])) return { set: (c.run.sub.result ?? []).filter((id: string) => !c.p.stack(id)?.error) }
      // Cards that failed drop out of the set.
      c.run.memo.gen.out = [...c.run.memo.gen.out, ...c.run.sub.result].filter((id: string) => !c.p.stack(id)?.error)
      // The row's other steps ran with this one: the run goes on after the last of them.
      if (c.run.sub.last > c.run.step) c.run.step = c.run.sub.last
      return { set: c.run.memo.gen.out }
    },
  },
  explore: {
    estimate: (c) => num(c.params.count, 8),
    async start(c) {
      const ids = await runGenerate(c.p, {
        prompt: c.params.brief ?? c.run.input, count: num(c.params.count, 8), aspect: c.params.aspect ?? '1:1', quality: c.params.quality ?? 'low',
        transparent: false, styles: c.params.styles ?? [], refs: withImage(c).map((s) => s.id), mode: 'explore',
      })
      c.run.sub.result = ids
      return { wait: { batches: [lastBatch()], stacks: ids } }
    },
    finish: (c) => ({ set: c.run.sub.result }),
  },
  variations: {
    estimate: (c) => num(c.params.count, 4) * withImage(c).length,
    async start(c) {
      const ids = await runVariations(c.p, {
        stacks: withImage(c).map((s) => s.id), count: num(c.params.count, 4), strength: c.params.strength === 'strong' ? 'strong' : 'subtle',
        prompt: c.params.prompt, quality: c.params.quality,
      })
      c.run.sub.result = ids
      return { wait: { batches: [lastBatch()], stacks: ids } }
    },
    finish: (c) => ({ set: c.run.sub.result }),
  },
  restyle: {
    estimate: (c) => (c.params.styles?.length || listPresets().filter((p) => p.kind === 'style').length) * withImage(c).length,
    start(c) {
      const styles: string[] = c.params.styles?.length ? c.params.styles : listPresets().filter((p) => p.kind === 'style').map((p) => p.id)
      const ids = runRestyle(c.p, withImage(c).map((s) => s.id), styles, c.params.quality)
      c.run.sub.result = ids
      return { wait: { batches: [lastBatch()], stacks: ids } }
    },
    finish: (c) => ({ set: c.run.sub.result }),
  },
  vectorize: {
    estimate: (c) => (c.params.redraw ? withImage(c).filter((s) => caps(s.kind).trace).length : 0),
    start(c) {
      const ids = runVectorize(c.p, {
        stacks: withImage(c).map((s) => s.id), colors: num(c.params.colors, 16), detail: c.params.detail, redraw: !!c.params.redraw, quality: c.params.quality,
      })
      c.run.sub.result = ids
      return { wait: { batches: [lastBatch()], stacks: ids } }
    },
    finish: (c) => ({ set: c.run.sub.result }),
  },
  detect: {
    start(c) {
      const sources = withImage(c).filter((s) => caps(s.kind).pictureEdits)
      if (!sources.length) throw new Error('Detect needs image cards')
      const batches: number[] = []
      for (const s of sources) {
        runDetect(c.p, s.id)
        batches.push(lastBatch())
      }
      c.run.sub = { sources: sources.map((s) => s.active_image), since: Date.now() }
      return { wait: { batches } }
    },
    finish(c) {
      const found = c.p.stacks({ kind: 'image' }).filter((s) => !!s.data.box && c.run.sub.sources.includes(s.data.box.image) && s.created >= c.run.sub.since)
      say(c.run, `Found ${found.length} objects`)
      return { set: found.map((s) => s.id) }
    },
  },
  extract: {
    estimate: (c) => toExtract(c).length,
    start(c) {
      const todo = toExtract(c).filter((s) => !s.busy).map((s) => s.id)
      if (!todo.length) return {}
      runExtract(c.p, todo)
      return { wait: { batches: [lastBatch()], stacks: todo } }
    },
  },
  edit: {
    estimate: (c) => editTargets(c).cards.length,
    async start(c) {
      const text = String(c.params.prompt ?? '').trim()
      if (!text) throw new Error('Say what to change')
      const { cards, missed } = editTargets(c)
      if (!cards.length) throw new Error('Edit needs image cards')
      if (missed) say(c.run, `None of "${c.params.cards}" is in the set: editing all ${cards.length} card${cards.length === 1 ? '' : 's'} of it`)
      const wait: string[] = []
      for (const s of cards.filter((s) => !s.busy)) wait.push((await runEdit(c.p, { stack: s.id, kind: 'edit', text, aspect: optAspect(c.params.aspect), quality: String(c.params.quality ?? 'medium') })).wait)
      return wait.length ? { wait: { stacks: wait } } : { set: [] }
    },
    // The set goes on with the edited cards (their new versions), not the ones left as they were.
    finish: (c) => ({ set: (c.run.wait.stacks ?? []).filter((id) => !c.p.stack(id)?.error) }),
  },
  run_preset: {
    estimate: (c) => (presetOf(c)?.mode ?? 'edit') === 'edit' ? withImage(c).length : 0,
    async start(c) {
      const preset = presetOf(c)
      if (!preset) throw new Error(`No prompt preset "${c.params.preset}"`)
      const wait: string[] = []
      for (const s of withImage(c).filter((s) => !s.busy)) wait.push((await runEdit(c.p, { stack: s.id, kind: 'edit', text: `{{preset:${preset.id}}}` })).wait)
      say(c.run, `${preset.name}: ${wait.length} card${wait.length === 1 ? '' : 's'}`)
      return wait.length ? { wait: { stacks: wait } } : {}
    },
  },
  remove_bg: {
    estimate: (c) => withImage(c).length,
    async start(c) {
      const ids = withImage(c).filter((s) => !s.busy).map((s) => s.id)
      for (const id of ids) await runEdit(c.p, { stack: id, kind: 'remove_bg' })
      return { wait: { stacks: ids } }
    },
  },
  score: {
    async start(c) {
      const cards = withImage(c)
      const criteria = String(c.params.criteria ?? c.run.input ?? '')
      const scores: Record<string, number> = { ...(c.run.memo.scores ?? {}) }
      for (let i = 0; i < cards.length; i += 8) {
        const chunk = cards.slice(i, i + 8)
        const { data } = await askJson<{ scores?: { index: number; score: number; why?: string }[] }>(
          prompts.scorePrompt(criteria, chunk.length), chunk.map((s) => c.p.imagePath(s.active_image)),
        )
        for (const s of data.scores ?? []) {
          const card = chunk[Number(s.index) - 1]
          if (card) {
            scores[card.id] = Number(s.score) || 0
            c.p.updateStack(card.id, { data: { tags: [...new Set([...(card.data.tags ?? []).filter((t) => !t.startsWith('score ')), `score ${Number(s.score).toFixed(1)}`])] } })
          }
        }
      }
      c.run.memo.scores = scores
      c.p.touch()
      say(c.run, 'Scores: ' + cards.map((s) => `${s.label || s.id} ${scores[s.id]?.toFixed(1) ?? '?'}`).join(', '))
      return {}
    },
  },
  // Check every card, redo the misses, check those again, until all pass or are out of retries (each round waits).
  check_redo: {
    start(c) {
      if (!String(c.params.goal ?? '').trim() && c.params.against === 'none') throw new Error('Say what the check looks for')
      return checkRound(c, withImage(c).map((s) => s.id))
    },
    finish: (c) => checkRound(c, c.run.sub.pending ?? []),
  },
  pick_top: {
    start(c) {
      const scores: Record<string, number> = c.run.memo.scores ?? {}
      const k = num(c.params.k, 3)
      const top = [...c.run.set].sort((a, b) => (scores[b] ?? 0) - (scores[a] ?? 0)).slice(0, k)
      say(c.run, `Kept the best ${top.length}`)
      return { set: top }
    },
  },
  mark_final: {
    start(c) {
      let n = 0
      for (const s of c.stacks()) {
        if (!s.active_image) continue
        c.p.updateStack(s.id, { data: { final: true } })
        n++
      }
      c.p.touch()
      say(c.run, `Marked ${n} final`)
      return {}
    },
  },
  make_views: {
    estimate: (c) => withImage(c).length * 4,
    start(c) {
      const ids = withImage(c).filter((s) => !s.busy).map((s) => s.id)
      if (!ids.length) return {}
      makeViews(c.p, ids, undefined, { quality: c.params.quality })
      return { wait: { batches: [lastBatch()] } }
    },
  },
  ask_me: {
    start(c) {
      return { question: { text: String(c.params.question ?? 'Pick the ones to keep'), pick: num(c.params.pick, 3), choices: c.run.set } }
    },
  },
  // The slide card made of the set; the set goes on as that card.
  make_slides: {
    start(c) {
      const id = runMakeSlides(c.p, {
        stacks: withImage(c).map((s) => s.id), text: String(c.params.brief ?? ''), variations: c.params.variations !== false,
        versions: c.params.versions === true, prompts: c.params.prompts === true,
      })
      return { wait: { batches: [lastBatch()], stacks: [id] } }
    },
    finish: (c) => ({ set: (c.run.wait.stacks ?? []).filter((id) => !c.p.stack(id)?.error) }),
  },
  collect: {
    start(c) {
      const cards = c.stacks().filter((s) => !s.hidden)
      if (!cards.length) return {}
      const name = String(c.params.name ?? 'Results').slice(0, 60)
      const cols = Math.min(6, Math.ceil(Math.sqrt(cards.length * 1.5)))
      const f = newFrame(c.p, name, cols)
      addToFrame(c.p, f.id, cards.map((s) => ({ id: s.id, ...stackCardSize(c.p, s) })), cols)
      c.p.touch()
      return {}
    },
  },
  plan_assets: {
    async start(c) {
      const refs = withImage(c)
      const { data } = await askJson<{ assets?: prompts.PlannedItem[]; reasoning?: string }>(
        contextBlock(c.p) + prompts.planPrompt(String(c.params.brief ?? c.run.input), '', refs.length > 0),
        refs.slice(0, 1).map((r) => c.p.imagePath(r.active_image)),
      )
      const items = (data.assets ?? []).filter((a) => a.label)
      if (!items.length) throw new Error('The model planned nothing')
      const ids = items.map((d) =>
        c.p.insertStack(d.id || d.label, {
          kind: 'image', label: d.label, description: d.description ?? '',
          data: { props: d.category ? { category: String(d.category).slice(0, 40) } : {} },
        }).id,
      )
      // How much detail each one needs groups them on the sheets (kept for this run only).
      c.run.memo.detail = Object.fromEntries(ids.map((id, i) => [id, items[i].detail ?? 'medium']))
      const f = newFrame(c.p, 'Planned', Math.min(6, Math.ceil(Math.sqrt(ids.length * 1.5))))
      addToFrame(c.p, f.id, ids.map((id) => ({ id, ...cardSize(1, 1) })))
      c.run.memo.concept = refs[0]?.active_image ?? ''
      c.p.touch()
      say(c.run, `Planned ${ids.length} piece${ids.length === 1 ? '' : 's'}${data.reasoning ? `: ${data.reasoning}` : ''}`)
      return { set: ids }
    },
  },
  sheets: {
    estimate: (c) => prompts.planPages(toExtract(c).map((s) => ({ detail: detailOf(c, s.id) }))).length,
    start(c) {
      const items = toExtract(c)
      const pages = prompts.planPages(items.map((s) => ({ id: s.id, label: s.label, description: s.description, detail: detailOf(c, s.id) })))
      const concept = c.run.memo.concept as string
      const f = newFrame(c.p, 'Sheets', Math.min(4, pages.length), cardSize(1, 1))
      const jobs: { type: string; payload: GenPayload }[] = []
      const sheetIds: string[] = []
      pages.forEach((pg, i) => {
        const id = c.p.insertStack('sheet', { kind: 'image', label: `Sheet ${i + 1} (${pg.detail})`, busy: true, status: 'Queued' }).id
        sheetIds.push(id)
        jobs.push({
          type: 'generate',
          payload: {
            stack: id, text: prompts.sheetPrompt(pg.items, c.run.input, '', !!concept, pg.detail), styles: [], refs: concept ? [concept] : [], kinds: ['sheet'],
            aspect: '1:1', quality: String(c.params.quality ?? 'high'), transparent: false, op: 'generate',
          },
        })
      })
      addToFrame(c.p, f.id, sheetIds.map((id) => ({ id, ...cardSize(1, 1) })))
      c.p.touch()
      queue.enqueue(c.p, 'Sheets', '{ok}/{total} sheets drawn', jobs)
      c.run.sub = { pages: pages.map((pg, i) => ({ sheet: sheetIds[i], items: pg.items.map((x) => x.id) })) }
      return { wait: { batches: [lastBatch()], stacks: sheetIds } }
    },
    async finish(c) {
      // Box every item on its sheet, so Extract can crop it.
      for (const pg of c.run.sub.pages as { sheet: string; items: string[] }[]) {
        const sheet = c.p.stack(pg.sheet)
        if (!sheet?.active_image) continue
        const items = pg.items.map((id) => c.p.stack(id)).filter((s): s is StackRow => !!s)
        const { data } = await askJson<{ boxes?: Record<string, number[] | null> }>(prompts.locatePrompt(items), [c.p.imagePath(sheet.active_image)])
        for (const s of items) {
          const b = data.boxes?.[s.id]
          // Not found on the sheet: the whole sheet is its box, so Extract still has it to work from.
          const rect = Array.isArray(b) && b.length === 4 ? boxStr(b.map(Number) as Box) : boxStr([0, 0, 1, 1])
          c.p.updateStack(s.id, { data: { box: { image: sheet.active_image, rect } } })
        }
      }
      c.p.touch()
      return {}
    },
  },
}

/** Card id → its current picture (cards without one are left out). */
function pictureMap(p: Project, ids: string[]): Record<string, string> {
  return Object.fromEntries(ids.map((id) => [id, p.stack(id)?.active_image ?? '']).filter(([, img]) => img))
}

/** A card's original: the crop of its source box (saved as a loose picture, like a pasted box), else its first version. */
async function originalOf(c: Ctx, s: StackRow): Promise<string | null> {
  const memo: Record<string, string> = (c.run.memo.originals ??= {})
  if (memo[s.id] && c.p.image(memo[s.id])) return memo[s.id]
  const crop = await cropOf(c.p, s)
  const id = crop ? (await c.p.addImage({ data: crop, op: 'crop', parents: [s.data.box!.image] })).id : c.p.stackImages(s.id)[0]?.id
  if (id) memo[s.id] = id
  return id ?? null
}

/** A card's picture at the run's start; a card made during the run: its first version. */
const startOf = (c: Ctx, s: StackRow): string | null => (c.run.memo.start ?? {})[s.id] || c.p.stackImages(s.id)[0]?.id || null

/** The reference a check compares a card with (null: the goal alone). */
async function referenceOf(c: Ctx, s: StackRow, against: string): Promise<string | null> {
  if (against === 'start') return startOf(c, s)
  if (against === 'original') return originalOf(c, s)
  if (against === 'previous') return (c.run.memo.prev ?? {})[s.id] ?? null
  return null
}

/** Generate "into: new version": each card of the set drawn again as a new version of itself, from its own pictures. */
async function generateVersions(c: Ctx) {
  const settings = getSettings()
  const explicitAspect = optAspect(c.run.steps[c.run.step]?.params?.aspect)
  const ids: string[] = []
  const jobs: { type: string; payload: GenPayload }[] = []
  for (const s of withImage(c).filter((s) => !s.busy)) {
    const own = c.params.refs === 'start' ? startOf(c, s) : c.params.refs === 'none' ? null : s.active_image
    const original = c.params.original ? await originalOf(c, s) : null
    const refs = [...new Set([own, original].filter((x): x is string => !!x))]
    const img = c.p.image(s.active_image)!
    const template = refs.length > 1
      ? "Attached images: image 1 is the card's picture (the design to keep); image 2 is its original version (the reference for detail and rendering quality)."
      : refs.length ? "Attached image: the card's picture (the design to keep)." : undefined
    c.p.updateStack(s.id, { busy: true, error: '', status: 'Queued' })
    jobs.push({
      type: 'generate',
      payload: {
        stack: s.id, text: String(c.params.prompt ?? ''), template, styles: c.params.styles ?? [], refs, aspect: explicitAspect ?? closestAspect(img.w / img.h),
        quality: c.params.quality || settings.quality, transparent: !!c.params.transparent || (await isTransparent(c.p.imagePath(img))), op: 'rerender',
      },
    })
    ids.push(s.id)
  }
  if (!jobs.length) return {}
  c.p.touch()
  queue.enqueue(c.p, 'New versions', '{ok}/{total} new versions ready', jobs)
  c.run.sub.result = ids
  return { wait: { batches: [lastBatch()], stacks: ids } }
}

/** One try of a check: how well the card's picture meets the goal (against its reference). */
interface Try {
  image: string
  ok: boolean
  score: number
  issue: string
  fix: string
}

async function judge(c: Ctx, goal: string, reference: string | null, image: string, earlier: Try[]): Promise<Try> {
  const ask =
    (reference
      ? 'Image 1 is the reference: what the result must stay true to. Image 2 is the result to check.\n'
      : 'The attached image is the result to check.\n') +
    `What it should be: ${goal}\n` +
    'Look closely and judge it against that literally. Fail it only for a real miss: something visibly missing, added, ' +
    'moved or changed that should have stayed, or the goal not met. Small imperfections are fine.' +
    (earlier.length
      ? '\nEarlier tries missed too; do not write the same fix again, be more explicit:\n' + earlier.map((t, i) => `${i + 1}. ${t.issue} (fix asked: "${t.fix}")`).join('\n')
      : '') +
    '\nReturn ONLY JSON: {"ok": true|false, "score": 0-10 (how well it meets the goal), "issue": "what is wrong, ' +
    'specific and short (empty when ok)", "fix": "when not ok: one or two sentences added to the drawing instruction ' +
    'for the next try, naming exactly what to correct and how it should look"}'
  const images = [reference, image].filter((x): x is string => !!x).map((id) => c.p.imagePath(id))
  const { data } = await askJson<{ ok?: boolean; score?: number; issue?: string; fix?: string }>(ask, images)
  const ok = data.ok !== false
  return { image, ok, score: Number(data.score) || (ok ? 10 : 0), issue: String(data.issue ?? '').trim(), fix: String(data.fix ?? data.issue ?? '').trim() }
}

/** Check every card in `ids` (their current pictures); the ones that miss, while they have retries and the budget
 *  allows, are made again with the fix. Returns the outcome: wait for the redone ones, or the set when all are settled. */
async function checkRound(c: Ctx, ids: string[]): Promise<Outcome> {
  const tries: Record<string, Try[]> = (c.run.sub.tries ??= {})
  const refs: Record<string, string | null> = (c.run.sub.refs ??= {})
  const goal = String(c.params.goal ?? '').trim() || 'The same as the reference, cleanly drawn, with no artefacts.'
  const retries = Math.min(5, Math.max(0, Math.round(Number(c.params.retries ?? 2))))
  const redo: string[] = []
  await Promise.all(ids.map(async (id) => {
    const s = c.p.stack(id)
    if (!s?.active_image) return
    const list = (tries[id] ??= [])
    // A redo that failed leaves the picture as it was: nothing new to check.
    if (s.error) {
      say(c.run, `${s.label || id}: the try failed (${s.error.slice(0, 80)})`)
      return
    }
    if (!(id in refs)) refs[id] = await referenceOf(c, s, String(c.params.against ?? 'previous'))
    const t = await judge(c, goal, refs[id], s.active_image, list)
    list.push(t)
    say(c.run, `${s.label || id}: ${t.ok ? `passed (${t.score})` : `missed (${t.score}): ${t.issue}`}`)
    if (!t.ok && list.length <= retries) redo.push(id)
  }))
  const allowed = redo.slice(0, Math.max(0, c.run.maxImages - c.run.images))
  if (allowed.length < redo.length) say(c.run, `Image budget: ${redo.length - allowed.length} card(s) not redone`)
  const waiting: string[] = []
  for (const id of allowed) {
    const s = c.p.stack(id)!
    const last = tries[id].at(-1)!
    try {
      rerun(c.p, id, s.active_image, last.fix)
      c.run.images++
      waiting.push(id)
    } catch (e) {
      say(c.run, `${s.label || id}: can't be redone here (${(e as Error).message})`)
    }
  }
  if (waiting.length) {
    c.run.sub.pending = waiting
    return { wait: { stacks: waiting } }
  }
  // Settled: a card that never passed shows its best try (a failed last try leaves no error on it: it has a picture).
  for (const [id, list] of Object.entries(tries)) {
    const s = c.p.stack(id)
    if (!s || !list.length) continue
    if (s.error) c.p.updateStack(id, { error: '' })
    if (list.some((t) => t.ok)) continue
    const best = list.reduce((a, b) => (b.score > a.score ? b : a))
    const img = c.p.image(best.image)
    if (!img) continue
    c.p.updateStack(id, { active_image: img.id, ...versionCardSize(img) })
    say(c.run, `${s.label || id}: kept its best try (${best.score}); still off: ${list.at(-1)!.issue}`)
  }
  c.p.touch()
  return { set: c.run.set.filter((id) => c.p.stack(id)?.active_image) }
}

/** A planned card's detail ('low' | 'medium' | 'high'), from the plan step of this run. */
const detailOf = (c: Ctx, id: string) => ((c.run.memo.detail ?? {})[id] ?? 'medium') as prompts.PlannedItem['detail']

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

const inputText = (v: unknown, input: string): any =>
  typeof v === 'string' ? v.replace(/\{\{input\}\}/g, input) : Array.isArray(v) ? v.map((x) => inputText(x, input)) : v

function paramsOf(step: Step, input: string) {
  const lists = new Set(STEPS[step.type].params.filter((p) => p.type === 'styles').map((p) => p.key))
  return Object.fromEntries(Object.entries({ ...defaults(step.type), ...step.params }).map(([k, v]) => [k, lists.has(k) ? styleIds(v) : inputText(v, input)]))
}

/** Style ids as a list, however a plan wrote them ("" or "a, b" from the model as well as a list). */
const styleIds = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).map((x) => String(x).trim()).filter(Boolean)

function ctx(p: Project, run: Run): Ctx {
  return { p, run, params: paramsOf(run.steps[run.step], run.input), stacks: () => run.set.map((id) => p.stack(id)).filter((s): s is StackRow => !!s && !s.hidden) }
}

function defaults(type: StepType) {
  return Object.fromEntries(STEPS[type].params.map((p) => [p.key, p.default]))
}

const busy = new Set<number>()

function fail(run: Run, e: unknown) {
  run.status = 'failed'
  run.wait = {}
  say(run, `Failed at "${STEPS[run.steps[run.step]?.type]?.label ?? '?'}": ${(e as Error).message ?? e}`)
  save(run)
  if (run.status === 'failed') notifyRun(run, `Run “${run.name}” failed`, String((e as Error).message ?? e).slice(0, 160))
}

/** Start steps until one has to wait (jobs or you) or the recipe is done. */
async function advance(run: Run) {
  if (busy.has(run.id)) return
  busy.add(run.id)
  try {
    const p = Project.get(run.project)
    while (run.status === 'running') {
      if (run.step >= run.steps.length) {
        run.status = 'done'
        say(run, `Done: ${run.set.length} card(s) in the result`)
        if (run.memo.chat) linkRunResult(p, run.memo.chat, run.name, run.set)
        notifyRun(run, `Run “${run.name}” finished`)
        break
      }
      const c = ctx(p, run)
      const impl = IMPL[run.steps[run.step].type]
      const est = impl.estimate?.(c) ?? 0
      if (est && run.images + est > run.maxImages) throw new Error(`Image budget: this step would make about ${est} images (${run.images} of ${run.maxImages} used)`)
      run.images += est
      say(run, `${STEPS[run.steps[run.step].type].label}${est ? ` (~${est} images)` : ''}`)
      // The pictures before this step, for a check after it (against "previous").
      if (run.steps[run.step].type !== 'check_redo') run.memo.prev = pictureMap(p, run.set)
      const out = await queue.forRun(run.id, () => impl.start(c))
      if (applyOutcome(run, out)) continue
      break
    }
    save(run)
  } catch (e) {
    if (e instanceof NotFound) run.status = 'cancelled'
    fail(run, e)
  } finally {
    busy.delete(run.id)
  }
}

/** True when the step is complete (move on); false when it waits. */
function applyOutcome(run: Run, out: Outcome) {
  if (out.question) {
    run.question = out.question
    run.status = 'waiting'
    run.wait = {}
    say(run, `Waiting for you: ${out.question.text}`)
    notifyRun(run, `Run “${run.name}” needs you`, out.question.text)
    return false
  }
  if (out.wait && ((out.wait.batches?.length ?? 0) || (out.wait.stacks?.length ?? 0))) {
    run.wait = out.wait
    queue.attach(out.wait.batches ?? [], run.id)
    return false
  }
  if (out.set) run.set = out.set
  run.wait = {}
  run.step++
  run.sub = {}
  return true
}

async function tick() {
  const ids = lib.prepare("SELECT id FROM runs WHERE status = 'running'").all() as { id: number }[]
  for (const { id } of ids) {
    if (busy.has(id)) continue
    const run = load(id)
    if (!run || (!run.wait.batches?.length && !run.wait.stacks?.length)) {
      if (run && run.status === 'running') await advance(run)
      continue
    }
    let p: Project
    try {
      p = Project.get(run.project)
    } catch (e) {
      fail(run, e)
      continue
    }
    const jobsDone = queue.batchesDone(run.wait.batches ?? [])
    const cardsDone = (run.wait.stacks ?? []).every((sid) => !p.stack(sid)?.busy)
    if (!jobsDone || !cardsDone) continue
    busy.add(id)
    try {
      const failed = (run.wait.stacks ?? []).map((sid) => p.stack(sid)).filter((s) => s?.error)
      if (failed.length) say(run, `${failed.length} card(s) failed: ${failed[0]!.error.slice(0, 120)}`)
      const impl = IMPL[run.steps[run.step].type]
      const out = impl.finish ? await queue.forRun(run.id, () => impl.finish!(ctx(p, run))) : {}
      // Cards that failed drop out of the set.
      if (!out.set && !out.wait) out.set = run.set.filter((sid) => !p.stack(sid)?.error)
      const moveOn = applyOutcome(run, out)
      save(run)
      busy.delete(id)
      if (moveOn) await advance(run)
    } catch (e) {
      fail(run, e)
    } finally {
      busy.delete(id)
    }
  }
}

export function startRunner() {
  setInterval(() => void tick().catch((e) => console.error('[recipes]', e)), 2500).unref()
}

// ---------------------------------------------------------------------------
// Agent mode: a goal becomes a plan (a list of steps) for you to approve
// ---------------------------------------------------------------------------

/** The steps a plan can use, as the agent is told them (planFromGoal, chat replies). */
export function planCatalog() {
  const catalog = (Object.keys(STEPS) as StepType[]).map((t) => ({
    type: t, what: STEPS[t].help, works_on: STEPS[t].needs, params: Object.fromEntries(STEPS[t].params.map((x) => [x.key, x.options ? `${x.type} (${x.options.join('|')})` : x.type])),
  }))
  const styles = listPresets().filter((x) => x.kind === 'style').map((x) => ({ id: x.id, name: x.name }))
  const presets = listPresets().filter((x) => x.kind === 'snippet').map((x) => ({ id: x.id, name: x.name, mode: x.mode ?? 'edit' }))
  return `${JSON.stringify(catalog)}\nStyle presets (use their ids in "styles"): ${JSON.stringify(styles)}\n` +
    `Prompt presets (the "preset" param of run_preset takes an id): ${JSON.stringify(presets)}\n` +
    'When the goal asks for slides, a deck, a presentation or a page or sheet to show someone (a reviewer, the client, a ' +
    'review) of pictures, end with a make_slides step on them; put a variations step before it only when the goal asks ' +
    'for new variations. Its brief repeats what the goal says about the page (one slide, show the prompts…).\n' +
    'When vectors are asked for (an SVG, vector icons or logos, vector art, editable shapes), make vector cards: a generate ' +
    'step with "vector" set ("icon" for icons, logos, symbols and simple drawings; "illustration" for fuller art), or a ' +
    'vectorize step to turn existing pictures into vectors as they are. Never fake it with a "flat vector style" picture.\n' +
    'Every card of a generate step gets the same prompt (count makes takes of it): different subjects (a set of icons, ' +
    'several items) get one generate step each, its prompt about that subject alone; give a set a shared look in each prompt.\n' +
    'Give every generate step a "name": 2-4 words naming its subject (Iron Sword, Health Potion), which the cards are called.\n' +
    'Extract and isolate mean different things. When the artist asks to EXTRACT something from a picture (pull an object, ' +
    'character or element out of it), that makes a NEW image and leaves the picture as it is: use a generate step (count 1, ' +
    '"transparent" true, the picture is its reference) whose prompt describes only that element as it looks there. When ' +
    'they ask to ISOLATE something, they want the picture itself changed: use an edit step on that card (or remove_bg when ' +
    'it is only the background that goes), never a new card.\n' +
    'When they ask for a seamless or tileable texture from a picture or surface, use a generate step with "seamless" true ' +
    '(count 1, "aspect": "1:1", "transparent": false) whose prompt describes only that flat surface seen straight on.\n' +
    `Aspect ratio: generate, edit and explore steps can set "aspect" (${ASPECTS.join('|')}). Choose the aspect ratio freely ` +
    'to match the request or fit the subject best (e.g. "2:3" or "3:4" portrait for a dress or full-body character, "16:9" ' +
    'or "3:2" for a wide scene or prop, or a new aspect when the artist asks for a different aspect ratio).\n'
}

/** A plan as the model wrote it, checked: known steps only, real style ids, a sane image budget. Null when no step is left. */
export function cleanPlan(data: unknown): { name: string; steps: Step[]; maxImages: number; explanation: string } | null {
  const d = (data && typeof data === 'object' ? data : {}) as { name?: unknown; steps?: unknown; max_images?: unknown; maxImages?: unknown; explanation?: unknown }
  const steps = validSteps(d.steps)
  if (!steps.length) return null
  const known = new Set(getPresets(listPresets().filter((x) => x.kind === 'style').map((s) => s.id)).map((s) => s.id))
  for (const s of steps) if (s.params && 'styles' in s.params) s.params.styles = styleIds(s.params.styles).filter((id) => known.has(id))
  return {
    name: String(d.name ?? 'Agent run').slice(0, 60), steps,
    maxImages: Math.max(1, Math.min(500, Math.round(Number(d.max_images ?? d.maxImages) || 40))), explanation: String(d.explanation ?? ''),
  }
}

/** Chat mode: the briefing chat for the goal, beside the selection (its right-most card), else where the artist is looking. */
function chatAnswer(p: Project, goal: string, sel: StackRow[], at?: { x: number; y: number }) {
  const placed = sel.filter((s) => s.x != null)
  const anchor = placed.sort((a, b) => b.x! + (b.w ?? 0) - (a.x! + (a.w ?? 0)) || a.y! - b.y!)[0]
  const images = sel.map((s) => s.active_image).filter(Boolean)
  return startAnswer(p, { question: goal, images, stacks: sel.map((s) => s.id), anchor: anchor?.id, at, brief: true })
}

/** A plan for the goal; or, when the goal asks for words (a review, ideas, a question), `answer`: the chat card the
 *  agent is writing it in (chat.ts: about one card, that card's chat), beside the selection or centred on `at`. */
export async function planFromGoal(p: Project, goal: string, selection: string[], at?: { x: number; y: number }, chat = false) {
  if (!goal.trim()) throw new Error('Describe the goal')
  const sel = selection.map((id) => p.stack(id)).filter((s): s is StackRow => !!s)
  // Chat mode: always a briefing chat, never a plan.
  if (chat) return { answer: chatAnswer(p, goal, sel, at) }
  // Cards pasted into the goal ({{ref:id}} chips): references for the prompts, not cards of the set.
  const pasted = refIds(goal).map((id) => p.stack(id)).filter((s): s is StackRow => !!s && !selection.includes(s.id))
  const card = (s: StackRow) => {
    const img = s.active_image ? p.image(s.active_image) : null
    const asp = img ? `, aspect ${closestAspect(img.w / img.h)}` : ''
    return `${s.label || img?.prompt?.slice(0, 40) || 'unnamed'} [id ${s.id}${asp}]`
  }
  const { data } = await askJson<{ answer?: boolean; name?: string; steps?: Step[]; max_images?: number; explanation?: string }>(
    'You plan automated runs for a game-art studio tool. A run is a list of steps executed in order; each step works on the ' +
      'current set of cards and replaces it with its result. Steps that "works_on" images/assets need a set (from the user\'s ' +
      'selection or an earlier step). Text params may use {{input}} for the user\'s goal text.\n' +
      `Steps: ${planCatalog()}` +
      `The user selected ${sel.length} card(s)${sel.length ? `: ${sel.map((s) => `${card(s)} (${s.kind}${s.active_image ? ', has image' : ''})`).join('; ')}` : ''}.\n` +
      (pasted.length
        ? `The goal pastes reference pictures as {{ref:<id>}}: ${pasted.map(card).join('; ')}. They are not in the set and ` +
          'cannot be edited by the run; they show what to use or match. Keep their {{ref:<id>}} tokens in any prompt that ' +
          'needs them ({{input}} keeps them). An edit step\'s "cards" names only selected cards, by their ids.\n'
        : '') +
      `Goal: ${goal}\n` +
      'Make the shortest plan that fully reaches the goal without needing the user, except an ask_me step where a human ' +
      'choice really matters. Prefer low quality for broad exploration and high for final pieces. Estimate a sensible image ' +
      'budget.\n' +
      'If the user wants words rather than work on cards (a question, a review, critique or feedback on the selected ' +
      'cards, ideas or suggestions, advice, names, a description, prompt text, a project context module or guide to write or ' +
      'change; any question such as "how can we improve this?" counts, even when it is about improving cards), make no plan: return ONLY {"answer": true}. When unsure ' +
      'whether they want words or work, answer.\n' +
      'Otherwise return ONLY JSON: ' +
      '{"name": "short run name", "steps": [{"type": "...", "params": {...}, "note": "why"}], "max_images": number, "explanation": "one or two sentences"}',
    [],
  )
  if (data.answer === true) {
    // Beside the selection (its right-most card), else where the artist is looking.
    const placed = sel.filter((s) => s.x != null)
    const anchor = placed.sort((a, b) => b.x! + (b.w ?? 0) - (a.x! + (a.w ?? 0)) || a.y! - b.y!)[0]
    const images = sel.map((s) => s.active_image).filter(Boolean)
    return { answer: startAnswer(p, { question: goal, images, stacks: sel.map((s) => s.id), anchor: anchor?.id, at }) }
  }
  const plan = cleanPlan(data)
  if (!plan) throw new Error('The model could not make a plan for that goal')
  return plan
}
