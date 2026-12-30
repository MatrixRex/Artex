/** Connections Artex knows how to set up. They are ordinary entries once added: edit or delete them freely. */
import type { CliConfig, Entry, HttpConfig } from '@studio/core'

/** A vendor's own install script, saved to a file and run. {script} is that file. */
export interface Installer {
  script: string
  run: string[]
  env?: Record<string, string>
}

export interface Preset extends Entry {
  /** Shown with the connection. */
  note?: string
  /** The one-click button of a CLI. */
  button?: string
  /** Where to make an API key: set up by pasting one. */
  keyPage?: string
  install?: { page: string; win32?: Installer; posix?: Installer }
  /** The command to sign in from a terminal, where Artex can't. */
  manual?: string
}

const own = (id: string, name: string, models: Entry['models'], config: CliConfig, note: string, extra: Pick<Preset, 'button' | 'install' | 'manual'> = {}): Preset => ({
  id, driver: 'cli', name, preset: id, enabled: false, config: config as unknown as Record<string, unknown>, models, concurrency: 2, note, ...extra,
})

const POWERSHELL = ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', '{script}']
const installer = (page: string, script: string, posix = 'bash', env?: Record<string, string>): Preset['install'] => ({
  page,
  win32: { script: `${script}.ps1`, run: POWERSHELL, env },
  posix: { script: `${script}.sh`, run: [posix, '{script}'], env },
})
const LOCAL_BIN = '{home}/.local/bin'

const web = (id: string, name: string, models: Entry['models'], config: HttpConfig, note: string, keyPage: string): Preset => ({
  id, driver: 'http', name, preset: id, enabled: false, config: config as unknown as Record<string, unknown>, models, concurrency: 4, note, keyPage,
})

const TEXT = { id: 'default', kind: 'text' as const }

const meshyJob = {
  job: ['id', 'result'],
  poll: { path: 'openapi/v2/tasks/{job}', status: 'status', done: ['SUCCEEDED'], failed: ['FAILED', 'CANCELED', 'EXPIRED'], progress: 'progress', error: 'task_error.message', intervalMs: 3000 },
  output: [{ path: 'output.model_urls.glb', as: 'url' as const }],
}
const meshyShape = { should_texture: false, target_formats: ['glb'], ai_model: '{model}', target_polycount: '{polycount}', should_remesh: { $if: 'polycount', value: true } }

const geminiCall = (extra: Record<string, unknown>) => ({
  path: 'interactions',
  usage: 'usage',
  body: {
    model: '{model}',
    store: false,
    input: [{ type: 'text', text: '{prompt}' }, { each: 'images', value: { type: 'image', mime_type: '{mime}', data: '{base64}' } }],
    ...extra,
  },
})

// Codex: its own sign-in; the user's config.toml is not loaded, and everything that runs commands or reaches out is off.
const codexArgs = (extra: string[]): CliConfig['ask'] & object => ({
  args: [
    'exec', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '--json', '--color', 'never',
    ...['shell_tool', 'unified_exec', 'apps', 'plugins', 'hooks', 'browser_use', 'browser_use_external', 'in_app_browser', 'computer_use', ...extra].flatMap((f) => ['--disable', f]),
    '--no-subagents', '--web-search', 'disabled', '--no-read-memories',
    { if: 'model', args: ['--model', '{model}'] },
    { if: 'effort', args: ['--effort', '{effort}'] },
    { if: 'schema', args: ['--output-schema', '{schemaFile}'] },
    // Last: --image takes every value after it. With no prompt argument, the prompt is read from stdin.
    { each: 'images', args: ['--image', '{image}'] },
  ],
  stdin: '{prompt}',
  output: [{ from: 'jsonl', match: { type: 'item.completed', 'item.type': 'agent_message' }, path: 'item.text' }],
  error: [{ from: 'jsonl', match: { type: 'turn.failed' }, path: 'error.message' }],
  usage: { from: 'jsonl', match: { type: 'turn.completed' }, path: 'usage' },
  refs: 8,
})

export const AI_PRESETS: Preset[] = [
  {
    id: 'openai',
    driver: 'openai',
    name: 'OpenAI',
    preset: 'openai',
    keyPage: 'https://platform.openai.com/api-keys',
    enabled: false,
    config: { baseUrl: 'https://api.openai.com/v1' },
    models: [
      { id: 'gpt-6.1-sol', kind: 'text' },
      { id: 'gpt-image-2.6', kind: 'image' },
      { id: 'gpt-image-2.5', kind: 'image' },
    ],
    concurrency: 16,
  },
  web(
    'anthropic',
    'Anthropic API',
    [{ id: 'claude-opus-5-6', kind: 'text' }, { id: 'claude-sonnet-5-6', kind: 'text' }, { id: 'claude-haiku-5-5', kind: 'text' }],
    {
      baseUrl: 'https://api.anthropic.com/v1',
      auth: { header: 'x-api-key', value: '{key}' },
      headers: { 'anthropic-version': '2026-10-21' },
      models: { path: 'models?limit=1000', list: 'data', id: 'id' },
      ask: [
        {
          path: 'messages',
          usage: 'usage',
          body: {
            model: '{model}',
            max_tokens: 16000,
            output_config: { effort: '{effort}', format: { $if: 'schema', value: { type: 'json_schema', schema: '{schema}' } } },
            messages: [
              {
                role: 'user',
                content: [{ each: 'images', value: { type: 'image', source: { type: 'base64', media_type: '{mime}', data: '{base64}' } } }, { type: 'text', text: '{prompt}' }],
              },
            ],
          },
          output: [{ path: 'content[type=text].text', join: true }],
        },
      ],
      refs: 8,
    },
    'Calls are billed to your Anthropic account. It makes no pictures.',
    'https://platform.claude.com/settings/keys',
  ),
  web(
    'gemini',
    'Gemini API',
    [{ id: 'gemini-3.8-flash', kind: 'text' }, { id: 'gemini-nano-banana-3', kind: 'image' }],
    {
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      auth: { header: 'x-goog-api-key', value: '{key}' },
      headers: { 'Api-Revision': '2026-05-20' },
      models: { path: 'models?pageSize=1000', list: 'models', id: 'name', strip: 'models/' },
      ask: [
        {
          ...geminiCall({
            generation_config: { thinking_level: '{effort}' },
            response_format: { $if: 'schema', value: { type: 'text', mime_type: 'application/json', schema: '{schema}' } },
          }),
          output: [{ path: 'steps[type=model_output].content[type=text].text', join: true }],
        },
      ],
      image: [
        {
          ...geminiCall({ response_format: { type: 'image', mime_type: 'image/png', aspect_ratio: '{aspect}' } }),
          output: [{ path: 'steps[type=model_output].content[type=image].data', as: 'base64' }],
        },
      ],
      refs: 8,
      aspects: ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'],
    },
    'Calls are billed to your Google AI account.',
    'https://aistudio.google.com/apikey',
  ),
  web(
    'meshy',
    'Meshy',
    [{ id: 'latest', kind: 'model3d' }],
    {
      baseUrl: 'https://api.meshy.ai',
      keyEnv: 'MESHY_API_KEY',
      check: { path: 'openapi/v1/balance' },
      model3d: [
        { path: 'openapi/v2/text-to-3d', maxImages: 0, body: { prompt: '{prompt}', ...meshyShape }, ...meshyJob },
        { path: 'openapi/v2/image-to-3d', minImages: 1, maxImages: 1, body: { image_url: '{dataUrl}', ...meshyShape }, ...meshyJob },
        { path: 'openapi/v2/multi-image-to-3d', minImages: 2, body: { image_urls: [{ each: 'images', value: '{dataUrl}' }], ...meshyShape }, ...meshyJob },
      ],
      refs: 4,
    },
    'Each model uses Meshy credits. Models are solid (untextured).',
    'https://www.meshy.ai/settings/api',
  ),
  own(
    'codex',
    'Codex CLI',
    [TEXT, { id: 'default', kind: 'image' }],
    {
      command: 'codex',
      ask: codexArgs(['image_generation']),
      image: {
        ...codexArgs([]),
        stdin: 'Make exactly one picture with your image generation tool, following the request below. Attached pictures are its references. Do nothing else and do not ask questions.\n\n{prompt}',
        session: { from: 'jsonl', match: { type: 'thread.started' }, path: 'thread_id' },
        output: [
          { from: 'files', dir: '{env.CODEX_HOME}/generated_images/{session}' },
          { from: 'files', dir: '{home}/.codex/generated_images/{session}' },
        ],
      },
      passEnv: ['CODEX_HOME'],
      folders: ['{env.LOCALAPPDATA}/Programs/OpenAI/Codex/bin', LOCAL_BIN],
      // `codex login` drops the sign-in it has before it starts: only a clear "Not logged in" may lead there.
      signIn: { args: ['login', 'status'], ok: 'logged in|api key configured', no: 'not logged in', account: 'Logged in using ([^\\r\\n]+)' },
      login: [
        { name: 'In the browser', args: ['login'], opens: true, url: 'https://auth\\.openai\\.com/\\S+' },
        { name: 'With a code (another device)', args: ['login', '--device-auth'], url: 'https://auth\\.openai\\.com/\\S+', code: 'one-time code[^\\n]*\\n\\s*([A-Z0-9]+-[A-Z0-9]+)' },
      ],
      logout: { args: ['logout'] },
      models: { args: ['debug', 'models', '--bundled'], path: 'models', id: 'slug', where: { visibility: 'list' } },
    },
    'Uses your own Codex sign-in; your config.toml is not loaded. Calls count against your plan or API account, and the provider’s terms apply.',
    { button: 'Sign in with ChatGPT', install: installer('https://developers.openai.com/codex/cli', 'https://chatgpt.com/codex/install', 'sh', { CODEX_NON_INTERACTIVE: '1' }) },
  ),
  own(
    'claude',
    'Claude Code',
    [TEXT],
    {
      command: 'claude',
      ask: {
        args: [
          '--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
          '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--permission-prompts', 'none', '--disable-slash-commands', '--no-session-persistence',
          { if: 'model', args: ['--model', '{model}'] },
          { if: 'effort', args: ['--effort', '{effort}'] },
          { if: 'schema', args: ['--json-schema', '{schema}'] },
        ],
        stdin: {
          json: {
            type: 'user',
            message: {
              role: 'user',
              content: [{ type: 'text', text: '{prompt}' }, { each: 'images', value: { type: 'image', source: { type: 'base64', media_type: '{mime}', data: '{base64}' } } }],
            },
          },
        },
        output: [
          { from: 'jsonl', match: { type: 'result' }, path: 'structured_output' },
          { from: 'jsonl', match: { type: 'result' }, path: 'result' },
        ],
        error: [{ from: 'jsonl', match: { type: 'result', is_error: 'true' }, path: 'result' }],
        usage: { from: 'jsonl', match: { type: 'result' }, path: 'usage' },
        refs: 8,
      },
      passEnv: ['CLAUDE_CONFIG_DIR'],
      folders: [LOCAL_BIN],
      signIn: { args: ['auth', 'status'], ok: '"loggedIn":\\s*true', no: '"loggedIn":\\s*false', account: '"email":\\s*"([^"]+)"' },
      login: [
        { name: 'Claude subscription', args: ['auth', 'login', '--claudeai'], opens: true, paste: true, url: 'https://(?:[\\w-]+\\.)*(?:claude\\.ai|claude\\.com|anthropic\\.com)/\\S+' },
        { name: 'Anthropic Console (API billing)', args: ['auth', 'login', '--console'], opens: true, paste: true, url: 'https://(?:[\\w-]+\\.)*(?:claude\\.ai|claude\\.com|anthropic\\.com)/\\S+' },
      ],
      logout: { args: ['auth', 'logout'] },
    },
    'Uses your own Claude Code sign-in. Anthropic’s terms apply to your account, and calls count against its plan limits.',
    { button: 'Sign in to Claude Code', install: installer('https://code.claude.com/docs/en/setup', 'https://claude.ai/install') },
  ),
  own(
    'antigravity',
    'Antigravity CLI',
    [TEXT],
    {
      command: 'agy',
      ask: {
        args: [
          '--mode', 'plan', '--sandbox', '--disable-slash-commands', '--no-server', '--output-format', 'text',
          { if: 'model', args: ['--model', '{model}'] },
          { if: 'effort', args: ['--effort', '{effort}'] },
          { if: 'schema', args: ['--json-schema', '{schema}'] },
          { if: 'images', args: ['--add-dir', '{workDir}'] },
          '-p', '{prompt}\n\nAttached picture files (open and look at each one; empty: none):\n{images}',
        ],
        output: [{ from: 'stdout' }],
        refs: 8,
      },
      folders: ['{env.LOCALAPPDATA}/agy/bin', LOCAL_BIN],
      signIn: { args: ['login', '--status'], account: 'Signed in as (\\S+)' },
      login: [
        { name: 'In the browser', args: ['login'], opens: true, paste: true, url: 'https://accounts\\.google\\.com/\\S+' },
        { name: 'With a pasted code', args: ['login', '--no-browser'], paste: true, url: 'https://accounts\\.google\\.com/\\S+' },
      ],
      logout: { args: ['logout'] },
      models: { args: ['models'], pattern: '^([\\w.-]+)\\t' },
    },
    'Uses your own Antigravity sign-in; Google’s terms apply to your account. It has no switch that turns its tools off: it runs in plan mode, sandboxed, in an empty folder. Prompts go on the command line, so very long ones fail on Windows.',
    { button: 'Sign in to Antigravity', install: installer('https://antigravity.google/docs/cli-getting-started', 'https://antigravity.google/cli/install') },
  ),
  own(
    'opencode',
    'OpenCode',
    [TEXT],
    {
      command: 'opencode',
      ask: {
        args: [
          'run', '--standalone', '--archived', '--format', 'default',
          { if: 'model', args: ['--model', '{model}'] },
          { each: 'images', args: ['--file', '{image}'] },
        ],
        stdin: '{prompt}',
        files: { 'opencode.json': '{"$schema":"https://opencode.ai/config.json","permission":{"*":"deny"}}' },
        env: { OPENCODE_CONFIG_CONTENT: '{"permission":{"*":"deny"}}' },
        output: [{ from: 'stdout' }],
        refs: 8,
      },
      folders: ['{home}/.opencode/bin', LOCAL_BIN],
      signIn: { args: ['auth', 'list'], ok: 'stored|api|oauth|env' },
      models: { args: ['models', '--standalone'], pattern: '^([\\w.-]+/\\S+)$' },
    },
    'Uses the providers OpenCode is signed in to; their terms apply. It has no switch that turns its tools off: Artex denies permissions through its settings and runs it in an empty folder.',
    // Its sign-in asks which provider in a terminal menu, so that step stays there.
    { button: 'Connect OpenCode', manual: 'opencode auth login', install: { page: 'https://opencode.ai/docs/' } },
  ),
]
