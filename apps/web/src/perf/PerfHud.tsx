// The phase 0 meter on screen: live numbers, the scenario list, Record (F8), and the results table to copy.
// Results are kept in localStorage, shared by the tldraw app and the Leafer page (same origin), so one table holds both.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { meter, type Result } from './meter'
import { AUTO, runAuto, type Driver } from './auto'

export const SCENARIOS = [
  { id: '2', name: 'Fast pan', secs: 10, todo: 'Pan quickly back and forth at board-fit zoom (Space+drag or middle-drag).' },
  { id: '3', name: 'Zoom in/out ×5', secs: 25, todo: 'Ctrl+wheel from fit down to one card and back out, 5 times.' },
  { id: '4', name: 'Drag one card', secs: 10, todo: 'Select one card and drag it around the board.' },
  { id: '5', name: 'Marquee 300 + drag', secs: 20, todo: 'Drag a selection box over about 300 cards, then drag them.' },
  { id: '6', name: 'Pen mark', secs: 10, todo: 'Zoomed in on a card: draw one long pen mark.' },
  { id: '7', name: 'Paint 300px soft', secs: 10, todo: 'Leafer only: Brush, size 300, hardness 0, paint on a card.' },
  { id: '8', name: 'Idle 60 s, then pan', secs: 70, todo: 'Hands off for 60 s; when it says PAN, pan for the last 10 s.' },
]

const KEY = 'perf.results'
const load = (): Result[] => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]')
  } catch {
    return []
  }
}
const store = (r: Result[]) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(r))
  } catch {
    /* storage unavailable */
  }
}

export interface QueueItem {
  url: string
  ids: string[]
}
const QKEY = 'perf.queue'
const loadQueue = (): QueueItem[] => {
  try {
    return JSON.parse(localStorage.getItem(QKEY) ?? '[]')
  } catch {
    return []
  }
}
const storeQueue = (q: QueueItem[]) => {
  try {
    localStorage.setItem(QKEY, JSON.stringify(q))
  } catch {
    /* storage unavailable */
  }
}

const f = (n: number) => (Number.isFinite(n) ? n.toFixed(1) : '–')

export function resultsTable(rows: Result[]) {
  const head = '| Canvas | N | Scenario | Frame ms p50 / p95 / max | Input→frame p95 | Long tasks (max ms) | Heap MB start → end | Notes |\n|---|---|---|---|---|---|---|---|'
  const body = rows.map(
    (r) =>
      `| ${r.canvas} | ${r.n} | ${r.scenario} | ${r.frames ? `${f(r.p50)} / ${f(r.p95)} / ${f(r.max)}` : '–'} | ${f(r.inputP95)} | ${r.frames ? `${r.longTasks} (${Math.round(r.longMax)})` : '–'} | ${r.heapStart} → ${r.heapEnd} | ${r.note} |`,
  )
  return [head, ...body].join('\n')
}

type Phase = { kind: 'idle' } | { kind: 'countdown'; left: number } | { kind: 'recording'; left: number }

export function PerfHud({ canvas, n, stats, extra, driver }: { canvas: string; n: number; stats?: () => string; extra?: ReactNode; driver?: Driver }) {
  const [, tick] = useState(0)
  const [open, setOpen] = useState(true)
  const [scenario, setScenario] = useState(SCENARIOS[0].id)
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [results, setResults] = useState<Result[]>(load)
  const [copied, setCopied] = useState(false)
  const sc = SCENARIOS.find((s) => s.id === scenario)!

  useEffect(() => {
    meter.start()
    const id = setInterval(() => tick((x) => x + 1), 500)
    return () => clearInterval(id)
  }, [])

  const add = (r: Result | null) => {
    if (!r) return
    const next = [...load(), r]
    store(next)
    setResults(next)
  }

  // Countdown, then a timed recording that stops by itself.
  useEffect(() => {
    if (phase.kind === 'idle') return
    if (phase.left <= 0) {
      if (phase.kind === 'countdown') {
        meter.begin()
        setPhase({ kind: 'recording', left: sc.secs })
      } else {
        add(meter.end({ canvas, n, scenario: `${sc.id} ${sc.name}` }))
        setPhase({ kind: 'idle' })
      }
      return
    }
    const id = setTimeout(() => setPhase({ ...phase, left: phase.left - 1 }), 1000)
    return () => clearTimeout(id)
  }, [phase])

  const [autoRunning, setAutoRunning] = useState(false)
  // A ref as well: scripted runs call auto() back to back, before React re-renders with the new state.
  const busy = useRef(false)
  const auto = async (id: string) => {
    if (!driver || busy.current) return null
    busy.current = true
    setAutoRunning(true)
    try {
      const r = await runAuto(driver, id)
      add(r)
      return r
    } finally {
      busy.current = false
      setAutoRunning(false)
    }
  }
  // For scripted runs: window.perfAuto('2') resolves with the result (also saved to the table).
  useEffect(() => {
    ;(window as unknown as { perfAuto?: typeof auto }).perfAuto = auto
  })

  // Run everything (perf.html): a queue of pages in localStorage. The page at its head waits for the board's images,
  // saves the load times, runs its scenarios, then opens the next page (perf.html shows the table at the end).
  const queued = useRef(false)
  useEffect(() => {
    const q = loadQueue()
    if (queued.current || !driver || !q.length || q[0].url !== location.pathname + location.search + location.hash) return
    queued.current = true
    void (async () => {
      for (let i = 0; i < 300 && !meter.milestones.has('images'); i++) await new Promise((r) => setTimeout(r, 500))
      await new Promise((r) => setTimeout(r, 2000))
      saveLoad()
      for (const id of q[0].ids) await auto(id)
      const rest = q.slice(1)
      storeQueue(rest)
      try {
        for (const k of Object.keys(localStorage)) if (k.startsWith('studio.view.')) localStorage.removeItem(k)
      } catch {
        /* storage unavailable */
      }
      location.href = rest[0]?.url ?? '/perf.html#done'
    })()
  }, [driver])

  const toggle = () => {
    if (phase.kind === 'idle') setPhase({ kind: 'countdown', left: 3 })
    else {
      if (phase.kind === 'recording') add(meter.end({ canvas, n, scenario: `${sc.id} ${sc.name}`, note: 'stopped early' }))
      else meter.end({ canvas, n, scenario: '' })
      setPhase({ kind: 'idle' })
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'F8') return
      e.preventDefault()
      toggle()
    }
    addEventListener('keydown', onKey, true)
    return () => removeEventListener('keydown', onKey, true)
  })

  const saveLoad = () => {
    const m = meter.milestones
    const note = [...m].map(([k, v]) => `${k} ${v} ms`).join(' · ') || 'no milestones yet'
    add({ canvas, n: driver?.n() ?? n, scenario: '1 Open board', seconds: 0, frames: 0, p50: NaN, p95: NaN, max: NaN, longTasks: 0, longMax: 0, inputP95: NaN, heapStart: NaN, heapEnd: NaN, note })
  }

  const copy = async () => {
    await navigator.clipboard.writeText(resultsTable(results))
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const live = meter.live()
  const banner =
    phase.kind === 'countdown' ? `Get ready… ${phase.left}` : phase.kind === 'recording' ? (sc.id === '8' && phase.left > 10 ? `IDLE — hands off · ${phase.left}s` : sc.id === '8' ? `PAN now · ${phase.left}s` : `Recording · ${phase.left}s`) : ''

  return (
    <>
      {banner && (
        <div className="pointer-events-none fixed left-1/2 top-16 z-(--z-modal) -translate-x-1/2 rounded-xl bg-red-600/90 px-4 py-2 text-lg font-semibold text-white shadow-xl">
          {banner}
          <div className="text-xs font-normal opacity-90">{sc.todo}</div>
        </div>
      )}
      <div className="fixed bottom-3 left-3 z-(--z-modal) w-[340px] rounded-xl border border-line-strong bg-canvas/95 p-2 font-mono text-label text-fg-2 shadow-2xl">
        <div className="flex items-center gap-2">
          <b className="text-amber-300">Perf · {canvas}</b>
          <span>N={n}</span>
          <button className="ml-auto text-fg-faint hover:text-fg" onClick={() => setOpen(!open)}>
            {open ? 'hide' : 'show'}
          </button>
        </div>
        <div className={live.p95 > 33 ? 'text-red-400' : live.p95 > 16.7 ? 'text-amber-300' : 'text-emerald-400'}>
          frame p50 {f(live.p50)} · p95 {f(live.p95)} · max {f(live.max)} ms · {Math.round(live.fps)} fps
        </div>
        <div>
          long tasks (2 s) {live.longTasks} · heap {live.heap} MB {stats ? `· ${stats()}` : ''}
        </div>
        {open && (
          <div className="mt-1.5 space-y-1.5 border-t border-line pt-1.5">
            <div className="text-fg-faint">{[...meter.milestones].map(([k, v]) => `${k} ${v} ms`).join(' · ') || 'loading…'}</div>
            <div className="flex gap-1">
              <select className="min-w-0 flex-1 rounded bg-control px-1 py-0.5" value={scenario} onChange={(e) => setScenario(e.target.value)} disabled={phase.kind !== 'idle'}>
                {SCENARIOS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.id}. {s.name} ({s.secs}s)
                  </option>
                ))}
              </select>
              <button className="rounded bg-red-600 px-2 py-0.5 font-semibold text-white hover:bg-red-500" onClick={toggle}>
                {phase.kind === 'idle' ? 'Record (F8)' : 'Stop'}
              </button>
              {driver && AUTO.includes(scenario) && scenario !== '1' && (
                <button className="rounded bg-sky-700 px-2 py-0.5 font-semibold text-white hover:bg-sky-600 disabled:opacity-50" disabled={autoRunning || phase.kind !== 'idle'} onClick={() => auto(scenario)} title="Drive this scenario through the canvas API (no mouse needed)">
                  {autoRunning ? 'Running…' : 'Auto'}
                </button>
              )}
            </div>
            <div className="text-fg-faint">{sc.todo}</div>
            <div className="flex flex-wrap gap-1">
              <button className="rounded bg-control px-2 py-0.5 hover:bg-control-hover" onClick={saveLoad} title="Scenario 1: reload the page first, wait until 'images' shows, then save">
                Save load times (1)
              </button>
              <button className="rounded bg-control px-2 py-0.5 hover:bg-control-hover" onClick={copy}>
                {copied ? 'Copied' : `Copy table (${results.length})`}
              </button>
              <button className="rounded bg-control px-2 py-0.5 hover:bg-control-hover" onClick={() => confirm('Clear all saved results?') && (store([]), setResults([]))}>
                Clear
              </button>
              {extra}
            </div>
            {results.length > 0 && (
              <div className="max-h-32 overflow-y-auto text-fg-muted">
                {results.slice(-6).map((r, i) => (
                  <div key={i}>
                    {r.canvas} {r.n} · {r.scenario} · {r.frames ? `p95 ${f(r.p95)} ms · in ${f(r.inputP95)} · LT ${r.longTasks}` : r.note}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  )
}
