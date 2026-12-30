/** The WebGL side of painting (docs/leafer-migration.md, phase 3; grown from the spike's paint.ts). One WebGL2 context
 *  for the whole board. The layer being painted lives on the GPU as a premultiplied texture, image top at row 0; its
 *  Leafer Canvas element (layers.ts) holds the copy the board draws, refreshed rectangle by rectangle (present).
 *
 *  A stroke works on two buffers: each dab adds its colour to the stroke buffer (premultiplied "over", so dabs build up
 *  by their flow, and soft or textured stamps fill in where they overlap, as in Procreate) and raises the opacity
 *  buffer to its opacity over its whole footprint (the most of the two is kept). Then the dab's rectangle of the layer
 *  is composed again from the layer as it was when the stroke began and the stroke buffer times the opacity buffer.
 *  So flow builds up within a stroke but never past the opacity of the dabs (opacity is Photoshop's: one stroke never
 *  covers more, however often it crosses itself), and the eraser, clone, healing and smudge brushes are only other
 *  ways to fill the buffers. */

const VS = `#version 300 es
in vec2 a_pos; // unit quad 0..1
uniform vec2 u_size; // target size in px
uniform vec4 u_rect; // x, y, w, h in px, y down (row 0 = image top)
uniform float u_flip; // 1: the canvas itself, where row 0 is the bottom
out vec2 v_px;
void main() {
  v_px = u_rect.xy + a_pos * u_rect.zw;
  vec2 c = v_px / u_size * 2.0 - 1.0;
  if (u_flip > 0.5) c.y = -c.y;
  gl_Position = vec4(c, 0.0, 1.0);
}`

/** One dab into the stroke buffer. Kinds: 0 colour, 1 clone (the picture and layer, offset), 2 healing (clone, its
 *  colour moved to the colour around the dab), 3 smudge (what is under the previous dab, as it is now). The shape is the
 *  round falloff, or a shape image's alpha (filling the dab's square, flipped as the dab says). A grain, when the
 *  brush has one, takes away where its image is dark, by its depth: it repeats, placed and turned by the dab. Moving
 *  grain rolls with the brush and goes into the stroke buffer, so overlapping dabs fill it in; texturised grain stays
 *  on the picture and goes into the opacity buffer, so it stays crisp. A selection limits every dab. */
const DAB_FS = `#version 300 es
precision highp float;
in vec2 v_px;
uniform vec2 u_size, u_center, u_offset;
uniform vec2 u_mirror, u_grainAt;
uniform float u_radius, u_hardness, u_flow, u_ceiling, u_angle, u_roundness, u_lod, u_grainAngle, u_grainTile, u_grainDepth;
uniform vec3 u_color;
uniform int u_kind, u_tip, u_sel, u_out, u_grain, u_grainFixed;
uniform sampler2D u_sample, u_below, u_layer, u_tipTex, u_selTex, u_grainTex;
out vec4 o;
vec4 over(vec4 top, vec4 bottom) { return top + bottom * (1.0 - top.a); }
void main() {
  vec2 d = v_px - u_center;
  float c = cos(-u_angle), s = sin(-u_angle);
  vec2 q = vec2(d.x * c - d.y * s, (d.x * s + d.y * c) / max(0.05, u_roundness)) / u_radius;
  float a;
  if (u_tip == 1) {
    if (abs(q.x) >= 1.0 || abs(q.y) >= 1.0) discard;
    a = texture(u_tipTex, q * u_mirror * 0.5 + 0.5).a;
  } else {
    float r = length(q);
    if (r >= 1.0) discard;
    a = 1.0 - smoothstep(u_hardness * 0.98, 1.0, r);
  }
  float grain = 1.0;
  if (u_grain == 1) {
    vec2 g = v_px - u_grainAt;
    float gc = cos(-u_grainAngle), gs = sin(-u_grainAngle);
    g = vec2(g.x * gc - g.y * gs, g.x * gs + g.y * gc) / u_grainTile;
    grain = mix(1.0, texture(u_grainTex, g).a, u_grainDepth);
  }
  float sel = u_sel == 1 ? texture(u_selTex, v_px / u_size).a : 1.0;
  // The opacity pass: how far the stroke may cover anywhere in this dab's footprint (and the fixed grain).
  if (u_out == 1) {
    float c = u_ceiling * sel * (u_grainFixed == 1 ? grain : 1.0);
    if (c <= 0.0) discard;
    o = vec4(0.0, 0.0, 0.0, c);
    return;
  }
  a *= sel * (u_grainFixed == 1 ? 1.0 : grain);
  if (a <= 0.0) discard;
  a *= u_flow;
  vec4 col;
  if (u_kind == 0) col = vec4(u_color, 1.0);
  else {
    vec2 uv = (v_px + u_offset) / u_size;
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) discard;
    if (u_kind == 3) col = over(texture(u_layer, uv), texture(u_below, uv));
    else col = texture(u_sample, uv);
    if (u_kind == 2) {
      // Healing: the source's detail on the colour around the destination (both means from the mipmaps).
      vec4 ms = textureLod(u_sample, uv, u_lod);
      vec4 md = textureLod(u_sample, v_px / u_size, u_lod);
      col.rgb = clamp(col.rgb + (md.rgb - ms.rgb), 0.0, 1.0);
      col.a = clamp(col.a + (md.a - ms.a), 0.0, 1.0);
      col.rgb = min(col.rgb, vec3(col.a));
    }
    if (col.a <= 0.0) discard;
    // Straight colour, so the stroke's opacity applies once (composed below).
    col = vec4(col.rgb / col.a, col.a);
  }
  o = vec4(col.rgb * col.a, col.a) * a;
}`

/** The layer again from the stroke's start and its buffer times its opacity (paint: over, erase: cut out). */
const COMPOSE_FS = `#version 300 es
precision highp float;
in vec2 v_px;
uniform vec2 u_size;
uniform int u_erase;
uniform sampler2D u_start, u_stroke, u_ceil;
out vec4 o;
void main() {
  vec2 uv = v_px / u_size;
  vec4 s = texture(u_start, uv);
  vec4 k = texture(u_stroke, uv);
  float c = texture(u_ceil, uv).a;
  float a = k.a * c;
  k *= c;
  o = u_erase == 1 ? s * (1.0 - a) : k + s * (1.0 - a);
}`

/** A texture drawn as it is (present, and building the sample). */
const COPY_FS = `#version 300 es
precision highp float;
in vec2 v_px;
uniform vec2 u_srcSize;
uniform sampler2D u_src;
out vec4 o;
void main() { o = texture(u_src, v_px / u_srcSize); }`

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface Target {
  w: number
  h: number
  tex: WebGLTexture
  fbo: WebGLFramebuffer
}

/** What a dab needs from the brush (brush.ts makes them). */
export interface Dab {
  x: number
  y: number
  radius: number
  hardness: number
  /** 0..1, how much one dab adds. */
  flow: number
  /** 0..1, the most the stroke may cover where this dab is (opacity, with pressure and jitter). */
  ceiling: number
  angle: number
  roundness: number
  /** The shape image mirrored. */
  flipX?: boolean
  flipY?: boolean
  /** Where the grain's corner is, its turn, its tile size in px, its depth (0..1), and whether it stays on the picture
   *  (texturised) rather than rolling with the brush. */
  grain?: { x: number; y: number; angle: number; tile: number; depth: number; fixed?: boolean }
  /** The source, relative to the dab (clone, healing, smudge). */
  offset?: { x: number; y: number }
}

export type DabKind = 'color' | 'clone' | 'heal' | 'smudge'
const KIND: Record<DabKind, number> = { color: 0, clone: 1, heal: 2, smudge: 3 }

export const unionRect = (a: Rect | null, b: Rect): Rect => {
  if (!a) return { ...b }
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }
}

/** A rectangle grown to whole pixels and kept inside w × h (null: nothing left). */
export function clampRect(r: Rect, w: number, h: number): Rect | null {
  const x0 = Math.max(0, Math.floor(r.x))
  const y0 = Math.max(0, Math.floor(r.y))
  const x1 = Math.min(w, Math.ceil(r.x + r.w))
  const y1 = Math.min(h, Math.ceil(r.y + r.h))
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null
}

type Uniforms = Record<string, number | number[]>

class Program {
  readonly p: WebGLProgram
  private locs = new Map<string, WebGLUniformLocation | null>()
  constructor(
    private gl: WebGL2RenderingContext,
    fs: string,
  ) {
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
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'program')
    this.p = p
  }
  private loc(k: string) {
    if (!this.locs.has(k)) this.locs.set(k, this.gl.getUniformLocation(this.p, k))
    return this.locs.get(k)!
  }
  use(u: Uniforms, ints: Record<string, number> = {}) {
    const gl = this.gl
    gl.useProgram(this.p)
    for (const [k, v] of Object.entries(u)) {
      const l = this.loc(k)
      if (typeof v === 'number') gl.uniform1f(l, v)
      else if (v.length === 2) gl.uniform2fv(l, v)
      else if (v.length === 3) gl.uniform3fv(l, v)
      else gl.uniform4fv(l, v)
    }
    for (const [k, v] of Object.entries(ints)) gl.uniform1i(this.loc(k), v)
  }
}

export class Engine {
  readonly canvas = document.createElement('canvas')
  readonly gl: WebGL2RenderingContext
  readonly maxSize: number
  private dab: Program
  private compose: Program
  private copy: Program
  /** 1×1 stand-ins for samplers a pass does not use. */
  private blank: WebGLTexture

  constructor() {
    this.canvas.width = this.canvas.height = 1
    const gl = this.canvas.getContext('webgl2', { premultipliedAlpha: true, preserveDrawingBuffer: true, alpha: true, antialias: false })
    if (!gl) throw new Error('Painting needs WebGL2')
    this.gl = gl
    this.maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number
    this.dab = new Program(gl, DAB_FS)
    this.compose = new Program(gl, COMPOSE_FS)
    this.copy = new Program(gl, COPY_FS)
    const quad = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, quad)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    this.blank = this.texture(1, 1)
    gl.clearColor(0, 0, 0, 0)
  }

  /** An empty RGBA texture (premultiplied); `levels` > 1 for mipmaps; `repeat` wraps it (a grain). */
  private texture(w: number, h: number, levels = 1, repeat = false) {
    const gl = this.gl
    const t = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE)
    gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA8, w, h)
    return t
  }

  /** A texture with a framebuffer, cleared. */
  target(w: number, h: number, levels = 1): Target {
    const gl = this.gl
    const tex = this.texture(w, h, levels)
    const fbo = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    return { w, h, tex, fbo }
  }

  dropTexture(t: WebGLTexture) {
    this.gl.deleteTexture(t)
  }

  drop(t: Target | null | undefined) {
    if (!t) return
    this.gl.deleteTexture(t.tex)
    this.gl.deleteFramebuffer(t.fbo)
  }

  /** Put an image (straight alpha: a canvas, bitmap or image) into a target at x, y. */
  upload(t: Target, src: TexImageSource, x = 0, y = 0) {
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, t.tex)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, gl.RGBA, gl.UNSIGNED_BYTE, src)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
  }

  /** Premultiplied pixels of a rectangle (rows from the top). */
  read(t: Target, r: Rect): Uint8Array {
    const gl = this.gl
    const out = new Uint8Array(r.w * r.h * 4)
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo)
    gl.readPixels(r.x, r.y, r.w, r.h, gl.RGBA, gl.UNSIGNED_BYTE, out)
    return out
  }

  /** Put premultiplied pixels back (from read()). */
  write(t: Target, r: Rect, data: Uint8Array) {
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, t.tex)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, r.x, r.y, r.w, r.h, gl.RGBA, gl.UNSIGNED_BYTE, data)
  }

  clear(t: Target, r?: Rect) {
    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo)
    if (r) {
      gl.enable(gl.SCISSOR_TEST)
      gl.scissor(r.x, r.y, r.w, r.h)
    }
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.disable(gl.SCISSOR_TEST)
  }

  /** Copy `src` into `dst` (the same size), whole or a rectangle. */
  copyInto(dst: Target, src: Target, r?: Rect) {
    const gl = this.gl
    const rr = r ?? { x: 0, y: 0, w: src.w, h: src.h }
    gl.bindFramebuffer(gl.FRAMEBUFFER, src.fbo)
    gl.bindTexture(gl.TEXTURE_2D, dst.tex)
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, rr.x, rr.y, rr.x, rr.y, rr.w, rr.h)
  }

  private bind(unit: number, t: WebGLTexture | null) {
    const gl = this.gl
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, t ?? this.blank)
  }

  /** Run `prog` (already in use) over rectangle `r` of `dst`. */
  private draw(prog: Program, dst: { fbo: WebGLFramebuffer | null; w: number; h: number }, r: Rect, flip = 0) {
    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo)
    gl.viewport(0, 0, dst.w, dst.h)
    prog.use({ u_size: [dst.w, dst.h], u_rect: [r.x, r.y, r.w, r.h], u_flip: flip })
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  /** `top` drawn over `dst` ("over", premultiplied), e.g. the layer as it is over the picture and layers under it. */
  drawOver(dst: Target, top: Target) {
    const gl = this.gl
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    this.bind(0, top.tex)
    this.copy.use({ u_srcSize: [top.w, top.h] }, { u_src: 0 })
    this.draw(this.copy, dst, { x: 0, y: 0, w: dst.w, h: dst.h })
    gl.disable(gl.BLEND)
  }

  mipmap(t: Target) {
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, t.tex)
    gl.generateMipmap(gl.TEXTURE_2D)
  }

  /** One dab into the stroke and ceiling buffers; the rectangle it covers. */
  stamp(
    stroke: Target,
    ceil: Target,
    d: Dab,
    kind: DabKind,
    o: {
      color?: [number, number, number]; sample?: Target | null; below?: Target | null; layer?: Target | null; tip?: WebGLTexture | null; grain?: WebGLTexture | null
      selection?: Target | null
    },
  ): Rect {
    const gl = this.gl
    // A round shape squashed by roundness and turned still fits in its radius; an image fills the square round it.
    const r = d.radius * (o.tip ? Math.SQRT2 : 1) + 1
    const rect = { x: d.x - r, y: d.y - r, w: r * 2, h: r * 2 }
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    this.bind(0, o.sample?.tex ?? null)
    this.bind(1, o.below?.tex ?? null)
    this.bind(2, o.layer?.tex ?? null)
    this.bind(3, o.tip ?? null)
    this.bind(4, o.selection?.tex ?? null)
    this.bind(5, o.grain ?? null)
    const g = o.grain ? d.grain : undefined
    const u = {
      u_center: [d.x, d.y], u_radius: Math.max(0.5, d.radius), u_hardness: d.hardness, u_flow: d.flow, u_ceiling: d.ceiling, u_angle: d.angle,
      u_roundness: d.roundness, u_color: o.color ?? [0, 0, 0], u_offset: [d.offset?.x ?? 0, d.offset?.y ?? 0],
      u_lod: Math.max(0, Math.log2(Math.max(1, d.radius)) - 0.5), u_mirror: [d.flipX ? -1 : 1, d.flipY ? -1 : 1],
      u_grainAt: [g?.x ?? 0, g?.y ?? 0], u_grainAngle: g?.angle ?? 0, u_grainTile: g?.tile ?? 1, u_grainDepth: g?.depth ?? 0,
    }
    const ints = {
      u_kind: KIND[kind], u_tip: o.tip ? 1 : 0, u_sel: o.selection ? 1 : 0, u_grain: g ? 1 : 0, u_grainFixed: g?.fixed ? 1 : 0, u_sample: 0, u_below: 1, u_layer: 2, u_tipTex: 3, u_selTex: 4, u_grainTex: 5,
    }
    this.dab.use(u, { ...ints, u_out: 0 })
    this.draw(this.dab, stroke, rect)
    gl.blendEquation(gl.MAX)
    this.dab.use({}, { u_out: 1 })
    this.draw(this.dab, ceil, rect)
    gl.blendEquation(gl.FUNC_ADD)
    gl.disable(gl.BLEND)
    return rect
  }

  /** The layer's rectangle from the stroke's start, its buffer and its ceiling. */
  composeStroke(layer: Target, start: Target, stroke: Target, ceil: Target, r: Rect, erase: boolean) {
    this.bind(0, start.tex)
    this.bind(1, stroke.tex)
    this.bind(2, ceil.tex)
    this.compose.use({}, { u_erase: erase ? 1 : 0, u_start: 0, u_stroke: 1, u_ceil: 2 })
    this.draw(this.compose, layer, r)
  }

  /** A brush shape or grain from a canvas's alpha, mipmapped; a grain repeats. */
  tipTexture(src: HTMLCanvasElement, repeat = false) {
    const gl = this.gl
    const t = this.texture(src.width, src.height, Math.floor(Math.log2(Math.max(src.width, src.height))) + 1, repeat)
    this.upload({ w: src.width, h: src.height, tex: t, fbo: null as never }, src)
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.generateMipmap(gl.TEXTURE_2D)
    return t
  }

  /** Copy a rectangle of a target to a 2D canvas the same size (the Leafer element's copy). */
  present(t: Target, r: Rect, ctx: CanvasRenderingContext2D) {
    const gl = this.gl
    if (this.canvas.width < t.w || this.canvas.height < t.h) {
      this.canvas.width = Math.max(this.canvas.width, t.w)
      this.canvas.height = Math.max(this.canvas.height, t.h)
    }
    const cw = this.canvas.width
    const ch = this.canvas.height
    this.bind(0, t.tex)
    this.copy.use({ u_srcSize: [t.w, t.h] }, { u_src: 0 })
    gl.disable(gl.BLEND)
    this.draw(this.copy, { fbo: null, w: cw, h: ch }, r, 1)
    ctx.save()
    ctx.globalCompositeOperation = 'copy'
    ctx.beginPath()
    ctx.rect(r.x, r.y, r.w, r.h)
    ctx.clip()
    ctx.drawImage(this.canvas, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h)
    ctx.restore()
  }
}

let engine: Engine | null = null

/** The board's one paint engine, made on first use. */
export function getEngine() {
  return (engine ??= new Engine())
}
