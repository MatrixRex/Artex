/** library.db: global settings, the persistent job queue and where each project is (shared by all projects). */
import fs from 'node:fs'
import path from 'node:path'
import { BUILTIN_PRESETS, DEFAULT_GLOBAL_SETTINGS, GLOBAL_SETTING_KEYS, prompts, type GlobalSettings, type Preset } from '@studio/core'
import { json, openDb } from './db.ts'
import { HOME, PROJECTS_DIR } from './paths.ts'
import { AI_PRESETS } from './ai/presets.ts'
import { getSecret, setSecret } from './ai/secrets.ts'

const MIGRATIONS = [
  `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE batches (
     id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, title TEXT NOT NULL,
     message TEXT NOT NULL DEFAULT '', needs_you INTEGER NOT NULL DEFAULT 1, created REAL NOT NULL);
   CREATE TABLE jobs (
     id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, batch INTEGER NOT NULL REFERENCES batches(id),
     type TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued',
     attempts INTEGER NOT NULL DEFAULT 0, not_before REAL NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '',
     created REAL NOT NULL, started REAL, finished REAL);
   CREATE INDEX jobs_status ON jobs(status, not_before, id);
   CREATE INDEX jobs_batch ON jobs(batch);`,
  `CREATE TABLE presets (
     id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}',
     builtin INTEGER NOT NULL DEFAULT 0, sort REAL NOT NULL DEFAULT 0, updated REAL NOT NULL);
   CREATE TABLE usage (
     day TEXT PRIMARY KEY, images INTEGER NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0,
     input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0);`,
  // Where each project is (project.ts): projects can live in any folder; the library's projects/ is the default.
  `CREATE TABLE projects (id TEXT PRIMARY KEY, folder TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', opened REAL NOT NULL DEFAULT 0);`,
  // The recipe run a batch belongs to (0: a run of its own); the Runs list shows the run, not its batches.
  `ALTER TABLE batches ADD COLUMN run INTEGER NOT NULL DEFAULT 0;`,
  // AI connections and their test results (ai/registry.ts); the two fixed model settings give way to roles.
  `CREATE TABLE ai_entries (id TEXT PRIMARY KEY, data TEXT NOT NULL, sort REAL NOT NULL DEFAULT 0, updated REAL NOT NULL);
   CREATE TABLE ai_tests (
     entry TEXT NOT NULL REFERENCES ai_entries(id) ON DELETE CASCADE, model TEXT NOT NULL DEFAULT '',
     data TEXT NOT NULL, tested REAL NOT NULL, PRIMARY KEY (entry, model));
   DELETE FROM settings WHERE key IN ('chat_model', 'image_model');
   ${AI_PRESETS.filter((p) => p.driver === 'openai').map((p, i) => `INSERT INTO ai_entries (id, data, sort, updated) VALUES ('${p.id}', '${JSON.stringify(p).replaceAll("'", "''")}', ${i}, 0);`).join('\n')}`,
  // Remote jobs of paid calls, chat tool permissions and calls (ai/), and the Meshy connection in place of the
  // built-in Meshy code (off until it is tested).
  `CREATE TABLE ai_remote_jobs (job INTEGER NOT NULL, slot TEXT NOT NULL, remote TEXT NOT NULL, PRIMARY KEY (job, slot));
   CREATE TABLE ai_tool_permissions (entry TEXT NOT NULL, tool TEXT NOT NULL, permission TEXT NOT NULL, PRIMARY KEY (entry, tool));
   CREATE TABLE ai_tool_calls (id TEXT PRIMARY KEY, project TEXT NOT NULL, chat TEXT NOT NULL, run TEXT NOT NULL,
     entry TEXT NOT NULL, tool TEXT NOT NULL, args TEXT NOT NULL, status TEXT NOT NULL, result TEXT NOT NULL DEFAULT '', created REAL NOT NULL);
   ${AI_PRESETS.filter((p) => p.id === 'meshy').map((p) => `INSERT OR IGNORE INTO ai_entries (id, data, sort, updated) VALUES ('${p.id}', '${JSON.stringify(p).replaceAll("'", "''")}', 1, 0);`).join('\n')}`,
]

fs.mkdirSync(PROJECTS_DIR, { recursive: true })
export const lib = openDb(path.join(HOME, 'library.db'), MIGRATIONS)

// The Meshy key moves from the settings into the secrets; without a keychain it stays put and is tried again.
{
  const old = lib.prepare("SELECT value FROM settings WHERE key = 'meshy_api_key'").get() as { value: string } | undefined
  if (old) {
    try {
      const value = json<string>(old.value, '').trim()
      if (value && !getSecret('meshy/apiKey')) setSecret('meshy/apiKey', value)
      lib.exec("PRAGMA secure_delete = ON; DELETE FROM settings WHERE key = 'meshy_api_key'; PRAGMA wal_checkpoint(TRUNCATE);")
    } catch (e) {
      console.warn(`The saved Meshy key could not be moved to the keychain: ${(e as Error).message}`)
    }
  }
}

export function getSettings(): GlobalSettings {
  const rows = lib.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[]
  const s: Record<string, unknown> = { ...DEFAULT_GLOBAL_SETTINGS }
  for (const r of rows) if ((GLOBAL_SETTING_KEYS as string[]).includes(r.key)) s[r.key] = json(r.value, s[r.key])
  return s as unknown as GlobalSettings
}

// -- presets -----------------------------------------------------------------

// Built-ins are seeded once; after that they are ordinary rows you can edit (Reset restores the original).
{
  const ins = lib.prepare('INSERT OR IGNORE INTO presets (id, kind, name, data, builtin, sort, updated) VALUES (?,?,?,?,1,?,?)')
  BUILTIN_PRESETS.forEach((p, i) => ins.run(p.id, p.kind, p.name, JSON.stringify(presetData(p)), i, Date.now()))
  // Built-in action prompts still equal to a text shipped before move to the current one (edited ones are kept).
  for (const k of Object.keys(prompts.ACTION_TEMPLATES) as prompts.ActionKind[]) {
    const row = lib.prepare('SELECT data FROM presets WHERE id = ?').get(`action-${k}`) as { data: string } | undefined
    if (row && prompts.ACTION_TEMPLATES_OLD[k].includes(json<{ prompt?: string }>(row.data, {}).prompt ?? '')) {
      lib.prepare('UPDATE presets SET data = ?, updated = ? WHERE id = ?').run(JSON.stringify({ prompt: prompts.ACTION_TEMPLATES[k], avoid: '', defaults: {} }), Date.now(), `action-${k}`)
    }
  }
  lib.prepare("UPDATE presets SET name = ? WHERE id = 'action-extract' AND name IN ('Extract (isolate an asset)', 'Extract (draw a box on its own)')").run(prompts.ACTION_NAMES.extract)
  // Redo, Make Solid and the AI check were actions before they were prompt presets (docs/card-cleanup.md step 2).
  lib.prepare("DELETE FROM presets WHERE kind = 'action' AND id IN ('action-refine', 'action-solid', 'action-analyze')").run()
  // Genshin style was a built-in prompt preset: too specific to ship, artists make their own.
  lib.prepare("DELETE FROM presets WHERE id = 'snip-genshin' AND builtin = 1").run()
}

/** A system prompt (Settings): the stored text, or the shipped one when it is empty. */
export function systemPrompt(kind: prompts.ActionKind) {
  return getPresets([`action-${kind}`])[0]?.prompt?.trim() || prompts.ACTION_TEMPLATES[kind]
}

function presetData(p: Partial<Preset>) {
  return {
    prompt: p.prompt ?? '', avoid: p.avoid ?? '', defaults: p.defaults ?? {}, favorite: !!p.favorite, options: p.options ?? {},
    ...(p.kind === 'snippet' && p.mode && p.mode !== 'edit' ? { mode: p.mode } : {}),
  }
}

export function listPresets(): Preset[] {
  return (lib.prepare('SELECT * FROM presets ORDER BY kind, sort, name').all() as { id: string; kind: Preset['kind']; name: string; data: string; builtin: number; sort: number }[]).map(
    (r) => ({ id: r.id, kind: r.kind, name: r.name, builtin: !!r.builtin, sort: r.sort, ...json(r.data, { prompt: '' }) }),
  )
}

export function getPresets(ids: string[]): Preset[] {
  const all = new Map(listPresets().map((p) => [p.id, p]))
  return ids.map((id) => all.get(id)).filter((p): p is Preset => !!p)
}

export function savePreset(p: Partial<Preset> & { kind: Preset['kind']; name: string }): Preset {
  const id = p.id || `${p.kind}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const cur = lib.prepare('SELECT builtin, sort FROM presets WHERE id = ?').get(id) as { builtin: number; sort: number } | undefined
  lib
    .prepare(`INSERT INTO presets (id, kind, name, data, builtin, sort, updated) VALUES (?,?,?,?,?,?,?)
              ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, name=excluded.name, data=excluded.data, sort=excluded.sort, updated=excluded.updated`)
    .run(id, p.kind, p.name.trim() || 'Untitled', JSON.stringify(presetData(p)), cur?.builtin ?? 0, p.sort ?? cur?.sort ?? Date.now() / 1e12, Date.now())
  return listPresets().find((x) => x.id === id)!
}

export function deletePreset(id: string) {
  lib.prepare('DELETE FROM presets WHERE id = ?').run(id)
}

/** Put a built-in preset back to how it shipped. */
export function resetPreset(id: string) {
  const b = BUILTIN_PRESETS.find((p) => p.id === id)
  if (b) savePreset(b)
}

// -- usage -------------------------------------------------------------------

const today = () => new Date().toLocaleDateString('sv') // YYYY-MM-DD, local time

export function recordUsage(u: { images?: number; input_tokens?: number; output_tokens?: number }) {
  lib
    .prepare(`INSERT INTO usage (day, images, calls, input_tokens, output_tokens) VALUES (?,?,1,?,?)
              ON CONFLICT(day) DO UPDATE SET images = images + excluded.images, calls = calls + 1,
              input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens`)
    .run(today(), u.images ?? 0, u.input_tokens ?? 0, u.output_tokens ?? 0)
}

export function usageToday() {
  return (lib.prepare('SELECT images, calls, input_tokens, output_tokens FROM usage WHERE day = ?').get(today()) as
    | { images: number; calls: number; input_tokens: number; output_tokens: number }
    | undefined) ?? { images: 0, calls: 0, input_tokens: 0, output_tokens: 0 }
}

export function setSettings(patch: Partial<GlobalSettings>) {
  const put = lib.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
  for (const [k, v] of Object.entries(patch)) if ((GLOBAL_SETTING_KEYS as string[]).includes(k)) put.run(k, JSON.stringify(v))
}
