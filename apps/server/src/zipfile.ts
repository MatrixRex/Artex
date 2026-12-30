/** Zip files written straight to disk and read back (the .artex file, artexfile.ts). Pictures are stored as they are
 * (already compressed); text is deflated. No zip64: a file must stay under 4 GB and 65,535 entries.
 */
import fs from 'node:fs'
import zlib from 'node:zlib'

export interface ZipInput {
  /** Path inside the zip, with forward slashes. */
  name: string
  /** Read from this file… */
  file?: string
  /** …or these bytes. */
  data?: Buffer
}

const LIMIT = 0xffffffff
const TEXT = /\.(json|artex|svg|txt|md|gitignore|gitattributes)$/i

/** Write a zip to `out`. Returns its size in bytes. */
export function writeZip(out: string, entries: ZipInput[]): number {
  if (entries.length > 0xffff) throw new Error('Too many files for one .artex file')
  const fd = fs.openSync(out, 'w')
  const central: Buffer[] = []
  let offset = 0
  const put = (b: Buffer) => {
    fs.writeSync(fd, b)
    offset += b.length
  }
  try {
    for (const e of entries) {
      const raw = e.data ?? fs.readFileSync(e.file!)
      const deflate = TEXT.test(e.name) && raw.length > 64
      const body = deflate ? zlib.deflateRawSync(raw, { level: 6 }) : raw
      const name = Buffer.from(e.name, 'utf8')
      const crc = zlib.crc32(raw)
      if (offset + body.length > LIMIT) throw new Error('The project is too big for one .artex file (4 GB)')
      const local = Buffer.alloc(30)
      local.writeUInt32LE(0x04034b50, 0)
      local.writeUInt16LE(20, 4)
      local.writeUInt16LE(0x0800, 6) // UTF-8 names
      local.writeUInt16LE(deflate ? 8 : 0, 8)
      local.writeUInt32LE(crc, 14)
      local.writeUInt32LE(body.length, 18)
      local.writeUInt32LE(raw.length, 22)
      local.writeUInt16LE(name.length, 26)
      const at = offset
      put(local)
      put(name)
      put(body)
      const cd = Buffer.alloc(46)
      cd.writeUInt32LE(0x02014b50, 0)
      cd.writeUInt16LE(20, 4)
      cd.writeUInt16LE(20, 6)
      cd.writeUInt16LE(0x0800, 8)
      cd.writeUInt16LE(deflate ? 8 : 0, 10)
      cd.writeUInt32LE(crc, 16)
      cd.writeUInt32LE(body.length, 20)
      cd.writeUInt32LE(raw.length, 24)
      cd.writeUInt16LE(name.length, 28)
      cd.writeUInt32LE(at, 42)
      central.push(cd, name)
    }
    const start = offset
    for (const b of central) put(b)
    const end = Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50, 0)
    end.writeUInt16LE(entries.length, 8)
    end.writeUInt16LE(entries.length, 10)
    end.writeUInt32LE(offset - start, 12)
    end.writeUInt32LE(start, 16)
    put(end)
  } catch (e) {
    fs.closeSync(fd)
    fs.rmSync(out, { force: true })
    throw e
  }
  fs.closeSync(fd)
  return offset
}

export interface ZipEntry {
  name: string
  size: number
  /** The entry's bytes (checked against its CRC). */
  read(): Buffer
}

/** The entries of a zip file (the central directory; data is read on demand). Call close() when done. */
export function readZip(file: string): { entries: ZipEntry[]; close: () => void } {
  const fd = fs.openSync(file, 'r')
  const size = fs.fstatSync(fd).size
  const tailLen = Math.min(size, 22 + 0xffff)
  const tail = Buffer.alloc(tailLen)
  fs.readSync(fd, tail, 0, tailLen, size - tailLen)
  let eocd = -1
  for (let i = tailLen - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) {
    fs.closeSync(fd)
    throw new Error('Not a zip file')
  }
  try {
    return entriesOf(fd, tail, eocd)
  } catch (e) {
    fs.closeSync(fd)
    throw e
  }
}

function entriesOf(fd: number, tail: Buffer, eocd: number) {
  const count = tail.readUInt16LE(eocd + 10)
  const cdSize = tail.readUInt32LE(eocd + 12)
  const cdAt = tail.readUInt32LE(eocd + 16)
  const cd = Buffer.alloc(cdSize)
  fs.readSync(fd, cd, 0, cdSize, cdAt)
  const out: ZipEntry[] = []
  let p = 0
  for (let i = 0; i < count; i++) {
    if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error('Damaged zip file')
    const method = cd.readUInt16LE(p + 10)
    const crc = cd.readUInt32LE(p + 16)
    const comp = cd.readUInt32LE(p + 20)
    const raw = cd.readUInt32LE(p + 24)
    const nameLen = cd.readUInt16LE(p + 28)
    const extraLen = cd.readUInt16LE(p + 30)
    const commentLen = cd.readUInt16LE(p + 32)
    const local = cd.readUInt32LE(p + 42)
    const name = cd.toString('utf8', p + 46, p + 46 + nameLen)
    p += 46 + nameLen + extraLen + commentLen
    if (name.endsWith('/')) continue // a folder
    out.push({
      name,
      size: raw,
      read() {
        const h = Buffer.alloc(30)
        fs.readSync(fd, h, 0, 30, local)
        const start = local + 30 + h.readUInt16LE(26) + h.readUInt16LE(28)
        const body = Buffer.alloc(comp)
        fs.readSync(fd, body, 0, comp, start)
        const data = method === 8 ? zlib.inflateRawSync(body, { maxOutputLength: raw || 1 }) : method === 0 ? body : null
        if (!data) throw new Error(`"${name}" uses a compression Artex can't read`)
        if (zlib.crc32(data) !== crc) throw new Error(`"${name}" is damaged`)
        return data
      },
    })
  }
  return { entries: out, close: () => fs.closeSync(fd) }
}
