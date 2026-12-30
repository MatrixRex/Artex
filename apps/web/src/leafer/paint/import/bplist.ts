/** Binary property lists (bplist00), and the object graphs NSKeyedArchiver writes into them (Procreate's
 *  Brush.archive). unarchive() turns the graph into plain values: dictionaries become objects, arrays arrays,
 *  NSString and NSData their value. */

/** A reference to another object of the archive. */
export class Uid {
  constructor(readonly id: number) {}
}

export type Plist = null | boolean | number | bigint | string | Date | Uint8Array | Uid | Plist[] | { [k: string]: Plist }

export function parseBplist(bytes: Uint8Array): Plist {
  const head = new TextDecoder().decode(bytes.subarray(0, 8))
  if (head !== 'bplist00') {
    // Some plists are XML; brushset.plist can be.
    const text = new TextDecoder().decode(bytes)
    if (text.trimStart().startsWith('<')) return parseXmlPlist(text)
    throw new Error('Not a property list')
  }
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const t = bytes.byteLength - 32
  const offSize = v.getUint8(t + 6)
  const refSize = v.getUint8(t + 7)
  const numObjects = Number(v.getBigUint64(t + 8))
  const top = Number(v.getBigUint64(t + 16))
  const tableAt = Number(v.getBigUint64(t + 24))
  const uint = (at: number, n: number) => {
    let x = 0
    for (let i = 0; i < n; i++) x = x * 256 + v.getUint8(at + i)
    return x
  }
  const offsets = Array.from({ length: numObjects }, (_, i) => uint(tableAt + i * offSize, offSize))
  const memo = new Map<number, Plist>()
  const utf16 = new TextDecoder('utf-16be')
  const ascii = new TextDecoder('latin1')

  const read = (ref: number, depth: number): Plist => {
    if (depth > 64) throw new Error('The property list nests too deep')
    if (memo.has(ref)) return memo.get(ref)!
    let at = offsets[ref]
    const marker = v.getUint8(at)
    const kind = marker >> 4
    let n = marker & 15
    at++
    // A length of 15 is followed by an integer object with the real length.
    const len = () => {
      if (n !== 15) return
      const m = v.getUint8(at)
      const size = 1 << (m & 15)
      n = uint(at + 1, size)
      at += 1 + size
    }
    let out: Plist
    switch (kind) {
      case 0:
        out = marker === 8 ? false : marker === 9 ? true : null
        break
      case 1: {
        const size = 1 << n
        out = size === 8 ? Number(v.getBigInt64(at)) : size === 16 ? Number(v.getBigInt64(at + 8)) : uint(at, size)
        break
      }
      case 2:
        out = n === 2 ? v.getFloat32(at) : v.getFloat64(at)
        break
      case 3:
        out = new Date((v.getFloat64(at) + 978307200) * 1000)
        break
      case 4:
        len()
        out = bytes.slice(at, at + n)
        break
      case 5:
        len()
        out = ascii.decode(bytes.subarray(at, at + n))
        break
      case 6:
        len()
        out = utf16.decode(bytes.subarray(at, at + n * 2))
        break
      case 8:
        out = new Uid(uint(at, n + 1))
        break
      case 10:
      case 12: {
        len()
        const arr: Plist[] = []
        memo.set(ref, arr)
        for (let i = 0; i < n; i++) arr.push(read(uint(at + i * refSize, refSize), depth + 1))
        return arr
      }
      case 13: {
        len()
        const obj: { [k: string]: Plist } = {}
        memo.set(ref, obj)
        for (let i = 0; i < n; i++) {
          const k = read(uint(at + i * refSize, refSize), depth + 1)
          obj[String(k)] = read(uint(at + (n + i) * refSize, refSize), depth + 1)
        }
        return obj
      }
      default:
        throw new Error('The property list has an object this can\'t read')
    }
    memo.set(ref, out)
    return out
  }
  return read(top, 0)
}

/** An XML plist (dict, array, string, real, integer, true, false, data, date). */
function parseXmlPlist(text: string): Plist {
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  const el = doc.querySelector('plist > *')
  const conv = (e: Element): Plist => {
    switch (e.tagName) {
      case 'dict': {
        const o: { [k: string]: Plist } = {}
        const kids = [...e.children]
        for (let i = 0; i + 1 < kids.length; i += 2) o[kids[i].textContent ?? ''] = conv(kids[i + 1])
        return o
      }
      case 'array':
        return [...e.children].map(conv)
      case 'real':
      case 'integer':
        return Number(e.textContent)
      case 'true':
        return true
      case 'false':
        return false
      case 'data':
        return Uint8Array.from(atob((e.textContent ?? '').replace(/\s+/g, '')), (c) => c.charCodeAt(0))
      case 'date':
        return new Date(e.textContent ?? '')
      default:
        return e.textContent ?? ''
    }
  }
  return el ? conv(el) : null
}

/** The root object of an NSKeyedArchiver archive, as plain values. */
export function unarchive(plist: Plist): Plist {
  if (!plist || typeof plist !== 'object' || Array.isArray(plist) || !('$objects' in plist)) return plist
  const objects = plist.$objects as Plist[]
  const top = plist.$top as { [k: string]: Plist }
  const rootRef = (top?.root ?? Object.values(top ?? {})[0]) as Plist
  const memo = new Map<number, Plist>()
  const resolve = (x: Plist, depth: number): Plist => {
    if (depth > 64) return null
    if (x instanceof Uid) {
      if (memo.has(x.id)) return memo.get(x.id)!
      const o = objects[x.id]
      if (o === '$null') return null
      memo.set(x.id, null)
      const r = resolve(o, depth + 1)
      memo.set(x.id, r)
      return r
    }
    if (Array.isArray(x)) return x.map((y) => resolve(y, depth + 1))
    if (x && typeof x === 'object' && !(x instanceof Uint8Array) && !(x instanceof Date)) {
      const o = x as { [k: string]: Plist }
      if ('NS.string' in o) return resolve(o['NS.string'], depth + 1)
      if ('NS.bytes' in o) return resolve(o['NS.bytes'], depth + 1)
      if ('NS.data' in o) return resolve(o['NS.data'], depth + 1)
      if ('NS.keys' in o && 'NS.objects' in o) {
        const keys = resolve(o['NS.keys'], depth + 1) as Plist[]
        const vals = resolve(o['NS.objects'], depth + 1) as Plist[]
        const d: { [k: string]: Plist } = {}
        keys.forEach((k, i) => (d[String(k)] = vals[i]))
        return d
      }
      if ('NS.objects' in o) return resolve(o['NS.objects'], depth + 1)
      const d: { [k: string]: Plist } = {}
      for (const [k, val] of Object.entries(o)) if (k !== '$class') d[k] = resolve(val, depth + 1)
      return d
    }
    return x
  }
  return resolve(rootRef, 0)
}
