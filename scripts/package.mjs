// Builds the Artex installer for the platform it runs on, from the checked-out commit: release/Artex-<version>/ with,
// on Windows, Artex-<version>-Setup.exe, latest.yml and the .blockmap; on a Mac (Apple Silicon), Artex-<version>-arm64.dmg,
// the .zip the updater uses, latest-mac.yml and their .blockmaps. The app is Electron (apps/desktop); it carries the
// built server and interface and the native modules the server leaves outside its bundle (sharp, the vectorizer, the keychain).
//
//   pnpm package           a build of the current version: no bump, no tag (a release is pnpm release, and the
//                          GitHub workflow builds it)
//
// ARTEX_UPDATE_URL is where installed apps look for updates; the release workflow sets it to this repository's releases.
// Without it the build does not update itself, which is right for a local test build. The code has to be committed
// first: a build of uncommitted changes would carry a version that doesn't match any commit.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, execSync } from 'node:child_process'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const mac = process.platform === 'darwin'
if (!mac && process.platform !== 'win32') throw new Error('Artex is packaged on Windows or macOS')
if (mac && process.arch !== 'arm64') throw new Error('The Mac package is for Apple Silicon: make it on an arm64 Mac')
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const desktop = path.join(root, 'apps', 'desktop')
const server = path.join(root, 'apps', 'server')
const step = (s) => console.log(`- ${s}`)
const run = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
const git = (...args) => run(...args).trim()

// Uncommitted work (other than Claude's own settings) would end up in a build its version doesn't describe.
const dirty = run('status', '--porcelain').split('\n').filter((l) => l && !l.slice(3).startsWith('.claude/'))
if (dirty.length) throw new Error(`Commit or stash these first:\n${dirty.join('\n')}`)

if (process.argv.length > 2) throw new Error('pnpm package takes no options: bump and tag with pnpm release')
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
// In the release workflow the tag has to name this version.
const tag = process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME : ''
if (tag && tag !== `v${version}`) throw new Error(`The tag ${tag} does not match the version ${version}`)
console.log(`Artex ${version}`)

step('pnpm build')
execSync('pnpm build', { cwd: root, stdio: 'inherit' })

const out = path.join(root, 'release', `Artex-${version}`)
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'artex-package-'))
// Laid out as resources/artex-app in the installed app.
const app = path.join(work, 'app')
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
fs.mkdirSync(app, { recursive: true })

step('server and interface')
fs.cpSync(path.join(server, 'dist'), path.join(app, 'apps', 'server', 'dist'), { recursive: true })
fs.cpSync(path.join(root, 'apps', 'web', 'dist'), path.join(app, 'apps', 'web', 'dist'), { recursive: true })

// The same versions the server was built against, installed flat (npm, not pnpm's links) for this platform.
const native = ['sharp', '@neplex/vectorizer', '@napi-rs/keyring']
const installed = (m) => JSON.parse(fs.readFileSync(path.join(server, 'node_modules', m, 'package.json'), 'utf8')).version
const dependencies = Object.fromEntries(native.map((m) => [m, installed(m)]))
step(`native modules: ${Object.entries(dependencies).map(([m, v]) => `${m}@${v}`).join(', ')}`)
fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'artex', private: true, dependencies }, null, 2))
execSync(`npm install --omit=dev --no-package-lock --no-audit --no-fund --os=${process.platform} --cpu=${mac ? 'arm64' : 'x64'}`, { cwd: app, stdio: 'inherit' })

const commit = git('rev-parse', '--short', 'HEAD')
// First line: the version; second: what it was built from.
fs.writeFileSync(path.join(app, 'version.txt'), `${version}
${new Date().toISOString().slice(0, 10)} ${commit}
`)

const update = process.env.ARTEX_UPDATE_URL
step(`Electron installer${update ? ` (updates from ${update})` : ' (no ARTEX_UPDATE_URL: this build will not update itself)'}`)
execFileSync(process.execPath, [path.join(desktop, 'node_modules', 'electron-builder', 'cli.js'), '--config', 'electron-builder.cjs', ...(mac ? ['--mac', '--arm64'] : ['--win', '--x64']), '--publish', 'never'], {
  cwd: desktop, stdio: 'inherit', env: { ...process.env, ARTEX_STAGE: app, ARTEX_OUT: out },
})
fs.rmSync(work, { recursive: true, force: true })
for (const d of ['win-unpacked', 'mac-arm64']) fs.rmSync(path.join(out, d), { recursive: true, force: true })

const exe = path.join(out, mac ? `Artex-${version}-arm64.dmg` : `Artex-${version}-Setup.exe`)
if (!fs.existsSync(exe)) throw new Error('electron-builder did not make the installer')
console.log(`
Artex ${version}:
  ${exe}  (${(fs.statSync(exe).size / 1048576).toFixed(0)} MB)`)
