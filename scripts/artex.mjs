#!/usr/bin/env node
// Artex from the command line, for agents and scripts: it talks to the running Artex (127.0.0.1:5360), so what it adds
// shows up on the open board. No dependencies. `pnpm shortcut` puts it on PATH as `artex` (install-shortcut.ps1).
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'

const HELP = `Usage: artex <command>

  projects                      list projects
  new <name>                    make a project
  add <project> <file...>       add images (png, jpg, webp, gif), one card each, named after the file
  cards <project> [--final]     list cards with their picture files; --final: only the ones marked final
  mcp add <file.json | ->       add MCP servers ({"mcpServers": …}), turned off for you to check in Artex

  <project> is a project's id or name. --json prints JSON.
  Artex has to be open. ASSET_STUDIO_PORT changes the port (5360).`

const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' }
const base = `http://127.0.0.1:${Number(process.env.ASSET_STUDIO_PORT) || 5360}`

async function api(route, body) {
  let res
  try {
    res = await fetch(base + route, body && { method: 'POST', headers: { 'content-type': 'application/json', 'x-studio': '1' }, body: JSON.stringify(body) })
  } catch {
    throw new Error(`Artex isn't running (nothing answers at ${base}). Open Artex, then try again.`)
  }
  const data = await res.json().catch(() => null)
  if (!res.ok || !data) throw new Error(data?.error ?? `${route} failed: ${res.status}`)
  return data
}

async function findProject(ref) {
  if (!ref) throw new Error('Which project? See: artex projects')
  const { projects } = await api('/api/projects')
  const byId = projects.find((p) => p.id === ref)
  const found = byId ? [byId] : projects.filter((p) => p.name.toLowerCase() === ref.toLowerCase())
  if (!found.length) throw new Error(`No project "${ref}". See: artex projects, or make it: artex new "${ref}"`)
  if (found.length > 1) throw new Error(`Several projects are called "${ref}": use an id (${found.map((p) => p.id).join(', ')})`)
  if (found[0].missing) throw new Error(`The folder of "${ref}" is missing: ${found[0].folder}`)
  return found[0]
}

const commands = {
  async projects() {
    const { projects } = await api('/api/projects')
    const out = projects.map((p) => ({ id: p.id, name: p.name, cards: p.assets, folder: p.folder, ...(p.missing ? { missing: true } : {}) }))
    return [out, out.map((p) => `${p.id}\t${p.name}\t${p.missing ? 'folder missing' : `${p.cards} cards`}`)]
  },

  async new([name]) {
    if (!name?.trim()) throw new Error('Give the project a name: artex new <name>')
    const out = await api('/api/projects', { name })
    return [out, [out.id]]
  },

  async add([ref, ...files]) {
    if (!files.length) throw new Error('Which files? artex add <project> <file...>')
    // Every file is read and checked before any is sent, so a bad path adds nothing.
    const payload = files.map((file) => {
      const type = TYPES[path.extname(file).toLowerCase()]
      if (!type) throw new Error(`Not an image Artex takes here: ${file}`)
      return { name: path.basename(file), data: `data:${type};base64,${fs.readFileSync(file).toString('base64')}` }
    })
    const project = await findProject(ref)
    const { ids } = await api(`/api/p/${project.id}/images`, { files: payload })
    return [{ project: project.id, cards: ids }, [`Added ${ids.length} to ${project.name}: ${ids.join(' ')}`]]
  },

  async mcp([sub, file]) {
    if (sub !== 'add' || !file) throw new Error('Use: artex mcp add <file.json> (- reads it from standard input)')
    const { ids } = await api('/api/ai/mcp/paste', { json: fs.readFileSync(file === '-' ? 0 : file, 'utf8') })
    return [{ ids }, [`Added, turned off: ${ids.join(', ')}. Check and turn it on in Artex: Settings > AI providers.`]]
  },

  async cards([ref], flags) {
    const project = await findProject(ref)
    const { stacks } = await api(`/api/p/${project.id}/board`)
    const out = stacks
      .filter((s) => s.image?.file && (!flags.final || s.final))
      .map((s) => ({ id: s.id, label: s.label, kind: s.kind, final: s.final, rating: s.rating, tags: s.tags, file: path.join(project.folder, s.image.file) }))
    return [out, out.map((c) => `${c.id}\t${c.final ? 'final' : '-'}\t${c.label}\t${c.file}`)]
  },
}

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { json: { type: 'boolean' }, final: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } })
  const [command, ...rest] = positionals
  if (values.help || !command) console.log(HELP)
  else {
    if (!Object.hasOwn(commands, command)) throw new Error(`Unknown command "${command}"\n\n${HELP}`)
    const [data, lines] = await commands[command](rest, values)
    console.log(values.json ? JSON.stringify(data, null, 2) : lines.join('\n'))
  }
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
}
