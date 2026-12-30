/** AI providers: which model does each job, and the connections that offer them (server ai/). Keys are written, never
 *  read back. */
import { useEffect, useState } from 'react'
import { Plus, X } from 'lucide-react'
import { api } from '../lib/api'
import {
  DEFAULT_MODEL, ROLE_KIND, type AiState, type CliArg, type CliConfig, type Driver, type EntryView, type McpConfig, type McpSuggestions, type McpTool,
  type ModelDef, type ModelKind, type Role, type SignInFlow, type LinkFlow, type ToolPermission,
} from '../lib/types'
import { modelChoices, setAi, setFlow, setLink, useAi } from '../studio/ai'
import { KeyForm, SignInButtons, SignInPane } from './AiSignIn'
import { LinkForm, LinkPane } from './AiLink'
import { useModal } from './useModal'
import { IconButton } from './ui'

const JOBS: { role: Role; name: string; hint: string; fallback?: string }[] = [
  { role: 'text', name: 'Text', hint: 'Chat, the agent, naming and planning' },
  { role: 'vision', name: 'Vision', hint: 'Reading pictures: detect, check results', fallback: 'Same as Text' },
  { role: 'image', name: 'Image', hint: 'New pictures' },
  { role: 'imageEdit', name: 'Image editing', hint: 'Masked edits: inpaint, extend', fallback: 'Same as Image' },
  { role: 'model3d', name: '3D models', hint: 'Make 3D: a model from pictures or text' },
]

/** One job and the model that does it. `problem` is why the assigned one can't right now. */
export function RoleRow(props: { name: string; hint: string; value: string; empty: string; problem?: string; choices: { ref: string; label: string }[]; onChange: (ref: string) => void }) {
  const { name, hint, value, empty, problem, choices, onChange } = props
  return (
    <label className="lbl" title={hint}>
      {name}
      <select className="field" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{empty}</option>
        {value && !choices.some((c) => c.ref === value) && <option value={value}>{value}</option>}
        {choices.map((c) => (
          <option key={c.ref} value={c.ref}>
            {c.label}
          </option>
        ))}
      </select>
      {problem && <span className="text-warn">{problem}</span>}
    </label>
  )
}

/** Where a connection stands, in a few words. */
function standing(e: EntryView): { text: string; tone: string } {
  if (e.test && !e.test.ok) return { text: e.test.detail, tone: 'text-danger' }
  if (!e.enabled) return { text: e.test ? 'Tested, turned off' : 'Not set up', tone: 'text-fg-faint' }
  if (!e.test) return { text: 'Not tested since it changed', tone: 'text-warn' }
  return { text: e.test.detail, tone: 'text-success' }
}

const word = (a: string) => (a && !/[\s"'{}|&]/.test(a) ? a : `'${a}'`)
const argText = (a: CliArg) => (typeof a === 'string' ? word(a) : 'each' in a ? `[${a.args.map(word).join(' ')} per picture]` : `[${a.args.map(word).join(' ')} if ${a.if}]`)

/** Every command a CLI connection runs, as it is written (placeholders and all). */
export function commandLines(c: CliConfig): { what: string; line: string }[] {
  const line = (what: string, args?: CliArg[]) => (args ? [{ what, line: [word(c.command || '…'), ...args.map(argText)].join(' ') }] : [])
  return [
    ...line('Text', c.ask?.args), ...line('Image', c.image?.args), ...line('Sign-in check', c.signIn?.args),
    ...(c.login ?? []).flatMap((l) => line(`Sign in (${l.name})`, l.args)), ...line('Sign out', c.logout?.args), ...line('Model list', c.models?.args),
  ]
}

export function CommandPreview({ config }: { config: CliConfig }) {
  return (
    <div className="flex max-h-32 flex-col gap-1 overflow-y-auto rounded-field bg-raised px-3 py-2 text-caption text-fg-muted">
      {commandLines(config).map((c) => (
        <div key={c.what} className="break-all">
          <span className="text-fg-faint">{c.what}: </span>
          <code>{c.line}</code>
        </div>
      ))}
    </div>
  )
}

/** What an MCP server connection starts or calls, as it is written: the command with its variables, or the address
 *  with its headers. */
export function mcpLines(c: McpConfig): { what: string; line: string }[] {
  const pairs = (what: string, o: Record<string, string> = {}) => Object.entries(o).map(([k, v]) => ({ what, line: `${k}: ${v}` }))
  if (c.transport === 'http') return [{ what: 'Server', line: c.url || '…' }, ...pairs('Header', c.headers)]
  return [
    { what: 'Command', line: [word(c.command || '…'), ...(Array.isArray(c.args) ? c.args : []).map(word)].join(' ') },
    ...pairs('Variable', c.env),
    ...(c.passEnv?.length ? [{ what: 'Sees of your variables', line: c.passEnv.join(', ') }] : []),
  ]
}

export function McpPreview({ config }: { config: McpConfig }) {
  return (
    <div className="flex max-h-32 flex-col gap-1 overflow-y-auto rounded-field bg-raised px-3 py-2 text-caption text-fg-muted">
      {mcpLines(config).map((c, i) => (
        <div key={i} className="break-all">
          <span className="text-fg-faint">{c.what}: </span>
          <code>{c.line}</code>
        </div>
      ))}
    </div>
  )
}

/** One tool of an MCP server and what the chat agent may do with it. */
export function ToolRow({ tool, value, onChange }: { tool: McpTool; value: ToolPermission; onChange: (v: ToolPermission) => void }) {
  return (
    <label className="flex items-center gap-2">
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body text-fg-2">{tool.name}</span>
        <span className="block truncate text-caption text-fg-faint" title={tool.description}>
          {tool.description}
        </span>
      </span>
      <select className="field w-24 shrink-0" value={value} aria-label={`May the agent use ${tool.name}`} onChange={(e) => onChange(e.target.value as ToolPermission)}>
        <option value="never">Never</option>
        <option value="ask">Ask</option>
        <option value="always">Always</option>
      </select>
    </label>
  )
}

const addressOf = (e: EntryView) => {
  if (e.driver !== 'mcp') return String(e.config.baseUrl ?? e.config.command ?? '')
  return mcpLines(e.config as unknown as McpConfig)[0]!.line
}

/** A connection in the list: name, address or program, where it stands. */
export function ConnectionRow({ entry, onEdit }: { entry: EntryView; onEdit: () => void }) {
  const s = standing(entry)
  return (
    <div className="flex items-center gap-2 rounded-pop border border-line p-3">
      <div className="min-w-0 flex-1">
        <div className="truncate text-body text-fg-2">{entry.name}</div>
        <div className="truncate text-caption text-fg-faint" title={addressOf(entry)}>
          {addressOf(entry)}
        </div>
        <div className={`truncate text-caption ${s.tone}`} title={s.text}>
          {s.text}
        </div>
      </div>
      <button className="btn" onClick={onEdit}>
        Edit…
      </button>
    </div>
  )
}

const lines = (models: ModelDef[], kind: ModelKind) => models.filter((m) => m.kind === kind).map((m) => m.id).join('\n')
const defs = (text: string, kind: ModelKind): ModelDef[] => text.split('\n').map((id) => id.trim()).filter(Boolean).map((id) => ({ id, kind }))

/** Model names, one a line, with the server's own list to add from once it was asked. */
function Models({ label, value, available, onChange }: { label: string; value: string; available: string[]; onChange: (v: string) => void }) {
  const have = new Set(value.split('\n').map((x) => x.trim()))
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label className="lbl">
        {label}
        <textarea className="field" rows={3} value={value} spellCheck={false} placeholder="One model name a line" onChange={(e) => onChange(e.target.value)} />
      </label>
      {available.length > 0 && (
        <select className="field" value="" aria-label={`Add to ${label}`} onChange={(e) => onChange([value.trim(), e.target.value].filter(Boolean).join('\n'))}>
          <option value="">Add from the list…</option>
          {available.filter((m) => !have.has(m)).map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
      )}
    </div>
  )
}

/** Where a new CLI connection starts: the prompt on stdin, the answer on stdout. */
const BLANK_CLI: Omit<CliConfig, 'command'> = { ask: { args: [], stdin: '{prompt}', output: [{ from: 'stdout' }], refs: 0 } }

/** Where a new http connection starts. */
const BLANK_HTTP = { ask: [{ path: 'chat', body: { model: '{model}', prompt: '{prompt}' }, output: [{ path: 'text' }] }] }
const BLANK_MCP = { transport: 'stdio', command: '', args: [] }

const PICKS = [
  { kind: 'ask', models: 'text', name: 'Tool for text' },
  { kind: 'image', models: 'image', name: 'Tool for pictures' },
  { kind: 'model3d', models: 'model3d', name: 'Tool for 3D models' },
] as const

/** A connection being added (no entry) or changed. Saving also tests it. */
function ConnectionForm({ entry, driver: kind, keychain, onDone }: { entry: EntryView | null; driver?: Driver; keychain: boolean; onDone: () => void }) {
  const driver = entry?.driver ?? kind ?? 'openai'
  const isCli = driver === 'cli'
  const isMcp = driver === 'mcp'
  const isHttp = driver === 'http'
  const [command, setCommand] = useState(String(entry?.config.command ?? ''))
  // The settings written as JSON: a CLI's calls, an API's calls, a whole MCP server.
  const [calls, setCalls] = useState(() => {
    if (isMcp) return JSON.stringify(entry?.config ?? BLANK_MCP, null, 2)
    const { command: _, baseUrl: __, keyEnv: ___, ...rest } = (entry ? entry.config : isCli ? BLANK_CLI : BLANK_HTTP) as Record<string, unknown>
    return JSON.stringify(rest, null, 2)
  })
  let parsed: Record<string, unknown> | null = null
  try {
    parsed = JSON.parse(calls) as Record<string, unknown>
  } catch {
    /* said under the box */
  }
  const cliConfig = isCli && parsed ? ({ ...parsed, command: command.trim() } as unknown as CliConfig) : null
  const mcp = isMcp && parsed ? (parsed as unknown as McpConfig) : null
  const [id, setId] = useState(entry?.id)
  const [name, setName] = useState(entry?.name ?? '')
  const [baseUrl, setBaseUrl] = useState(String(entry?.config.baseUrl ?? ''))
  const [keyEnv, setKeyEnv] = useState(String(entry?.config.keyEnv ?? ''))
  const [key, setKey] = useState('')
  const [text, setText] = useState(lines(entry?.models ?? [], 'text'))
  const [image, setImage] = useState(lines(entry?.models ?? [], 'image'))
  const [model3d, setModel3d] = useState(lines(entry?.models ?? [], 'model3d'))
  const [on, setOn] = useState(entry ? entry.enabled || !entry.test : true)
  const [busy, setBusy] = useState(false)
  const [answered, setAnswered] = useState('')
  const [error, setError] = useState('')
  const [picker, setPicker] = useState<McpSuggestions | null>(null)
  const [signInUrl, setSignInUrl] = useState('')
  const live = useAi((s) => s.state?.entries.find((e) => e.id === id))

  async function store() {
    const config = isCli ? (cliConfig as unknown as Record<string, unknown>) : isMcp ? parsed! : isHttp ? { ...parsed, baseUrl, keyEnv } : { baseUrl, keyEnv }
    const saved = await api.saveAiEntry({ id, driver, name, enabled: on, config, models: [...defs(text, 'text'), ...defs(image, 'image'), ...defs(model3d, 'model3d')] })
    setId(saved.id)
    setAi(saved.state)
    if (key.trim()) setAi(await api.setAiKey(saved.id, key))
    setKey('')
    // What was taken out as a secret shows as "{secret}" from here on.
    if (isMcp) setCalls(JSON.stringify(saved.state.entries.find((e) => e.id === saved.id)?.config, null, 2))
    return saved
  }

  async function save() {
    setBusy(true)
    setError('')
    try {
      const saved = await store()
      // Saved either way. A command of the user's own is shown before it is run.
      if (mcp?.transport === 'stdio' && !confirm(`Run this on your computer, with your user's rights, to check it?\n\n${mcpLines(mcp)[0]!.line}`)) return onDone()
      const { result, state } = await api.testAi(saved.id)
      setAi(state)
      // An MCP server stays open: its tools are there to be allowed.
      if (!result.ok) setError(result.detail)
      else if (!isMcp) onDone()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  /** The optional test: real calls, so it asks first. */
  async function testResponses() {
    const cost = live?.testCost
    const does = cost === 'picture' ? 'sends small requests and makes one test picture' : cost === 'model' ? 'sends small requests and makes one test 3D model' : 'sends a small request'
    const runs = mcp?.transport === 'stdio' ? `\n\nIt runs this on your computer, with your user's rights:\n${mcpLines(mcp)[0]!.line}` : ''
    if (!confirm(`Test the responses of "${name}"? Artex ${does}, which uses your plan or credits.${runs}`)) return
    setBusy(true)
    setError('')
    setAnswered('')
    try {
      const saved = await store()
      const { result, state } = await api.testAi(saved.id, true)
      setAi(state)
      if (result.ok) setAnswered(result.detail)
      else setError(result.detail)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function act(run: () => Promise<AiState>, done = false) {
    setError('')
    try {
      setAi(await run())
      if (done) onDone()
    } catch (e) {
      setError((e as Error).message)
    }
  }
  /** Both act on the tool's own sign-in, which its other users on this computer share. */
  async function switchAccount() {
    if (!entry || !confirm(`Switch the account of "${entry.name}"? It signs that tool out everywhere on this computer, then signs in again. Cancelling leaves it signed out.`)) return
    setError('')
    try {
      setFlow((await api.startSignIn({ entry: entry.id, switch: true })).flow)
      onDone()
    } catch (e) {
      setError((e as Error).message)
    }
  }
  async function signOut() {
    if (!entry || !confirm(`Sign out of "${entry.name}"? This signs that tool out everywhere on this computer.`)) return
    await act(() => api.signOutAi(entry.id), true)
  }
  async function connect(what: 'tools' | 'signin') {
    setError('')
    if (what === 'tools' && mcp?.transport === 'stdio' && !confirm(`Run this on your computer to list its tools?\n\n${mcpLines(mcp)[0]!.line}`)) return
    setBusy(true)
    try {
      const saved = await store()
      if (what === 'tools') setPicker((await api.mcpTools(saved.id)).suggested)
      else {
        const { url } = await api.mcpSignIn(saved.id)
        setSignInUrl(url)
        if (!url) setError('This server needs no sign-in.')
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  /** Set (or, '', remove) the tool that does a kind of job; a job with a tool needs a model name. */
  function pick(p: (typeof PICKS)[number], tool: string) {
    if (!parsed || !picker) return
    const next = { ...parsed }
    if (tool) next[p.kind] = [picker[p.kind].calls[tool]]
    else delete next[p.kind]
    setCalls(JSON.stringify(next, null, 2))
    const [value, set] = p.models === 'text' ? [text, setText] : p.models === 'image' ? [image, setImage] : [model3d, setModel3d]
    if (tool && !value.trim()) set(DEFAULT_MODEL)
  }
  const picked = (k: 'ask' | 'image' | 'model3d') => {
    const c = parsed?.[k] as { tool?: string } | { tool?: string }[] | undefined
    return (Array.isArray(c) ? c[0]?.tool : c?.tool) ?? ''
  }
  const tools = live?.test?.tools ?? []
  const ready = !!name.trim() && (isCli ? !!command.trim() && !!cliConfig : isMcp ? !!mcp : isHttp ? !!baseUrl.trim() && !!parsed : !!baseUrl.trim())
  const keyed = driver === 'openai' || isHttp || mcp?.transport === 'http'

  return (
    <form
      className="flex flex-col gap-3 rounded-pop border border-line p-3"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <label className="lbl">
        Name
        <input className="field" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </label>
      {entry?.note && <div className="text-caption text-warn">{entry.note}</div>}
      {isCli && entry && Array.isArray(entry.config.login) && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn" onClick={() => void switchAccount()}>
            Switch account…
          </button>
          <button type="button" className="btn" onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      )}
      {isCli && (
        <>
          <div className="t-hint">Artex runs this program with your user's rights, once for each request, in an empty folder. Check the commands below before turning it on.</div>
          <label className="lbl">
            Program (on PATH, or its full path)
            <input className="field" value={command} spellCheck={false} placeholder="my-ai-cli" onChange={(e) => setCommand(e.target.value)} />
          </label>
        </>
      )}
      {isMcp && <div className="t-hint">A local server is a program that runs with your user's rights. Check what it runs below before turning it on. Keys typed into its variables, headers or arguments are stored encrypted and shown as {'{secret}'}.</div>}
      {(driver === 'openai' || isHttp) && (
        <label className="lbl">
          {isHttp ? 'Server address' : 'Server address (OpenAI-compatible API)'}
          <input className="field" value={baseUrl} spellCheck={false} placeholder="https://api.openai.com/v1" onChange={(e) => setBaseUrl(e.target.value)} />
          <span className="text-fg-faint">The key is only sent here. Changing to another server removes the saved key.</span>
        </label>
      )}
      {(isCli || isMcp || isHttp) && (
        <label className="lbl">
          {isMcp ? 'Server (command or url, and which tool does which job)' : 'How it is called (arguments, input, where the answer is)'}
          <textarea className="field font-mono" rows={8} value={calls} spellCheck={false} onChange={(e) => setCalls(e.target.value)} />
          {!parsed && <span className="text-danger">This is not valid JSON.</span>}
        </label>
      )}
      {cliConfig && <CommandPreview config={cliConfig} />}
      {mcp && <McpPreview config={mcp} />}
      {keyed && (
        <div className="flex items-end gap-2">
          <label className="lbl min-w-0 flex-1">
            API key
            <input
              type="password"
              className="field"
              value={key}
              disabled={!keychain}
              autoComplete="off"
              placeholder={!keychain ? 'No keychain here: use an environment variable' : live?.key.set ? 'Saved (type to replace)' : live?.key.fromEnv ? 'From the environment' : 'Not set'}
              onChange={(e) => setKey(e.target.value)}
            />
          </label>
          {live?.key.set && (
            <button type="button" className="btn" onClick={() => act(() => api.setAiKey(live.id, ''))}>
              Remove
            </button>
          )}
        </div>
      )}
      {(driver === 'openai' || isHttp) && (
        <label className="lbl">
          Or an environment variable that holds the key
          <input className="field" value={keyEnv} spellCheck={false} placeholder="OPENAI_API_KEY" onChange={(e) => setKeyEnv(e.target.value)} />
        </label>
      )}
      {isMcp && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn" disabled={!ready || busy} onClick={() => void connect('tools')}>
            Pick tools for jobs…
          </button>
          {mcp?.transport === 'http' && (
            <button type="button" className="btn" disabled={!ready || busy} onClick={() => void connect('signin')}>
              Sign in…
            </button>
          )}
          {signInUrl && (
            <a className="text-caption text-sel-fg underline" href={signInUrl} target="_blank" rel="noreferrer">
              Open the sign-in page
            </a>
          )}
        </div>
      )}
      {picker && (
        <div className="grid grid-cols-3 gap-3">
          {PICKS.map((p) => (
            <label key={p.kind} className="lbl">
              {p.name}
              <select className="field" value={picked(p.kind)} onChange={(e) => pick(p, e.target.value)}>
                <option value="">{picker[p.kind].best ? `None (suggested: ${picker[p.kind].best})` : 'None'}</option>
                {Object.keys(picker[p.kind].calls).map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </label>
          ))}
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Models label="Text models" value={text} available={live?.test?.available ?? []} onChange={setText} />
        <Models label="Image models" value={image} available={live?.test?.available ?? []} onChange={setImage} />
        {(isHttp || isMcp) && <Models label="3D models" value={model3d} available={live?.test?.available ?? []} onChange={setModel3d} />}
      </div>
      <label className="flex items-center gap-2 text-body text-fg-2">
        <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />
        Use this connection
      </label>
      {live && tools.length > 0 && (
        <div className="flex flex-col gap-2">
          <div className="text-caption font-medium text-fg-faint">Tools the chat agent may use</div>
          <div className="flex max-h-48 flex-col gap-2 overflow-y-auto">
            {tools.map((t) => (
              <ToolRow key={t.name} tool={t} value={live.permissions[t.name] ?? 'never'} onChange={(v) => act(() => api.setToolPermission(live.id, t.name, v))} />
            ))}
          </div>
        </div>
      )}
      {answered && <div className="break-words text-caption text-fg-muted">{answered}</div>}
      {error && <div className="text-caption text-danger">{error}</div>}
      <div className="flex items-center gap-2">
        {id && (
          <button type="button" className="btn-ghost" onClick={() => confirm(`Delete the connection "${name}"${isCli ? '' : ' and its saved keys'}?${isMcp ? ' What Artex installed for it is removed too.' : ''}`) && act(() => api.deleteAiEntry(id), true)}>
            Delete
          </button>
        )}
        <button type="button" className="btn ml-auto" onClick={onDone}>
          {live?.test?.ok && isMcp ? 'Close' : 'Cancel'}
        </button>
        {live?.testCost && (
          <button type="button" className="btn" disabled={busy || !ready} title="Send small real requests to see what answers" onClick={() => void testResponses()}>
            Test responses
          </button>
        )}
        <button type="submit" className="btn-primary" disabled={busy || !ready}>
          {busy ? 'Testing…' : 'Save and test'}
        </button>
      </div>
    </form>
  )
}

/** A "mcpServers" config pasted as other apps write it. */
function PasteMcp({ onDone }: { onDone: () => void }) {
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  async function add() {
    setError('')
    try {
      setAi((await api.pasteMcp(text)).state)
      onDone()
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <div className="flex flex-col gap-3 rounded-pop border border-line p-3">
      <label className="lbl">
        MCP config ("mcpServers" JSON)
        <textarea className="field font-mono" rows={8} value={text} spellCheck={false} autoFocus placeholder={'{ "mcpServers": { "name": { "command": "…", "args": [] } } }'} onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="t-hint">The servers are added turned off; nothing runs until you check and test them. An "artex" block in a server sets which tool does which job.</div>
      {error && <div className="text-caption text-danger">{error}</div>}
      <div className="flex justify-end gap-2">
        <button type="button" className="btn" onClick={onDone}>
          Cancel
        </button>
        <button type="button" className="btn-primary" disabled={!text.trim()} onClick={() => void add()}>
          Add
        </button>
      </div>
    </div>
  )
}

const ADD = [
  { id: 'link', name: 'Add from a link' },
  { id: 'new:openai', name: 'Add connection' },
  { id: 'new:cli', name: 'Add CLI' },
  { id: 'new:http', name: 'Add API' },
  { id: 'new:mcp', name: 'Add MCP server' },
  { id: 'paste', name: 'Paste MCP config' },
]

export function AiProvidersDialog() {
  const close = () => useAi.setState({ open: false })
  const modal = useModal(close)
  const state = useAi((s) => s.state)
  const flow = useAi((s) => s.flow)
  const link = useAi((s) => s.link)
  // '' : the list; 'new…': adding; 'paste': an MCP config; 'key:…': a preset's key; else the connection being changed.
  const [editing, setEditing] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    api.ai().then(setAi, (e) => setError((e as Error).message))
  }, [])

  async function act(run: () => Promise<AiState | { id: string; state: AiState }>) {
    setError('')
    try {
      const r = await run()
      setAi('state' in r ? r.state : r)
      if ('id' in r) setEditing(r.id)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  async function setUp(run: () => Promise<{ flow: SignInFlow | null }>) {
    setError('')
    try {
      setFlow((await run()).flow)
      setEditing('')
    } catch (e) {
      setError((e as Error).message)
    }
  }
  async function addLink(run: () => Promise<{ flow: LinkFlow | null }>) {
    setError('')
    try {
      setLink((await run()).flow)
      setEditing('')
    } catch (e) {
      setError((e as Error).message)
    }
  }
  // Offered until the connection it made works.
  const offered = state?.presets.filter((p) => !state.entries.some((e) => e.preset === p.id && e.enabled && e.test?.ok)) ?? []
  const keyed = state?.presets.find((p) => `key:${p.id}` === editing)
  const again = (o: { install?: boolean; way?: number } = {}) =>
    flow && setUp(() => api.startSignIn({ preset: flow.entry ? undefined : flow.preset, entry: flow.entry, way: flow.way, ...o }))

  return (
    <div {...modal} className="fixed inset-0 outline-none z-(--z-modal) grid place-items-center bg-scrim/50 p-4" onClick={close}>
      <div className="material-sheet max-h-full w-[480px] max-w-full overflow-y-auto p-4" onClick={(e) => e.stopPropagation()}>
        <div className="mb-1 flex items-center">
          <h2 className="text-title3 font-semibold text-fg">AI providers</h2>
          <IconButton className="ml-auto" icon={X} label="Close (Esc)" onClick={close} />
        </div>
        <div className="mb-4 t-hint">Artex has no AI of its own. Add a connection, test it, then say which model does each job. Calls are billed by the provider, or count against your plan.</div>
        {state && (
          <div className="flex flex-col gap-3">
            {offered.length > 0 && <div className="text-caption font-medium text-fg-faint">Connect</div>}
            <SignInButtons presets={offered} onSignIn={(p) => setUp(() => api.startSignIn({ preset: p.id }))} onKey={(p) => setEditing(`key:${p.id}`)} />
            {keyed && (
              <KeyForm
                key={keyed.id}
                preset={keyed}
                keychain={state.keychain}
                onConnect={(k) => setUp(() => api.connectAiKey(keyed.id, k))}
                onByHand={() => {
                  const have = state.entries.find((e) => e.preset === keyed.id)
                  if (have) setEditing(have.id)
                  else void act(() => api.saveAiEntry({ preset: keyed.id }))
                }}
                onCancel={() => setEditing('')}
              />
            )}
            {flow && (
              <SignInPane
                key={flow.id}
                flow={flow}
                onRetry={() => (state.presets.find((p) => p.id === flow.preset)?.keyPage ? setEditing(`key:${flow.preset}`) : again())}
                onInstall={() => again({ install: true })}
                onWay={(way) => again({ way })}
                onCode={(code) => setUp(() => api.sendSignInCode(flow.id, code))}
                onCancel={() => setUp(() => api.cancelSignIn(flow.id))}
              />
            )}
            {link && (
              <LinkPane
                key={link.id}
                flow={link}
                onNext={(secrets) => addLink(() => api.nextLink(link.id, link.step, secrets))}
                onRun={(step) => addLink(() => api.runLinkStep(link.id, step))}
                onCancel={() => addLink(() => api.cancelLink(link.id))}
              />
            )}
            <div className="text-caption font-medium text-fg-faint">Jobs</div>
            <div className="grid grid-cols-2 gap-3">
              {JOBS.map((j) => {
                const assigned = state.roles[j.role] ?? ''
                return (
                  <RoleRow
                    key={j.role}
                    name={j.name}
                    hint={j.hint}
                    value={assigned}
                    empty={j.fallback ?? 'Not set'}
                    problem={assigned && state.status[j.role].ref !== assigned ? 'Not available: check its connection' : undefined}
                    choices={modelChoices(state, ROLE_KIND[j.role])}
                    onChange={(ref) => act(() => api.setAiRole(j.role, ref))}
                  />
                )
              })}
            </div>
            <div className="mt-1 text-caption font-medium text-fg-faint">Connections</div>
            {state.entries.map((e) =>
              editing === e.id ? (
                <ConnectionForm key={e.id} entry={e} keychain={state.keychain} onDone={() => setEditing('')} />
              ) : (
                <ConnectionRow key={e.id} entry={e} onEdit={() => setEditing(e.id)} />
              ),
            )}
            {!state.entries.length && <div className="t-hint">No connections yet.</div>}
            {editing === 'link' ? (
              <LinkForm canSetUp={state.status.text.ready} onSetUp={(url) => addLink(() => api.startLink(url))} onCancel={() => setEditing('')} />
            ) : editing === 'paste' ? (
              <PasteMcp onDone={() => setEditing('')} />
            ) : editing.startsWith('new:') ? (
              <ConnectionForm key={editing} entry={null} driver={editing.slice(4) as Driver} keychain={state.keychain} onDone={() => setEditing('')} />
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                {ADD.map((a) => (
                  <button key={a.id} className="btn" onClick={() => setEditing(a.id)}>
                    <Plus className="size-3.5" /> {a.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {error && <div className="mt-3 text-caption text-danger">{error}</div>}
      </div>
    </div>
  )
}
