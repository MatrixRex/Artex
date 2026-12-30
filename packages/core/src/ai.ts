// AI connections (docs/ai-providers-plan.md): what the server and the web app share. A connection (entry) offers
// models; each job the studio does (role) is given one of them.

export const ROLES = ['text', 'vision', 'image', 'imageEdit', 'model3d'] as const
export type Role = (typeof ROLES)[number]

/** A role with none of its own uses this one's. */
export const ROLE_FALLBACK: Partial<Record<Role, Role>> = { vision: 'text', imageEdit: 'image' }

/** What a model makes: which roles it can be given. */
export type ModelKind = 'text' | 'image' | 'model3d'
export const ROLE_KIND: Record<Role, ModelKind> = { text: 'text', vision: 'text', image: 'image', imageEdit: 'image', model3d: 'model3d' }

/** "<entryId>/<model>", split at the first "/" (model names may hold more). */
export type ModelRef = string

export const modelRef = (entry: string, model: string): ModelRef => `${entry}/${model}`

export function parseModelRef(ref: string): { entry: string; model: string } | null {
  const at = ref.indexOf('/')
  return at > 0 && at < ref.length - 1 ? { entry: ref.slice(0, at), model: ref.slice(at + 1) } : null
}

export type Driver = 'cli' | 'openai' | 'http' | 'mcp'

export interface ModelDef {
  id: string
  kind: ModelKind
}

/** Settings of an `openai` connection (OpenAI-compatible API). The API key is a secret, kept apart from these. */
export interface OpenAIConfig {
  /** E.g. https://api.openai.com/v1 */
  baseUrl: string
  /** An environment variable holding the key, used when no key is saved. */
  keyEnv?: string
}

/** One argument of a CLI call, or a group of them: `each` repeats per attached picture ({image} is its path), `if` adds
 *  them only when that input has a value. Placeholders: {prompt} {model} {effort} {quality} {size} {aspect} {schema}
 *  {schemaFile} {mask} {images} {workDir} {outDir} {home} {session} {env.NAME}. No shell ever reads them. */
export type CliArg = string | { each: 'images'; args: string[] } | { if: string; args: string[] }

/** Where to find something a CLI call gave back. */
export interface CliPick {
  /** All of stdout, one JSON document on it, JSON lines on it, or a file left in a folder. */
  from: 'stdout' | 'json' | 'jsonl' | 'files'
  /** jsonl / json: only records whose fields (dot paths) have these values. */
  match?: Record<string, string>
  /** Dot path of the value. */
  path?: string
  /** jsonl: join every match instead of taking the last. */
  join?: boolean
  /** The folder of a file result ({workDir}, {outDir} or a declared one); files must be inside it. */
  dir?: string
  /** files: name pattern with * (left out: any picture). */
  pattern?: string
  /** json / jsonl picture result: the value is a file path or base64. */
  as?: 'path' | 'base64'
}

export interface CliCall {
  args: CliArg[]
  /** Sent to stdin: text, or a JSON value written as one line (an array item {each:'images', value} repeats). */
  stdin?: string | { json: unknown }
  env?: Record<string, string>
  /** Files written into the call's empty folder first. */
  files?: Record<string, string>
  /** Tried in order until one gives a result. */
  output: CliPick[]
  /** Where the CLI reports a failure in its output. */
  error?: CliPick[]
  /** An object with input_tokens, output_tokens. */
  usage?: CliPick
  /** A run id, as {session} in `dir`. */
  session?: CliPick
  /** Pictures one call can take (0: none). */
  refs?: number
}

/** Settings of a `cli` connection: a program run once per call, in an empty folder. Everything about one CLI is here. */
export interface CliConfig {
  /** A program on PATH, or its full path. */
  command: string
  /** Text and vision calls. */
  ask?: CliCall
  /** Picture calls. */
  image?: CliCall
  /** Extra environment variables the program gets. */
  env?: Record<string, string>
  /** Variables of Artex's own environment the program may see (all others, API keys among them, are left out). */
  passEnv?: string[]
  /** Folders looked in when the program is not on PATH (where its installer puts it); {home} {env.NAME}. */
  folders?: string[]
  /** A command that exits 0 (and prints `ok`, a regular expression) when the CLI is signed in. Costs nothing.
   *  `no`: what it prints when it is not; given, anything that matches neither counts as unknown, and no sign-in is
   *  started. `account`: a regular expression whose first group is who is signed in. */
  signIn?: { args: string[]; ok?: string; no?: string; account?: string }
  /** The CLI's own sign-in commands: the first is used, the others are offered as other ways. */
  login?: CliLogin[]
  logout?: { args: string[] }
  /** A command that lists models: by line (`pattern`, its first group) or JSON (`path` to an array, `id`, `where`). */
  models?: { args: string[]; pattern?: string; path?: string; id?: string; where?: Record<string, string> }
  /** Seconds a call may take. */
  timeout?: number
}

/** One way to sign a CLI in, run from the AI providers dialog with piped input and output (no terminal). */
export interface CliLogin {
  name: string
  args: string[]
  env?: Record<string, string>
  /** A regular expression for the sign-in address it prints (https only). */
  url: string
  /** A regular expression whose first group is a code to type on that page. */
  code?: string
  /** It asks for a code from the page, on stdin. */
  paste?: boolean
  /** It opens the browser itself. */
  opens?: boolean
  /** Seconds to wait for the sign-in (600). */
  timeout?: number
}

/** 'missing': not installed; 'manual': it has to be signed in from a terminal. */
export type SignInStep = 'checking' | 'missing' | 'installing' | 'manual' | 'waiting' | 'verifying' | 'testing' | 'done' | 'failed' | 'cancelled'
export const SIGN_IN_BUSY: readonly SignInStep[] = ['checking', 'installing', 'waiting', 'verifying', 'testing']

/** The one sign-in or set-up going on, as the dialog shows it. Held in memory only. */
export interface SignInFlow {
  id: string
  preset?: string
  entry?: string
  name: string
  step: SignInStep
  detail: string
  /** Who the CLI says is signed in. */
  account?: string
  /** The sign-in address and the code to type there. */
  url?: string
  code?: string
  paste?: boolean
  opens?: boolean
  /** The ways to sign in, and the one in use. */
  ways: string[]
  way: number
  /** How to install the program: its page, and the script and command Artex would run. */
  install?: { page: string; script?: string; run?: string }
  /** The command to run in a terminal instead. */
  manual?: string
  /** The jobs this connection was given. */
  assigned?: Role[]
  /** When the current step began. */
  since: number
}

/** Adding an MCP server from a link (ai/link.ts): read the page, plan, approve, install, map its tools, turn on. */
export type LinkStep = 'reading' | 'planning' | 'review' | 'installing' | 'manual' | 'connecting' | 'mapping' | 'confirm' | 'testing' | 'done' | 'failed' | 'cancelled'

export const LINK_BUSY: readonly LinkStep[] = ['reading', 'planning', 'installing', 'connecting', 'mapping', 'testing']

/** What the text model wrote from a link, checked, with {dir} and {home} filled in: exactly what will run. */
export interface LinkPlan {
  name: string
  summary: string
  source: { url: string; commit?: string }
  /** Where Artex unpacks the source and runs the steps (none: nothing is installed). */
  folder?: string
  /** Programs the steps need. `page`: where to get one that is missing. */
  needs: { name: string; found: boolean; page?: string }[]
  steps: { argv: string[]; why: string }[]
  server: McpConfig
  /** Values the user types in; they are kept with the keys. An optional one left empty is left out. */
  secrets: { where: 'env' | 'header'; name: string; label: string; optional?: boolean }[]
  /** What only the user can do. A step with a program can be run from Artex with a click, or its `command` (the whole
   *  line, with full paths) pasted into a terminal. */
  manual: { text: string; argv?: string[]; command?: string; signIn?: boolean }[]
  warnings: string[]
}

export interface LinkFlow {
  id: string
  link: string
  name: string
  step: LinkStep
  detail: string
  /** When the current step began. */
  since: number
  /** The end of what an install step is printing. */
  log?: string
  plan?: LinkPlan
  /** A sign-in page the server asks for. */
  url?: string
  /** The connection, once it is saved. */
  entry?: string
  /** The by-hand steps run from Artex, by their place in plan.manual. */
  runs?: Record<number, { state: 'running' | 'done' | 'failed'; log: string }>
  /** The connection's settings with the job mapping, for the second approval. */
  config?: McpConfig
  assigned?: Role[]
}

/** A model named this is the CLI's own default: {model} is empty. */
export const DEFAULT_MODEL = 'default'

/** Where a result is in an answer: a dot path; "name[key=value]" keeps the array items that match, "*" takes all. */
export interface ResultPick {
  path: string
  /** What the value is (left out: text). url: downloaded; file: a path inside the call's {outDir} or the declared folder. */
  as?: 'text' | 'url' | 'base64' | 'file'
  /** Text: join every match instead of taking the last. */
  join?: boolean
}

/** Asking about a job that was started until it ends. */
export interface PollSpec {
  status: string
  done: string[]
  failed: string[]
  /** 0 to 100. */
  progress?: string
  error?: string
  intervalMs?: number
}

/** A templated call. In its JSON templates {prompt} {model} {effort} {quality} {size} {aspect} {width} {height} {schema}
 *  {polycount} {mask} {outDir} stand for the inputs; a value that is only an empty one is left out, as is
 *  {"$if": "name", "value": …} without that input. {"each": "images", "value": …} repeats per picture
 *  ({base64} {dataUrl} {mime}). */
interface TemplatedCall {
  /** The call is used only for this many pictures (variants: the first that fits). */
  minImages?: number
  maxImages?: number
  /** Where the answer of the first call names the job to poll (the first that is there). */
  job?: string[]
  output: ResultPick[]
}

export interface HttpCall extends TemplatedCall {
  method?: 'GET' | 'POST'
  /** Below the server address; {model} and, when polling, {job}. */
  path: string
  body?: unknown
  poll?: PollSpec & { path: string }
  /** Where the answer says what went wrong. */
  error?: string
  /** An object with input_tokens, output_tokens. */
  usage?: string
}

export interface McpCall extends TemplatedCall {
  tool: string
  args: unknown
  poll?: PollSpec & { tool: string; args: unknown }
}

interface TemplatedConfig<C> {
  ask?: C[]
  image?: C[]
  model3d?: C[]
  /** Pictures one call can take. */
  refs?: number
  /** The aspect ratios it accepts: {aspect} is the nearest. */
  aspects?: string[]
  /** Seconds a whole job may take. */
  timeout?: number
}

/** Settings of an `http` connection: any JSON API. */
export interface HttpConfig extends TemplatedConfig<HttpCall> {
  baseUrl: string
  keyEnv?: string
  /** The header the key goes in; {key}. Left out: Authorization: Bearer {key}. */
  auth?: { header: string; value: string }
  headers?: Record<string, string>
  /** A free call that lists models. */
  models?: { path: string; list: string; id?: string; strip?: string }
  /** A free call that shows the key works. */
  check?: { path: string }
}

/** Settings of an `mcp` connection: any MCP server. Header, env and argument values "{secret}" are kept with the keys. */
export interface McpConfig extends TemplatedConfig<McpCall> {
  transport: 'stdio' | 'http'
  command?: string
  args?: string[]
  env?: Record<string, string>
  passEnv?: string[]
  url?: string
  headers?: Record<string, string>
  keyEnv?: string
  /** A folder of the server's own it writes results to. */
  folder?: string
}

export type ToolPermission = 'ask' | 'always' | 'never'

/** One thing the Text model suggests doing about an error: a tool of the failing connection, or words. */
export interface HelpAction {
  why: string
  tool?: string
  /** The tool's arguments, as JSON. */
  args?: string
  /** 'never': it may not run until the artist allows it. */
  permission?: ToolPermission
  state?: 'idle' | 'running' | 'done' | 'failed'
  result?: string
}

/** The Text model's help with an error of a connection. All of its words are the model's. */
export interface ErrorHelp {
  id: string
  /** The connection the error came from. */
  entry: string
  connection: string
  explanation: string
  permission: boolean
  actions: HelpAction[]
  /** Other ways to solve it, by hand. */
  other: string[]
}

export interface McpTool {
  name: string
  description: string
  schema: unknown
}

/** The tool picker's starting mappings, by job. */
export type McpSuggestions = Record<'ask' | 'image' | 'model3d', { best: string; calls: Record<string, McpCall> }>

export interface Entry {
  id: string
  driver: Driver
  name: string
  enabled: boolean
  /** The preset it was made from. */
  preset?: string
  /** Driver settings (OpenAIConfig, CliConfig, HttpConfig or McpConfig). */
  config: Record<string, unknown>
  models: ModelDef[]
  /** Calls to it that may run at once. */
  concurrency: number
}

/** What a connection can really do. */
export interface Caps {
  json: boolean
  effort: boolean
  maxRefs: number
  mask: boolean
  transparent: boolean
  size: 'exact' | 'aspect' | 'none'
  quality: boolean
  /** Text models can read pictures. */
  vision: boolean
}

export interface TestResult {
  ok: boolean
  detail: string
  /** Model names the connection listed, offered when adding models. */
  available: string[]
  caps: Caps
  /** The kinds of model that passed (left out: all). */
  kinds?: ModelKind[]
  /** The tools of an MCP server. */
  tools?: McpTool[]
  at: number
}

/** A connection as the API returns it: never a secret, only whether one is there. */
export interface EntryView extends Entry {
  key: { set: boolean; fromEnv: boolean }
  /** The last test of the current settings (null: not tested since they changed). */
  test: TestResult | null
  /** What "Test responses" sends against a plan or credits; '': there is nothing to try. */
  testCost: TestCost
  /** Its preset's note (terms, limits). */
  note?: string
  /** What the chat agent may do with each tool (one not here: never). */
  permissions: Record<string, ToolPermission>
}

export interface RoleStatus {
  /** The model that does the role now ('' : none). */
  ref: ModelRef
  ready: boolean
  /** Why not, when not ready. */
  reason: string
}

export type TestCost = '' | 'text' | 'picture' | 'model'

export interface AiState {
  entries: EntryView[]
  /** `button`: a CLI that can be set up with one click. `keyPage`: an API set up by pasting a key from there. */
  presets: { id: string; name: string; driver: Driver; note?: string; button?: string; keyPage?: string }[]
  /** What was assigned. */
  roles: Partial<Record<Role, ModelRef>>
  /** What each role resolves to. */
  status: Record<Role, RoleStatus>
  /** Keys can be saved (an OS keychain is there); without one only environment variables work. */
  keychain: boolean
}
