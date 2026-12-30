/** API keys: AES-GCM values in HOME/secrets.json under a master key kept in the OS keychain. Without a keychain
 *  nothing is saved (connections can name an environment variable instead). Values never leave this process except to
 *  the connection they belong to; errors and logs are passed through redact(). */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire as makeRequire } from 'node:module'
import { HOME } from '../paths.ts'

const load = makeRequire(import.meta.url)
const FILE = path.join(HOME, 'secrets.json')
/** Tests use a service of their own, never the installed app's entry. */
const SERVICE = process.env.ASSET_STUDIO_KEYRING_SERVICE || 'Artex'
const ACCOUNT = 'secrets-master-key'

interface Sealed {
  iv: string
  tag: string
  data: string
}

interface KeyringEntry {
  getSecret(): number[] | Uint8Array | null
  setSecret(secret: Uint8Array): void
}

function keyring(): KeyringEntry | null {
  if (process.env.ASSET_STUDIO_NO_KEYCHAIN) return null
  try {
    const { Entry } = load('@napi-rs/keyring') as { Entry: new (service: string, account: string) => KeyringEntry }
    return new Entry(SERVICE, ACCOUNT)
  } catch {
    return null
  }
}

let master: Buffer | null = null

/** The master key; with `create`, made on first use. An entry that is there is never written over. */
function masterKey(create = false): Buffer | null {
  if (master) return master
  const entry = keyring()
  if (!entry) return null
  try {
    let raw = entry.getSecret()
    if (!raw && create) {
      entry.setSecret(crypto.randomBytes(32))
      raw = entry.getSecret()
    }
    if (raw?.length === 32) master = Buffer.from(raw)
    return master
  } catch (e) {
    console.warn(`[secrets] the keychain can't be used: ${(e as Error).message}`)
    return null
  }
}

export function keychainAvailable() {
  if (master) return true
  const entry = keyring()
  if (!entry) return false
  try {
    entry.getSecret()
    return true
  } catch {
    return false
  }
}

function read(): Record<string, Sealed> {
  try {
    return (JSON.parse(fs.readFileSync(FILE, 'utf8')) as { values?: Record<string, Sealed> }).values ?? {}
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[secrets] secrets.json cannot be read')
    return {}
  }
}

function write(values: Record<string, Sealed>) {
  fs.mkdirSync(HOME, { recursive: true })
  fs.writeFileSync(`${FILE}.tmp`, JSON.stringify({ version: 1, values }, null, 2), { mode: 0o600 })
  fs.renameSync(`${FILE}.tmp`, FILE)
}

const seen = new Set<string>()
/** Remember a value so redact() takes it out of messages. */
export function hide(value: string) {
  if (value.length >= 6) seen.add(value)
}

export function redact(text: string) {
  for (const v of seen) text = text.split(v).join('[redacted]')
  return text
}

/** Save a value under "<entry>/<name>" ('' removes it). The id is authenticated, so values cannot be swapped. */
export function setSecret(id: string, value: string) {
  const values = read()
  if (!value) {
    if (!(id in values)) return
    delete values[id]
    return write(values)
  }
  const key = masterKey(true)
  if (!key) throw new Error('This computer has no keychain to keep a key in: name an environment variable that holds it instead')
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(id))
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  values[id] = { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }
  hide(value)
  write(values)
}

/** The value, or '' when none is saved (or it cannot be opened with this computer's key). */
export function getSecret(id: string): string {
  const sealed = read()[id]
  if (!sealed) return ''
  const key = masterKey()
  if (!key) return ''
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'base64'))
    decipher.setAAD(Buffer.from(id))
    decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'))
    const value = Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8')
    hide(value)
    return value
  } catch {
    return ''
  }
}

/** Every value of one connection. */
export function deleteSecrets(entry: string) {
  const values = read()
  const ids = Object.keys(values).filter((id) => id.startsWith(`${entry}/`))
  if (!ids.length) return
  for (const id of ids) delete values[id]
  write(values)
}
