/** Reading a zip in the page (Procreate's .brush and .brushset are zips): the central directory, then each file as it
 *  is asked for, stored or deflated (the browser's DecompressionStream). No zip64 or encryption. */

export interface ZipEntry {
  /** Path inside the zip, with forward slashes. */
  name: string
  read(): Promise<Uint8Array>
}

export function readZip(buf: ArrayBuffer): ZipEntry[] {
  const v = new DataView(buf)
  // The end of central directory record is in the last 64 KB (after an optional comment).
  let end = -1
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) {
    if (v.getUint32(i, true) === 0x06054b50) {
      end = i
      break
    }
  }
  if (end < 0) throw new Error('Not a zip file')
  const count = v.getUint16(end + 10, true)
  let at = v.getUint32(end + 16, true)
  const out: ZipEntry[] = []
  const utf8 = new TextDecoder()
  for (let n = 0; n < count; n++) {
    if (v.getUint32(at, true) !== 0x02014b50) throw new Error('The zip file is damaged')
    const method = v.getUint16(at + 10, true)
    const size = v.getUint32(at + 20, true)
    const nameLen = v.getUint16(at + 28, true)
    const extraLen = v.getUint16(at + 30, true)
    const commentLen = v.getUint16(at + 32, true)
    const local = v.getUint32(at + 42, true)
    const name = utf8.decode(new Uint8Array(buf, at + 46, nameLen))
    at += 46 + nameLen + extraLen + commentLen
    if (name.endsWith('/')) continue
    out.push({
      name,
      read: async () => {
        if (v.getUint32(local, true) !== 0x04034b50) throw new Error(`The zip file is damaged (${name})`)
        const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true)
        const data = new Uint8Array(buf, start, size)
        if (method === 0) return data.slice()
        if (method !== 8) throw new Error(`${name} is packed in a way this can't read`)
        const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
        return new Uint8Array(await new Response(stream).arrayBuffer())
      },
    })
  }
  return out
}
