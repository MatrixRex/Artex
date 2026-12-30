// Starts a release: bumps the version, commits "Artex x.y.z", tags vx.y.z and pushes both. The tag starts the GitHub
// workflow (.github/workflows/release.yml), which builds the Windows and Mac installers and publishes them as a release
// of this repository, where installed apps find them. Nothing is built here.
//
//   pnpm release           next patch version (1.2.3 -> 1.2.4)
//   pnpm release minor     1.2.3 -> 1.3.0
//   pnpm release major     1.2.3 -> 2.0.0
//   --required             installed apps older than this version update before they start (min-version.json)
//   --no-push              commit and tag only (push later with: git push origin HEAD vx.y.z)
//
// The version is written to every package.json and the server's VERSION. The notes are what RELEASE_NOTES.md has under
// "## Next", which becomes "## x.y.z (date)" with a fresh empty Next above it; the workflow publishes that section.
// Typecheck and lint:ui run first, so a tag that cannot build is not pushed.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const run = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
const git = (...args) => run(...args).trim()
const step = (s) => console.log(`- ${s}`)

const args = process.argv.slice(2)
const flags = args.filter((a) => a.startsWith('--'))
for (const f of flags) if (!['--required', '--no-push'].includes(f)) throw new Error(`Unknown option ${f}`)
const kind = args.find((a) => !a.startsWith('--')) ?? 'patch'
if (!['patch', 'minor', 'major'].includes(kind)) throw new Error(`Unknown bump "${kind}": patch, minor or major`)

// Uncommitted work (other than Claude's own settings) would not be in the release its version names.
const dirty = run('status', '--porcelain').split('\n').filter((l) => l && !l.slice(3).startsWith('.claude/'))
if (dirty.length) throw new Error(`Commit or stash these first:\n${dirty.join('\n')}`)
if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main') throw new Error('Release from main')

const notesFile = path.join(root, 'RELEASE_NOTES.md')
const notes = fs.readFileSync(notesFile, 'utf8').replace(/\r\n/g, '\n')
const next = notes.match(/^## Next\n([\s\S]*?)(?=^## |(?![\s\S]))/m)
const written = next?.[1].replace(/<!--[\s\S]*?-->/g, '').trim()
if (!written) throw new Error('Write what changed under "## Next" in RELEASE_NOTES.md (and commit it) first')

step('typecheck and lint:ui')
execSync('pnpm typecheck', { cwd: root, stdio: 'inherit' })
execSync('pnpm --filter @studio/web lint:ui', { cwd: root, stdio: 'inherit' })

const versionFiles = ['package.json', 'apps/server/package.json', 'apps/web/package.json', 'packages/core/package.json', 'apps/desktop/package.json']
const current = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
const [ma, mi, pa] = current.split('.').map(Number)
const version = kind === 'major' ? `${ma + 1}.0.0` : kind === 'minor' ? `${ma}.${mi + 1}.0` : `${ma}.${mi}.${pa + 1}`
if (git('tag', '--list', `v${version}`)) throw new Error(`v${version} is already tagged`)
for (const f of versionFiles) {
  const file = path.join(root, f)
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/"version": "[^"]+"/, `"version": "${version}"`))
}
const http = path.join(root, 'apps', 'server', 'src', 'http.ts')
fs.writeFileSync(http, fs.readFileSync(http, 'utf8').replace(/export const VERSION = '[^']+'/, `export const VERSION = '${version}'`))
const empty = `## Next\n\n<!-- What's new or fixed, for users. This comment is left out of the release. -->\n\n`
const section = `## ${version} (${new Date().toISOString().slice(0, 10)})\n\n${written}\n\n`
fs.writeFileSync(notesFile, notes.slice(0, next.index) + empty + section + notes.slice(next.index + next[0].length).replace(/^\n+/, ''))
git('add', ...versionFiles, 'apps/server/src/http.ts', 'RELEASE_NOTES.md')
git('commit', '-q', '-m', `Artex ${version}`)
// The workflow reads "required" from the tag's message.
const required = flags.includes('--required')
git('tag', '-a', `v${version}`, '-m', `Artex ${version}${required ? ', required' : ''}`)
console.log(`Artex ${version} (was ${current})${required ? ', required' : ''}: committed and tagged v${version}`)

if (flags.includes('--no-push')) {
  console.log(`Not pushed. To release: git push origin HEAD v${version}`)
} else {
  step('push')
  execFileSync('git', ['push', 'origin', 'HEAD', `v${version}`], { cwd: root, stdio: 'inherit' })
  console.log(`Pushed. GitHub builds and publishes it (about 10-15 minutes): https://github.com/MatrixRex/Artex/actions`)
}
