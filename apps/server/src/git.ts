/** Version history through the git on this computer (docs/save-system.md 3.5).
 *
 * Every command runs in the project folder with the pathspec '.', so a project inside a bigger repository (a game's)
 * only ever touches its own files. Pictures go through Git LFS when it's installed. Saving a version commits the
 * project's text and files; restoring one makes a new commit with the old state, so nothing is lost.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import type { Project } from './project.ts'
import { Project as Projects } from './project.ts'
import { projectPreview } from './preview.ts'
import { PROJECTS_DIR } from './paths.ts'
import { CACHE } from './store.ts'

export interface GitChange {
  path: string
  /** M modified, A added, D deleted, R renamed, ? new. */
  kind: string
  /** The card a board/cards file belongs to, and its name. */
  card?: string
  label?: string
}

export interface GitStatus {
  /** git (and git-lfs) on this computer. */
  git: boolean
  lfs: boolean
  /** The folder is in a repository. */
  enabled: boolean
  /** Root of the repository (may be above the project folder). */
  root: string
  /** The project folder relative to the root ('' when it is the root). */
  prefix: string
  branch: string
  upstream: string
  ahead: number
  behind: number
  /** Changes since the last saved version, in the project folder. */
  changes: GitChange[]
  /** Text files that didn't load (a merge left conflict markers in them). */
  broken: { path: string; why: string }[]
  /** git knows who you are (user.name and user.email), needed to save. */
  identity: boolean
}

export interface GitVersion {
  sha: string
  short: string
  subject: string
  author: string
  time: number
  /** A board picture was kept for it. */
  thumb: boolean
}

const ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' }

function git(cwd: string, args: string[], o: { allowFail?: boolean } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', ['-c', 'core.quotepath=false', ...args], { cwd, env: ENV, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err && !o.allowFail) {
        const e = err as NodeJS.ErrnoException
        reject(new Error(e.code === 'ENOENT' ? 'Git is not installed: get it from git-scm.com' : (String(stderr).trim() || e.message).split('\n').slice(-3).join(' ')))
      } else resolve(String(stdout))
    })
  })
}

let tools: { git: boolean; lfs: boolean; at: number } | null = null
async function hasTools() {
  if (tools && Date.now() - tools.at < 60_000) return tools
  const ok = (args: string[]) => git(process.cwd(), args).then(() => true, () => false)
  tools = { git: await ok(['--version']), lfs: await ok(['lfs', 'version']), at: Date.now() }
  return tools
}

async function rootOf(folder: string) {
  const out = await git(folder, ['rev-parse', '--show-toplevel'], { allowFail: true })
  return out.trim() ? path.resolve(out.trim()) : ''
}

const cardOf = (rel: string) => rel.match(/^board\/cards\/(.+)\.json$/)?.[1]

export async function gitStatus(p: Project): Promise<GitStatus> {
  const t = await hasTools()
  const base: GitStatus = {
    git: t.git, lfs: t.lfs, enabled: false, root: '', prefix: '', branch: '', upstream: '', ahead: 0, behind: 0, changes: [],
    broken: [...p.text.broken].map(([rel, why]) => ({ path: rel, why })), identity: false,
  }
  if (!t.git) return base
  const root = await rootOf(p.folder)
  if (!root) return base
  p.text.flush()
  const [branch, upstream, status, name, email] = await Promise.all([
    git(p.folder, ['symbolic-ref', '--short', '-q', 'HEAD'], { allowFail: true }),
    git(p.folder, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], { allowFail: true }),
    git(p.folder, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.']),
    git(p.folder, ['config', 'user.name'], { allowFail: true }),
    git(p.folder, ['config', 'user.email'], { allowFail: true }),
  ])
  let ahead = 0
  let behind = 0
  if (upstream.trim()) {
    const counts = (await git(p.folder, ['rev-list', '--left-right', '--count', '@{u}...HEAD'], { allowFail: true })).trim().split(/\s+/)
    behind = Number(counts[0]) || 0
    ahead = Number(counts[1]) || 0
  }
  const prefix = path.relative(root, p.folder).replace(/\\/g, '/')
  const changes: GitChange[] = []
  const entries = status.split('\0')
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]
    if (e.length < 4) continue
    const xy = e.slice(0, 2)
    let rel = e.slice(3)
    if (xy[0] === 'R' || xy[0] === 'C') i++ // the old name follows
    rel = prefix && rel.startsWith(`${prefix}/`) ? rel.slice(prefix.length + 1) : rel
    const kind = xy === '??' ? '?' : (xy.trim()[0] ?? 'M')
    const card = cardOf(rel)
    changes.push({ path: rel, kind, ...(card ? { card, label: p.stack(card)?.label || card } : {}) })
  }
  return {
    ...base, enabled: true, root, prefix, branch: branch.trim() || '(detached)', upstream: upstream.trim(), ahead, behind, changes,
    identity: !!name.trim() && !!email.trim(),
  }
}

/** .gitignore and .gitattributes of the project folder (kept if they're there, our lines added once). */
function writeIgnores(folder: string, lfs: boolean) {
  const add = (file: string, lines: string[]) => {
    const full = path.join(folder, file)
    const cur = fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : ''
    const have = new Set(cur.split(/\r?\n/).map((l) => l.trim()))
    const missing = lines.filter((l) => l.startsWith('#') ? !cur.includes(l) : !have.has(l))
    if (missing.length) fs.writeFileSync(full, (cur && !cur.endsWith('\n') ? cur + '\n' : cur) + missing.join('\n') + '\n')
  }
  add('.gitignore', ['# Artex: this computer\'s cache (rebuilt from the project files)', `${CACHE}/`, '*.tmp'])
  if (lfs) {
    // Media of animation, video and 3D model cards too (docs/card-system.md §1.2).
    const big = ['images/**/*.png', 'images/**/*.jpg', 'images/**/*.jpeg', 'images/**/*.webp', 'images/**/*.gif', 'images/**/*.mp4', 'images/**/*.webm', 'images/**/*.glb', 'paint/**/*.png', 'cover.webp']
    add('.gitattributes', ['# Artex: pictures in Git LFS, the board as text', ...big.map((g) => `${g} filter=lfs diff=lfs merge=lfs -text`), 'board/** text eol=lf', 'project.artex text eol=lf'])
  } else add('.gitattributes', ['# Artex: the board as text', 'board/** text eol=lf', 'project.artex text eol=lf'])
}

/** Turn history on: a repository for the folder (or the one it's already in), LFS for pictures, a first version. */
export async function enableHistory(p: Project) {
  const t = await hasTools()
  if (!t.git) throw new Error('Git is not installed: get it from git-scm.com, then try again')
  p.text.flush()
  let root = await rootOf(p.folder)
  if (!root) {
    await git(p.folder, ['init', '-b', 'main'])
    root = p.folder
  }
  if (t.lfs) await git(p.folder, ['lfs', 'install', '--local'])
  writeIgnores(p.folder, t.lfs)
  await commitAll(p, 'Start history')
  return gitStatus(p)
}

async function commitAll(p: Project, message: string) {
  p.text.flush()
  await git(p.folder, ['add', '-A', '--', '.'])
  const staged = await git(p.folder, ['diff', '--cached', '--name-only', '--', '.'])
  if (!staged.trim()) return ''
  await git(p.folder, ['commit', '-q', '-m', message, '--', '.'])
  const sha = (await git(p.folder, ['rev-parse', 'HEAD'])).trim()
  void keepThumb(p, sha)
  return sha
}

/** Save a version (a commit of the project folder). */
export async function saveVersion(p: Project, message: string) {
  const msg = message.trim() || `Version of ${new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}`
  const sha = await commitAll(p, msg)
  if (!sha) throw new Error('Nothing changed since the last version')
  return { sha }
}

/** The board picture of a saved version, kept in the cache by commit. */
async function keepThumb(p: Project, sha: string) {
  try {
    const file = await projectPreview(p)
    if (!file) return
    const dir = p.cache('history')
    fs.mkdirSync(dir, { recursive: true })
    fs.copyFileSync(file, path.join(dir, `${sha}.webp`))
  } catch (e) {
    console.log(`[git] ${p.id}: no picture for ${sha.slice(0, 7)}: ${(e as Error).message}`)
  }
}

export const thumbFile = (p: Project, sha: string) => (/^[0-9a-f]{40}$/.test(sha) ? p.cache(`history/${sha}.webp`) : '')

/** Saved versions, newest first (only those touching one card when `card` is given). */
export async function versions(p: Project, o: { card?: string; limit?: number } = {}): Promise<GitVersion[]> {
  if (!(await rootOf(p.folder))) return []
  const spec = o.card ? [`board/cards/${o.card}.json`] : ['.']
  const out = await git(p.folder, ['log', `-n${o.limit ?? 200}`, '--format=%H%x1f%an%x1f%at%x1f%s%x1e', '--', ...spec], { allowFail: true })
  return out
    .split('\x1e')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [sha, author, at, subject] = r.split('\x1f')
      return { sha, short: sha.slice(0, 7), subject, author, time: Number(at) * 1000, thumb: fs.existsSync(thumbFile(p, sha)) }
    })
}

const checkSha = (sha: string) => {
  if (!/^[0-9a-f]{7,40}$/.test(sha)) throw new Error('Not a version')
}

async function subjectOf(p: Project, sha: string) {
  return (await git(p.folder, ['log', '-1', '--format=%s', sha])).trim()
}

/**
 * Bring the project (or one card) back to a saved version, as a new version. Changes not saved yet are saved first
 * (`changes: 'save'`) or dropped ('discard').
 */
export async function restoreVersion(p: Project, o: { sha: string; card?: string; changes?: 'save' | 'discard' }) {
  checkSha(o.sha)
  const st = await gitStatus(p)
  if (!st.enabled) throw new Error('Version history is off for this project')
  if (st.changes.length) {
    if (o.changes === 'save') await commitAll(p, 'Changes before a restore')
    else if (o.changes !== 'discard') throw new Error('There are changes not saved as a version yet')
  }
  const subject = await subjectOf(p, o.sha)
  const when = new Date(Number((await git(p.folder, ['log', '-1', '--format=%at', o.sha])).trim()) * 1000)
    .toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
  // "Restore to "Rename the barrel" (18 Oct 2026, 22:19)"; a restore of a restore is named by its date only.
  const target = /^Restore /.test(subject) ? `the version of ${when}` : `"${subject}" (${when})`
  if (o.card) {
    const rel = `board/cards/${o.card}.json`
    const old = await git(p.folder, ['show', `${o.sha}:./${rel}`], { allowFail: true })
    if (!old) throw new Error("That card isn't in that version")
    await git(p.folder, ['restore', `--source=${o.sha}`, '--staged', '--worktree', '--', rel])
    // Its pictures come back too if they've been deleted since.
    const need = new Set<string>()
    const card = JSON.parse(old) as { label?: string; versions?: { file?: string; params?: Record<string, unknown>; paint?: { file?: string }[] }[] }
    for (const v of card.versions ?? []) {
      for (const f of [v.file, ...Object.values(v.params ?? {}), ...(v.paint ?? []).map((l) => l.file)]) {
        if (typeof f === 'string' && /^(images|paint)\//.test(f) && !fs.existsSync(path.join(p.folder, f))) need.add(f)
      }
    }
    if (need.size) await git(p.folder, ['restore', `--source=${o.sha}`, '--staged', '--worktree', '--', ...need])
    // With changes discarded, the rest of the board goes back to the last version too.
    if (o.changes === 'discard') await discardOthers(p, rel)
    p.text.check()
    await commitAll(p, `Restore ${card.label || o.card} to ${target}`)
  } else {
    if (o.changes === 'discard') await discardOthers(p)
    await git(p.folder, ['restore', `--source=${o.sha}`, '--staged', '--worktree', '--', '.'])
    p.text.check()
    await commitAll(p, `Restore to ${target}`)
  }
  return gitStatus(p)
}

/** Put the project folder back to the last saved version (except `keep`). */
async function discardOthers(p: Project, keep?: string) {
  await git(p.folder, ['restore', '--source=HEAD', '--staged', '--worktree', '--', '.', ...(keep ? [`:!${keep}`] : [])])
  // New files not saved yet: only the project's own kinds (never anything else someone put in the folder).
  const extra = await git(p.folder, ['ls-files', '--others', '--exclude-standard', '-z', '--', 'board', 'images', 'paint'])
  for (const rel of extra.split('\0').filter(Boolean)) if (rel !== keep) fs.rmSync(path.join(p.folder, rel), { force: true })
}

/** A saved version as a separate project in the library, to look at without restoring. */
export async function openVersionCopy(p: Project, sha: string) {
  checkSha(sha)
  const root = await rootOf(p.folder)
  if (!root) throw new Error('Version history is off for this project')
  const prefix = path.relative(root, p.folder).replace(/\\/g, '/')
  const tmp = path.join(PROJECTS_DIR, `.version-${randomBytes(4).toString('hex')}`)
  fs.mkdirSync(tmp, { recursive: true })
  try {
    // Written through git's filters (LFS pictures come out as pictures), into a work tree of its own.
    const files = (await git(p.folder, ['ls-tree', '-r', '-z', '--name-only', sha, '--', '.'])).split('\0').filter(Boolean)
    if (!files.length) throw new Error('That version has no files')
    await git(root, ['--work-tree', tmp, 'restore', `--source=${sha}`, '--worktree', '--', prefix ? `${prefix}/` : '.'])
    const from = prefix ? path.join(tmp, prefix) : tmp
    const subject = await subjectOf(p, sha)
    const base = `${p.id}-${sha.slice(0, 7)}`
    let dest = path.join(PROJECTS_DIR, base)
    for (let n = 2; fs.existsSync(dest); n++) dest = path.join(PROJECTS_DIR, `${base}-${n}`)
    fs.renameSync(from, dest)
    for (const f of ['.gitignore', '.gitattributes']) fs.rmSync(path.join(dest, f), { force: true })
    const r = Projects.openFolder(dest)
    const copy = Projects.get(r.id)
    copy.rename(`${p.name} @ ${subject.slice(0, 40)}`)
    copy.touch()
    return { id: r.id }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}
