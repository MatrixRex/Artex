/** Colour hold: pull a picture's overall colour back to an anchor picture's, so repeated AI edits do not drift (image
 *  models tend to warm and yellow a picture a little each pass, and the drift adds up over an iteration loop).
 *
 *  In CIE Lab each channel gets the anchor's mean and spread (lightness, and the colour a and b), so the overall tint,
 *  saturation, brightness and contrast come back; every local difference the edit made stays. Alpha is kept. */
import sharp from 'sharp'

const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const gam = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)
const Xn = 0.95047, Zn = 1.08883
const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116)
const fi = (t: number) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27))

/** RGBA bytes → Lab floats (3 per pixel). */
function toLab(rgba: Buffer) {
  const n = rgba.length / 4
  const out = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    const r = lin(rgba[i * 4] / 255), g = lin(rgba[i * 4 + 1] / 255), b = lin(rgba[i * 4 + 2] / 255)
    const x = f((0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / Xn)
    const y = f(0.2126729 * r + 0.7151522 * g + 0.072175 * b)
    const z = f((0.0193339 * r + 0.119192 * g + 0.9503041 * b) / Zn)
    out[i * 3] = 116 * y - 16
    out[i * 3 + 1] = 500 * (x - y)
    out[i * 3 + 2] = 200 * (y - z)
  }
  return out
}

function stats(lab: Float32Array) {
  const n = lab.length / 3
  const mean = [0, 0, 0], sd = [0, 0, 0]
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) mean[c] += lab[i * 3 + c]
  for (let c = 0; c < 3; c++) mean[c] /= n
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) sd[c] += (lab[i * 3 + c] - mean[c]) ** 2
  for (let c = 0; c < 3; c++) sd[c] = Math.sqrt(sd[c] / n) || 1
  return { mean, sd }
}

const raw = (file: string | Buffer, w?: number) =>
  sharp(file).rotate().resize(w ? { width: w, withoutEnlargement: true } : undefined).ensureAlpha().raw().toBuffer({ resolveWithObject: true })

/** The picture (file) with the anchor's overall colour, as PNG; and how far its colour had drifted (Lab units). */
export async function holdColour(file: string, anchorFile: string) {
  const [src, anc] = await Promise.all([raw(file), raw(anchorFile, 1024)])
  const lab = toLab(src.data)
  const s = stats(lab), a = stats(toLab(anc.data))
  const drift = Math.hypot(s.mean[1] - a.mean[1], s.mean[2] - a.mean[2], s.mean[0] - a.mean[0])
  const out = Buffer.from(src.data)
  const n = lab.length / 3
  for (let i = 0; i < n; i++) {
    const L = ((lab[i * 3] - s.mean[0]) / s.sd[0]) * a.sd[0] + a.mean[0]
    const A = ((lab[i * 3 + 1] - s.mean[1]) / s.sd[1]) * a.sd[1] + a.mean[1]
    const B = ((lab[i * 3 + 2] - s.mean[2]) / s.sd[2]) * a.sd[2] + a.mean[2]
    const fy = (L + 16) / 116, fx = fy + A / 500, fz = fy - B / 200
    const x = fi(fx) * Xn, y = L > 8 ? fy ** 3 : L / (24389 / 27), z = fi(fz) * Zn
    const rgb = [3.2404542 * x - 1.5371385 * y - 0.4985314 * z, -0.969266 * x + 1.8760108 * y + 0.041556 * z, 0.0556434 * x - 0.2040259 * y + 1.0572252 * z]
    for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.max(0, Math.min(255, Math.round(gam(Math.max(0, Math.min(1, rgb[c]))) * 255)))
  }
  const png = await sharp(out, { raw: { width: src.info.width, height: src.info.height, channels: 4 } }).png().toBuffer()
  return { png, drift }
}
