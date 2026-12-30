/** What every AI call shares, whichever driver makes it: the running job's stop signal, provider errors and usage. */
import { AsyncLocalStorage } from 'node:async_hooks'
import { redact } from './secrets.ts'

/** The running job's stop signal: every call made inside withSignal() is aborted when it fires (Stop on a card). */
const jobSignal = new AsyncLocalStorage<AbortSignal>()
export const withSignal = <T>(signal: AbortSignal, fn: () => Promise<T>) => jobSignal.run(signal, fn)
export const stopSignal = () => jobSignal.getStore()
/** True once the running job was asked to stop. */
export const stopRequested = () => !!jobSignal.getStore()?.aborted

/** What a running job has sent to providers that answer later, so a restart or retry asks again instead of paying
 *  again. '' : being sent, the provider's id not yet known. */
export interface Ledger {
  get(slot: string): string | undefined
  set(slot: string, remote: string): void
  delete(slot: string): void
}

const jobLedger = new AsyncLocalStorage<{ ledger: Ledger; counts: Map<string, number> }>()
export const withLedger = <T>(ledger: Ledger, fn: () => Promise<T>) => jobLedger.run({ ledger, counts: new Map() }, fn)

/** The record of the job's next call of this name (null outside a job). */
export function remoteSlot(name: string) {
  const job = jobLedger.getStore()
  if (!job) return null
  const n = (job.counts.get(name) ?? 0) + 1
  job.counts.set(name, n)
  const slot = `${name}#${n}`
  return { get: () => job.ledger.get(slot), set: (remote: string) => job.ledger.set(slot, remote), clear: () => job.ledger.delete(slot) }
}

/** Thrown when the artist stopped the job. */
export class StoppedError extends Error {
  constructor() {
    super('Stopped')
  }
}

/** A plan or credit limit that is used up: waiting a few seconds will not help. */
const USED_UP = /insufficient_quota|exceeded your (current )?quota|usage[ _]limit|(plan|session|weekly|5-hour) limit|hit your limit|out of (ai )?credits|billing[ _]hard[ _]limit/i

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status = 0,
    /** Seconds the server asked us to wait (429 / 503), if any. */
    readonly retryAfter = 0,
  ) {
    super(redact(message))
  }
  /** Worth retrying: rate limits, server errors and network failures. */
  get retryable() {
    // Some routers report unsupported models as 503 auth_unavailable: a settings problem, not a busy server.
    if (/not supported|auth_unavailable/i.test(this.message) || USED_UP.test(this.message)) return false
    return this.status === 0 || this.status === 408 || this.status === 409 || this.status === 429 || this.status >= 500
  }
  get rateLimited() {
    return this.status === 429 && !USED_UP.test(this.message)
  }
}

/** A provider call that failed, kept so help can be asked about an error the artist is shown (ai/help.ts). Only what
 *  is kept here can be asked about: the browser sends nothing of its own to the model. */
export interface Failure {
  entry: string
  what: string
  message: string
}
const failures: Failure[] = []

export function noteFailure(f: Failure) {
  const i = failures.findIndex((x) => x.entry === f.entry && x.message === f.message)
  if (i >= 0) failures.splice(i, 1)
  failures.unshift(f)
  failures.length = Math.min(failures.length, 50)
}

/** The newest failure a shown error is about: a card or a run may cut the message short or add to it. */
export function failureFor(shown: string): Failure | null {
  const a = shown.trim().replace(/…$/, '')
  if (a.length < 10) return null
  return failures.find((f) => f.message.startsWith(a) || a.includes(f.message.slice(0, 200))) ?? null
}

export interface Usage {
  input_tokens?: number
  output_tokens?: number
  total_tokens?: number
}

let usageHook: (u: Usage & { images: number }) => void = () => {}
/** Called after every successful call (the library counts images and tokens per day). */
export function onUsage(fn: typeof usageHook) {
  usageHook = fn
}
export const countUsage = (u: Usage | undefined, images: number) => usageHook({ ...u, images })
