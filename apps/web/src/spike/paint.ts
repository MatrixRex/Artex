// Leafer spike: a raster paint layer. Brush dabs are drawn by WebGL into a framebuffer (premultiplied alpha); the result
// is copied into a Leafer Canvas element that sits in the card above the picture, so it moves, zooms, clips and blends
// (blendMode) with the rest of the scene like any other element.
// Brushes: paint (soft to hard), erase, and clone (Alt+click sets the source; the offset stays aligned for later strokes;
// it samples the picture and this layer together, like Photoshop's "current & below").
import { Canvas, type IPointData } from 'leafer-editor'
import { type Card, mediaSize } from './board'

export type BrushMode = 'paint' | 'erase' | 'clone'

export interface BrushSettings {
  mode: BrushMode
  size: number // px in image space
  hardness: number // 0 soft .. 1 hard
  opacity: number
  color: [number, number, number]
}

const VS = `#version 300 es
in vec2 a_pos; // unit quad 0..1
uniform vec2 u_size; // target size in px
uniform vec4 u_rect; // x, y, w, h in px (y down, row 0 = image top)
out vec2 v_px;
void main() {
  v_px = u_rect.xy + a_pos * u_rect.zw;
  gl_Position = vec4(v_px / u_size * 2.0 - 1.0, 0.0, 1.0);
}`

// Dab: mode 0 paint, 1 erase, 2 clone. Output is premultiplied.
const DAB_FS = `#version 300 es
precision highp float;
in vec2 v_px;
uniform vec2 u_center;
uniform float u_radius, u_hardness, u_opacity;
uniform vec3 u_color;
uniform int u_mode;
uniform vec2 u_offset, u_size;
uniform sampler2D u_base, u_layer;
out vec4 o;
void main() {
  float d = distance(v_px, u_center) / u_radius;
  float a = (1.0 - smoothstep(u_hardness * 0.98, 1.0, d)) * u_opacity;
  if (a <= 0.0) discard;
  if (u_mode == 0) o = vec4(u_color * a, a);
  else if (u_mode == 1) o = vec4(0.0, 0.0, 0.0, a);
  else {
    vec2 uv = (v_px + u_offset) / u_size;
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) discard;
    vec4 l = texture(u_layer, uv);
    vec4 c = l + texture(u_base, uv) * (1.0 - l.a); // layer over picture
    o = c * a;
  }
}`

const SHOW_FS = `#version 300 es
precision highp float;
in vec2 v_px;
uniform vec2 u_size;
uniform sampler2D u_layer;
out vec4 o;
void main() { o = texture(u_layer, vec2(v_px.x, u_size.y - v_px.y) / u_size); }`

function program(gl: WebGL2RenderingContext, fs: string) {
  const p = gl.createProgram()!
  for (const [type, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, fs]] as const) {
    const s = gl.createShader(type)!
    gl.shaderSource(s, src)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader')
    gl.attachShader(p, s)
  }
  gl.bindAttribLocation(p, 0, 'a_pos')
  gl.linkProgram(p)
  return p
}

function texture(gl: WebGL2RenderingContext, w: number, h: number, src?: TexImageSource) {
  const t = gl.createTexture()!
  gl.bindTexture(gl.TEXTURE_2D, t)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
  if (src) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, src)
  else gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h)
  return t
}

/** The WebGL side of one paint layer. */
class Painter {
  readonly canvas: HTMLCanvasElement
  private gl: WebGL2RenderingContext
  private dab: WebGLProgram
  private show: WebGLProgram
  private base: WebGLTexture
  private layer: WebGLTexture
  private snapshot: WebGLTexture
  private fbo: WebGLFramebuffer
  constructor(readonly w: number, readonly h: number, picture: ImageBitmap) {
    this.canvas = document.createElement('canvas')
    this.canvas.width = w
    this.canvas.height = h
    const gl = this.canvas.getContext('webgl2', { premultipliedAlpha: true, preserveDrawingBuffer: true, alpha: true })
    if (!gl) throw new Error('WebGL2 is not available')
    this.gl = gl
    this.dab = program(gl, DAB_FS)
    this.show = program(gl, SHOW_FS)
    const quad = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, quad)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    this.base = texture(gl, w, h, picture)
    this.layer = texture(gl, w, h)
    this.snapshot = texture(gl, w, h)
    this.fbo = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.layer, 0)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
  }

  private uniforms(p: WebGLProgram, u: Record<string, number | number[]>, ints: Record<string, number> = {}) {
    const gl = this.gl
    gl.useProgram(p)
    for (const [k, v] of Object.entries(u)) {
      const loc = gl.getUniformLocation(p, k)
      if (typeof v === 'number') gl.uniform1f(loc, v)
      else if (v.length === 2) gl.uniform2fv(loc, v)
      else if (v.length === 3) gl.uniform3fv(loc, v)
      else gl.uniform4fv(loc, v)
    }
    for (const [k, v] of Object.entries(ints)) gl.uniform1i(gl.getUniformLocation(p, k), v)
  }

  /** At the start of a clone stroke: the layer as it was, so a stroke can sample what it is painting over. */
  takeSnapshot() {
    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo)
    gl.bindTexture(gl.TEXTURE_2D, this.snapshot)
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, this.w, this.h)
  }

  stamp(p: IPointData, b: BrushSettings, offset: IPointData) {
    const gl = this.gl
    const r = b.size / 2
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo)
    gl.viewport(0, 0, this.w, this.h)
    gl.enable(gl.BLEND)
    if (b.mode === 'erase') gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA)
    else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.base)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, this.snapshot)
    this.uniforms(
      this.dab,
      { u_size: [this.w, this.h], u_rect: [p.x - r, p.y - r, r * 2, r * 2], u_center: [p.x, p.y], u_radius: r, u_hardness: b.hardness, u_opacity: b.opacity, u_color: b.color, u_offset: [offset.x, offset.y] },
      { u_mode: { paint: 0, erase: 1, clone: 2 }[b.mode], u_base: 0, u_layer: 1 },
    )
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  /** Draw the layer to the WebGL canvas, the right way up. */
  present() {
    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, this.w, this.h)
    gl.disable(gl.BLEND)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, this.layer)
    this.uniforms(this.show, { u_size: [this.w, this.h], u_rect: [0, 0, this.w, this.h] }, { u_layer: 1 })
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }
}

export interface PaintLayer {
  card: Card
  element: Canvas
  painter: Painter
  cloneSource: IPointData | null
  cloneOffset: IPointData | null
}

const layers = new Map<string, PaintLayer>()

export const paintLayerOf = (card: Card) => layers.get(card.stack.id)

/** The card's paint layer, made on first use at the picture's full resolution. */
export async function ensurePaintLayer(card: Card): Promise<PaintLayer | null> {
  const existing = layers.get(card.stack.id)
  if (existing) return existing
  const img = card.image
  if (!img.url || !card.stack.image) return null
  const blob = await (await fetch(img.url)).blob()
  const bmp = await createImageBitmap(blob)
  const painter = new Painter(bmp.width, bmp.height, bmp)
  const { w } = mediaSize(card.stack)
  const s = w / bmp.width
  const element = new Canvas({ width: bmp.width, height: bmp.height, pixelRatio: 1, scaleX: s, scaleY: s, hittable: false, name: 'paint' })
  card.media.addAt(element, card.media.children.indexOf(card.marks))
  const layer: PaintLayer = { card, element, painter, cloneSource: null, cloneOffset: null }
  layers.set(card.stack.id, layer)
  return layer
}

function refresh(layer: PaintLayer) {
  layer.painter.present()
  const ctx = layer.element.context
  ctx.clearRect(0, 0, layer.painter.w, layer.painter.h)
  ctx.drawImage(layer.painter.canvas, 0, 0)
  layer.element.paint()
}

/** One brush stroke. Points are in the paint element's inner (image pixel) coordinates. */
export function startStroke(layer: PaintLayer, p: IPointData, b: BrushSettings) {
  if (b.mode === 'clone') {
    if (!layer.cloneSource) return null
    if (!layer.cloneOffset) layer.cloneOffset = { x: layer.cloneSource.x - p.x, y: layer.cloneSource.y - p.y }
    layer.painter.takeSnapshot()
  }
  const offset = layer.cloneOffset ?? { x: 0, y: 0 }
  let last = p
  layer.painter.stamp(p, b, offset)
  refresh(layer)
  const spacing = Math.max(1, b.size * 0.12)
  return {
    move(q: IPointData) {
      const d = Math.hypot(q.x - last.x, q.y - last.y)
      if (d < spacing) return
      const n = Math.floor(d / spacing)
      for (let i = 1; i <= n; i++) {
        const t = i / n
        layer.painter.stamp({ x: last.x + (q.x - last.x) * t, y: last.y + (q.y - last.y) * t }, b, offset)
      }
      last = q
      refresh(layer)
    },
  }
}

export function setCloneSource(layer: PaintLayer, p: IPointData) {
  layer.cloneSource = p
  layer.cloneOffset = null
}
