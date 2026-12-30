/** Persistent job queue with an adaptive concurrency limit.
 *
 * Each button press is a batch of jobs. Jobs live in library.db, so a restart picks up where it left off.
 * The limit starts at settings.parallel, rises by one after a few successes while jobs are waiting, and drops on 429s.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Jobs } from '@studio/core'
import { json } from './db.ts'
import { events } from './events.ts'
import { getSettings, lib } from './library.ts'
import { Project } from './project.ts'
import { refreshContext } from './context.ts'
import { ProviderError, StoppedError, withLedger, withSignal, type Ledger } from './ai/run.ts'

export interface Handler<P = any> {
  /** May return the cards it made that its payload does not name (Detect's box cards): the Runs list and the
   *  notification point at them. */
  run(p: Project, payload: P): Promise<void | string[]>
  /** Called once when the job ends without success (failed or cancelled). */
  fail?(p: Project, payload: P, error: string): void
}

interface JobRow {
  id: number
  project: string
  batch: number
  type: string
  payload: string
  attempts: number
}

/** One row of the Runs list for work that was queued on its own (not by a recipe run). */
export interface BatchView {
  id: number
  title: string
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled'
  total: number
  done: number
  failed: number
  cancelled: number
  running: number
  created: number
  error: string
  stacks: string[]
}

const TERMINAL ="('done','failed','cancelled')"

/** The cards a job works on or made: its payload's stack and stacks, and what its handler returned (made). */
const cardsOf = (p: Record<string, unknown>) =>
  [p.stack, ...[p.stacks, p.made].flatMap((l) => (Array.isArray(l) ? l : []))].filter((x): x is string => typeof x === 'string')
const MAX_ATTEMPTS = 4
const RATE_LIMIT_COOLDOWN = 60_000

/** The remote jobs of one queued job (library.db), kept until it succeeds. */
const ledgerOf = (job: number): Ledger => ({
  get: (slot) => (lib.prepare('SELECT remote FROM ai_remote_jobs WHERE job = ? AND slot = ?').get(job, slot) as { remote: string } | undefined)?.remote,
  set: (slot, remote) => lib.prepare('INSERT OR REPLACE INTO ai_remote_jobs (job, slot, remote) VALUES (?,?,?)').run(job, slot, remote),
  delete: (slot) => lib.prepare('DELETE FROM ai_remote_jobs WHERE job = ? AND slot = ?').run(job, slot),
})

class Queue {
  private handlers = new Map<string, Handler>()
  private running = new Set<number>()
  /** Stop switch of each running job, with the card it works on. */
  private stops = new Map<number, { project: string; batch: number; stack?: string; ctl: AbortController }>()
  private limit = 1
  private streak = 0
  private cooldownUntil = 0
  private timer: NodeJS.Timeout | null = null
  /** Id of the batch the last enqueue() created (read right after the call; used by recipe runs). */
  lastBatch = 0
  /** Where an enqueue comes from: a recipe run (forRun), or a running job of a batch that hands its work on. */
  private scope = new AsyncLocalStorage<{ run: number; batch?: number }>()

  register<P>(type: string, h: Handler<P>) {
    this.handlers.set(type, h)
  }

  /** Requeue jobs interrupted by a shutdown, then start working. */
  start() {
    lib.prepare("UPDATE jobs SET status = 'queued', not_before = 0 WHERE status = 'running'").run()
    this.resetLimit()
  }

  resetLimit() {
    const s = getSettings()
    this.limit = Math.max(1, Math.min(s.max_parallel, s.parallel))
    this.streak = 0
    this.changed()
    this.pump()
  }

  /** Work queued inside `fn` belongs to recipe run `run`: it shows under the run, and the run notifies, not its batches. */
  forRun<T>(run: number, fn: () => T) {
    return this.scope.run({ run }, fn)
  }

  /** `message` is the notification's headline when the batch ends ({ok} and {total} filled in); the cards' names follow. */
  enqueue(project: Project, title: string, message: string, jobs: { type: string; payload: unknown }[], needsYou = true) {
    if (!jobs.length) return 0
    const now = Date.now()
    const from = this.scope.getStore()
    const batch = Number(
      lib.prepare('INSERT INTO batches (project, title, message, needs_you, run, created) VALUES (?,?,?,?,?,?)').run(project.id, title, message, needsYou ? 1 : 0, from?.run ?? 0, now).lastInsertRowid,
    )
    // A job that hands its work on (an Agent edit that answers in a chat, draws a vector…): the new batch says when the
    // result is there, not the one-job batch that only started it.
    if (from?.batch) lib.prepare('UPDATE batches SET needs_you = 0 WHERE id = ? AND (SELECT COUNT(*) FROM jobs WHERE batch = ?) = 1').run(from.batch, from.batch)
    this.lastBatch = batch
    const ins = lib.prepare('INSERT INTO jobs (project, batch, type, payload, created) VALUES (?,?,?,?,?)')
    for (const j of jobs) ins.run(project.id, batch, j.type, JSON.stringify(j.payload ?? {}), now)
    this.changed()
    this.pump()
    return jobs.length
  }

  /** Cancel the jobs of one batch, or of all of a project: queued ones are cancelled, running ones aborted. */
  cancel(projectId: string, batch?: number) {
    const rows = lib
      .prepare(`SELECT * FROM jobs WHERE status = 'queued' AND project = ? ${batch ? 'AND batch = ?' : ''}`)
      .all(...(batch ? [projectId, batch] : [projectId])) as unknown as JobRow[]
    for (const r of rows) this.end(r, 'cancelled', 'Cancelled')
    let n = rows.length
    for (const s of this.stops.values())
      if (s.project === projectId && (!batch || s.batch === batch) && !s.ctl.signal.aborted) {
        s.ctl.abort()
        n++
      }
    this.changed()
    return n
  }

  /** Cancel every batch that belongs to a recipe run. */
  cancelRun(projectId: string, run: number) {
    const ids = lib.prepare('SELECT id FROM batches WHERE project = ? AND run = ?').all(projectId, run) as { id: number }[]
    return ids.reduce((n, b) => n + this.cancel(projectId, b.id), 0)
  }

  /** Tie batches to the recipe run that made them. */
  attach(batches: number[], run: number) {
    for (const b of batches) lib.prepare('UPDATE batches SET run = ? WHERE id = ?').run(run, b)
  }

  /** Stop the work on one card: its queued jobs are cancelled and its running ones aborted (a handler may keep what
   *  it already has; see edit.ts). */
  stopStack(projectId: string, stack: string) {
    const rows = lib
      .prepare("SELECT * FROM jobs WHERE status = 'queued' AND project = ? AND json_extract(payload, '$.stack') = ?")
      .all(projectId, stack) as unknown as JobRow[]
    for (const r of rows) this.end(r, 'cancelled', 'Stopped')
    let n = rows.length
    for (const s of this.stops.values())
      if (s.project === projectId && s.stack === stack && !s.ctl.signal.aborted) {
        s.ctl.abort()
        n++
      }
    this.changed()
    return n
  }

  /** Recent runs of a project that have no recipe run over them, newest first (for the Runs list): one row per batch,
   *  with its progress and the cards its jobs work on. */
  list(projectId: string, limit = 50): BatchView[] {
    const batches = lib
      .prepare('SELECT id, title, created FROM batches WHERE project = ? AND run = 0 ORDER BY id DESC LIMIT ?')
      .all(projectId, limit) as { id: number; title: string; created: number }[]
    return batches.map((b) => {
      const jobs = lib.prepare('SELECT status, error, payload, finished FROM jobs WHERE batch = ?').all(b.id) as { status: string; error: string; payload: string; finished: number | null }[]
      const count = (s: string) => jobs.filter((j) => j.status === s).length
      const stacks = new Set<string>()
      for (const j of jobs) for (const s of cardsOf(json<Record<string, unknown>>(j.payload, {}))) stacks.add(s)
      const running = count('running')
      const queued = count('queued')
      const failed = count('failed')
      const cancelled = count('cancelled')
      const done = count('done')
      const status: BatchView['status'] = running ? 'running' : queued ? 'queued' : failed ? 'failed' : cancelled === jobs.length ? 'cancelled' : 'done'
      return {
        id: b.id, title: b.title, status, total: jobs.length, done, failed, cancelled, running, created: b.created,
        error: jobs.find((j) => j.status === 'failed' && j.error)?.error ?? '', stacks: [...stacks],
      }
    })
  }

  /** Run the failed and cancelled jobs of a batch again; returns their payloads so the caller can mark their cards busy. */
  retryBatch(projectId: string, batch: number) {
    const rows = lib.prepare("SELECT * FROM jobs WHERE project = ? AND batch = ? AND status IN ('failed','cancelled')").all(projectId, batch) as unknown as JobRow[]
    if (!rows.length) throw new Error('Nothing to retry')
    lib.prepare("UPDATE jobs SET status = 'queued', attempts = 0, not_before = 0, error = '', finished = NULL WHERE batch = ? AND status IN ('failed','cancelled')").run(batch)
    this.pump()
    return rows.map((r) => json<Record<string, unknown>>(r.payload, {}))
  }

  /** True when every job of these batches has ended. */
  batchesDone(ids: number[]) {
    if (!ids.length) return true
    const { n } = lib.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE batch IN (${ids.map(() => '?').join(',')}) AND status NOT IN ${TERMINAL}`).get(...ids) as { n: number }
    return n === 0
  }

  idle() {
    const { n } = lib.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE status NOT IN ${TERMINAL}`).get() as { n: number }
    return n === 0
  }

  payload(): Jobs {
    const rows = lib
      .prepare(
        `SELECT b.title, COUNT(*) AS total, SUM(j.status IN ${TERMINAL}) AS done
         FROM batches b JOIN jobs j ON j.batch = b.id GROUP BY b.id HAVING done < total ORDER BY b.id`,
      )
      .all() as { title: string; total: number; done: number }[]
    return {
      done: rows.reduce((a, r) => a + r.done, 0),
      total: rows.reduce((a, r) => a + r.total, 0),
      titles: [...new Set(rows.map((r) => r.title))],
      running: this.running.size,
      limit: this.limit,
    }
  }

  private changed() {
    events.emit({ type: 'jobs', jobs: this.payload() })
  }

  private pump() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const now = Date.now()
    while (this.running.size < this.limit) {
      const row = lib
        .prepare("SELECT * FROM jobs WHERE status = 'queued' AND not_before <= ? ORDER BY id LIMIT 1")
        .get(now) as unknown as JobRow | undefined
      if (!row) break
      this.running.add(row.id)
      lib.prepare("UPDATE jobs SET status = 'running', started = ?, attempts = attempts + 1 WHERE id = ?").run(now, row.id)
      void this.run({ ...row, attempts: row.attempts + 1 })
    }
    // Wake up for the next job waiting out a backoff.
    const next = lib.prepare("SELECT MIN(not_before) AS t FROM jobs WHERE status = 'queued' AND not_before > ?").get(now) as { t: number | null }
    if (next.t) this.timer = setTimeout(() => this.pump(), Math.max(50, next.t - now))
    this.changed()
  }

  private async run(row: JobRow) {
    const payload = json<Record<string, unknown>>(row.payload, {})
    const ctl = new AbortController()
    this.stops.set(row.id, { project: row.project, batch: row.batch, stack: typeof payload.stack === 'string' ? payload.stack : undefined, ctl })
    try {
      const h = this.handlers.get(row.type)
      if (!h) throw new Error(`Unknown job type ${row.type}`)
      const { run = 0 } = (lib.prepare('SELECT run FROM batches WHERE id = ?').get(row.batch) as { run: number } | undefined) ?? {}
      const p = Project.get(row.project)
      // Linked pages of the project context that are 10 minutes old are fetched again first (a failed fetch keeps its copy).
      await refreshContext(p).catch(() => {})
      const made = await this.scope.run({ run, batch: row.batch }, () => withSignal(ctl.signal, () => withLedger(ledgerOf(row.id), () => h.run(p, payload))))
      if (Array.isArray(made) && made.length) lib.prepare('UPDATE jobs SET payload = ? WHERE id = ?').run(JSON.stringify({ ...payload, made }), row.id)
      lib.prepare("UPDATE jobs SET status = 'done', finished = ?, error = '' WHERE id = ?").run(Date.now(), row.id)
      lib.prepare('DELETE FROM ai_remote_jobs WHERE job = ?').run(row.id)
      this.running.delete(row.id)
      this.stops.delete(row.id)
      this.succeeded()
      this.batchCheck(row.batch)
    } catch (e) {
      this.running.delete(row.id)
      this.stops.delete(row.id)
      if (e instanceof StoppedError || ctl.signal.aborted) {
        this.end(row, 'cancelled', 'Stopped')
        this.pump()
        return
      }
      const err = e instanceof ProviderError ? e : null
      if (err?.rateLimited) this.rateLimited()
      if (err?.retryable && row.attempts < MAX_ATTEMPTS) {
        const wait = Math.min(120, Math.max(err.retryAfter, 5 * 2 ** (row.attempts - 1))) * 1000
        console.log(`[queue] ${row.type} #${row.id} retry ${row.attempts}/${MAX_ATTEMPTS - 1} in ${wait / 1000}s: ${err.message.slice(0, 120)}`)
        lib.prepare("UPDATE jobs SET status = 'queued', not_before = ?, error = ? WHERE id = ?").run(Date.now() + wait, err.message.slice(0, 500), row.id)
      } else {
        const msg = (e as Error).message || String(e)
        console.log(`[queue] ${row.type} #${row.id} failed: ${msg.slice(0, 300)}`)
        this.end(row, 'failed', msg)
      }
    }
    this.pump()
  }

  private end(row: JobRow, status: 'failed' | 'cancelled', error: string) {
    lib.prepare('UPDATE jobs SET status = ?, finished = ?, error = ? WHERE id = ?').run(status, Date.now(), error.slice(0, 500), row.id)
    try {
      this.handlers.get(row.type)?.fail?.(Project.get(row.project), json(row.payload, {}), error.slice(0, 300))
    } catch (e) {
      console.error('[queue] fail hook', e)
    }
    this.batchCheck(row.batch)
  }

  /** A success while jobs are waiting means the limit is what holds us back: raise it after a few. */
  private succeeded() {
    if (Date.now() < this.cooldownUntil) return
    const { n } = lib.prepare("SELECT COUNT(*) AS n FROM jobs WHERE status = 'queued' AND not_before <= ?").get(Date.now()) as { n: number }
    if (!n) return
    if (++this.streak >= Math.ceil(this.limit / 2) && this.limit < getSettings().max_parallel) {
      this.limit++
      this.streak = 0
      console.log(`[queue] limit raised to ${this.limit}`)
    }
  }

  private rateLimited() {
    const next = Math.max(1, Math.floor(this.limit * 0.7))
    if (next < this.limit) console.log(`[queue] rate limited: limit ${this.limit} → ${next}`)
    this.limit = next
    this.streak = 0
    this.cooldownUntil = Date.now() + RATE_LIMIT_COOLDOWN
  }

  private batchCheck(batch: number) {
    const r = lib
      .prepare(`SELECT b.project, b.title, b.message, b.needs_you, b.run, COUNT(*) AS total, SUM(j.status IN ${TERMINAL}) AS ended, SUM(j.status = 'failed') AS failed, SUM(j.status = 'cancelled') AS cancelled
                FROM batches b JOIN jobs j ON j.batch = b.id WHERE b.id = ? GROUP BY b.id`)
      .get(batch) as { project: string; title: string; message: string; needs_you: number; run: number; total: number; ended: number; failed: number; cancelled: number } | undefined
    // A recipe run's batches are steps of it: the run notifies when it is done (recipes.ts).
    if (!r || r.ended < r.total || r.cancelled === r.total || r.run || !r.needs_you) return
    const ok = r.total - r.failed - r.cancelled
    let title = r.message ? r.message.replace('{ok}', String(ok)).replace('{total}', String(r.total)) : `${r.title} done`
    if (r.failed) title += ` (${r.failed} failed)`
    const payloads = (lib.prepare('SELECT payload FROM jobs WHERE batch = ?').all(batch) as { payload: string }[]).map((j) => json<Record<string, unknown>>(j.payload, {}))
    const ids = [...new Set(payloads.flatMap(cardsOf))]
    let p: Project
    try {
      p = Project.get(r.project)
    } catch {
      return
    }
    const cards = ids.filter((id) => p.stack(id) && !p.stack(id)!.hidden)
    // What was asked, for one edit (a preset's {{…}} reads as nothing).
    const asked = payloads.length === 1 ? String(payloads[0].display ?? payloads[0].text ?? '') : ''
    events.emit({ type: 'notify', project: r.project, title, body: describeCards(p, cards, asked.includes('{{') ? '' : asked), cards })
  }
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)

/** A notification's body: the cards by name; one chat with the start of its latest answer, one card with what was asked. */
export function describeCards(p: Project, cards: string[], asked = '') {
  const shown = cards.map((id) => p.stack(id)).filter((s) => !!s)
  const name = (s: (typeof shown)[number]) => `“${s.label || (s.kind === 'chat' ? 'Agent' : 'Untitled')}”`
  if (shown.length === 1 && shown[0].kind === 'chat') return `${name(shown[0])}: ${clip(shown[0].description.replace(/\*\*/g, '').replace(/\s+/g, ' '), 140)}`
  if (shown.length === 1) return asked ? `${name(shown[0])}: ${clip(asked.replace(/\s+/g, ' '), 100)}` : name(shown[0])
  const names = [...new Set(shown.map(name))]
  return names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ')
}

export const queue = new Queue()
