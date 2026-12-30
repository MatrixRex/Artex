/** three.js for 3D model cards (docs/card-system.md §3.6), loaded only when a model is imported, opened or rendered
 *  (kinds/model.tsx imports this module dynamically, so three is its own chunk). Loads .glb / .gltf / .fbx / .obj /
 *  .stl / .ply / .dae / .usdz / .3mf (converting non-glTF or multi-file models to self-contained .glb), measures it
 *  (triangles, meshes, materials, size), frames a camera on it, renders posters and views off screen, and drives the 3D
 *  view: orbit, pan, zoom, lighting presets, Lit / Shaded / Unlit, a background and a faint floor grid at the pivot. */
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js'
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js'
import { ColladaLoader } from 'three/examples/jsm/loaders/ColladaLoader.js'
import { USDZLoader } from 'three/examples/jsm/loaders/USDZLoader.js'
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import type { CavityType, ModelCamera, ModelMeta } from '../lib/types'

export type Lighting = 'studio' | 'soft' | 'dramatic'
export type Backdrop = 'transparent' | 'grey' | 'dark'
/** Lit: the model's own materials. Shaded: plain grey clay under the lighting, to read the form. Unlit: the colours and
 *  textures alone, no light. */
export type Shading = 'lit' | 'shaded' | 'unlit'

const BACKDROP: Record<Backdrop, number | null> = { transparent: null, grey: 0x8a8a90, dark: 0x18181b }

let draco: DRACOLoader | null = null
function dracoLoader() {
  if (!draco) {
    draco = new DRACOLoader()
    draco.setDecoderPath('./draco/')
  }
  return draco
}

function makeGltfLoader(manager?: THREE.LoadingManager) {
  const loader = new GLTFLoader(manager)
  loader.setDRACOLoader(dracoLoader())
  loader.setMeshoptDecoder(MeshoptDecoder)
  return loader
}

const defaultMaterial = () => new THREE.MeshStandardMaterial({ color: 0xb8b8c0, roughness: 0.65, metalness: 0.05 })

/** Ensure every mesh has vertex normals and a material, then measure what the scene holds. */
function prepareScene(scene: THREE.Object3D) {
  let triangles = 0
  let meshes = 0
  const materials = new Set<THREE.Material>()
  scene.traverse((o) => {
    const m = o as THREE.Mesh
    if (!m.isMesh) return
    meshes++
    const g = m.geometry
    if (g && !g.attributes.normal && g.attributes.position) g.computeVertexNormals()
    if (!m.material) m.material = defaultMaterial()
    triangles += g.index ? g.index.count / 3 : (g.attributes.position?.count ?? 0) / 3
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) materials.add(mat)
  })
  scene.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(scene)
  const size = box.isEmpty() ? [0, 0, 0] : box.getSize(new THREE.Vector3()).toArray().map((v) => Math.round(v * 1000) / 1000)
  const stats = { polycount: Math.round(triangles), meshes, materials: materials.size, size: size as [number, number, number] }
  return { scene, stats }
}

/** A saved .glb / .gltf file as a scene, and what it holds. */
export async function loadModel(src: string | ArrayBuffer) {
  const loader = makeGltfLoader()
  const gltf = await (typeof src === 'string' ? loader.loadAsync(src) : loader.parseAsync(src, ''))
  return prepareScene(gltf.scene)
}

/** Pack any Three.js scene into a self-contained binary .glb file. */
async function exportGlb(scene: THREE.Object3D, stem: string): Promise<File> {
  const exporter = new GLTFExporter()
  const bin = await exporter.parseAsync(scene, { binary: true })
  if (!(bin instanceof ArrayBuffer)) throw new Error('Could not pack model as .glb')
  return new File([bin], `${stem}.glb`, { type: 'model/gltf-binary' })
}

const normPath = (p: string) => p.replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase()
const baseName = (p: string) => normPath(p).split('/').pop() ?? ''
const fileRelPath = (f: File) => normPath((f as File & { relativePath?: string }).relativePath || f.webkitRelativePath || f.name)

/** Load any supported 3D file (.glb, .gltf, .fbx, .obj, .stl, .ply, .dae, .usdz, .3mf) with optional companion files
 *  (.mtl, .bin, textures). Returns the loaded scene, stats, a self-contained .glb/.gltf File ready to upload, and the
 *  companion files that were actually consumed by the loader. */
export async function loadModelFile(file: File, companions: File[] = []) {
  const ext = (file.name.match(/\.([^.]+)$/)?.[1] ?? '').toLowerCase()
  const stem = file.name.replace(/\.[^.]+$/, '') || 'model'
  const urls: string[] = []
  const usedCompanions = new Set<File>()
  const blobUrl = (f: File) => {
    const u = URL.createObjectURL(f)
    urls.push(u)
    return u
  }

  // Index companion files by normalized relative path and by basename so loaders find textures/.bin/.mtl cleanly.
  const byPath = new Map<string, File>()
  const byBase = new Map<string, File>()
  for (const c of companions) {
    if (c === file) continue
    byPath.set(fileRelPath(c), c)
    const b = baseName(c.name)
    if (!byBase.has(b)) byBase.set(b, c)
  }
  const companionUrls = new Map<File, string>()
  const resolveCompanion = (rawUrl: string): string | null => {
    if (!rawUrl || /^(blob:|data:|https?:)/i.test(rawUrl)) return null
    let decoded = rawUrl
    try {
      decoded = decodeURIComponent(rawUrl)
    } catch {
      /* keep raw */
    }
    const clean = normPath(decoded.split(/[?#]/)[0])
    let hit = byPath.get(clean)
    if (!hit) {
      for (const [k, v] of byPath) {
        if (k.endsWith(`/${clean}`) || clean.endsWith(`/${k}`)) {
          hit = v
          break
        }
      }
    }
    if (!hit) hit = byBase.get(baseName(clean))
    if (!hit) return null
    usedCompanions.add(hit)
    let u = companionUrls.get(hit)
    if (!u) {
      u = blobUrl(hit)
      companionUrls.set(hit, u)
    }
    return u
  }

  const manager = new THREE.LoadingManager()
  manager.setURLModifier((url) => resolveCompanion(url) ?? url)

  try {
    let rawScene: THREE.Object3D
    let keepOriginal = false

    if (ext === 'glb') {
      const gltf = await makeGltfLoader(manager).parseAsync(await file.arrayBuffer(), '')
      rawScene = gltf.scene
      keepOriginal = true
    } else if (ext === 'gltf') {
      const u = blobUrl(file)
      const gltf = await makeGltfLoader(manager).loadAsync(u)
      rawScene = gltf.scene
      // If external buffers or textures were resolved, pack into a self-contained .glb so nothing is lost on upload.
      keepOriginal = usedCompanions.size === 0
    } else if (ext === 'fbx') {
      rawScene = await new FBXLoader(manager).loadAsync(blobUrl(file))
    } else if (ext === 'obj') {
      const objLoader = new OBJLoader(manager)
      const mtls = companions.filter((c) => /\.mtl$/i.test(c.name))
      const mtlFile = mtls.find((c) => c.name.replace(/\.[^.]+$/, '').toLowerCase() === stem.toLowerCase()) ?? mtls[0]
      if (mtlFile) {
        usedCompanions.add(mtlFile)
        const mtl = new MTLLoader(manager).parse(await mtlFile.text(), '')
        mtl.preload()
        objLoader.setMaterials(mtl)
      }
      rawScene = objLoader.parse(await file.text())
    } else if (ext === 'stl') {
      const geo = new STLLoader().parse(await file.arrayBuffer())
      if (!geo.attributes.normal) geo.computeVertexNormals()
      const group = new THREE.Group()
      group.add(new THREE.Mesh(geo, defaultMaterial()))
      rawScene = group
    } else if (ext === 'ply') {
      const geo = new PLYLoader().parse(await file.arrayBuffer())
      if (!geo.attributes.normal) geo.computeVertexNormals()
      const hasColor = !!geo.attributes.color
      const mat = new THREE.MeshStandardMaterial({ color: hasColor ? 0xffffff : 0xb8b8c0, vertexColors: hasColor, roughness: 0.65, metalness: 0.05 })
      const group = new THREE.Group()
      group.add(new THREE.Mesh(geo, mat))
      rawScene = group
    } else if (ext === 'dae') {
      const collada = await new ColladaLoader(manager).loadAsync(blobUrl(file))
      rawScene = collada.scene
    } else if (ext === 'usdz') {
      rawScene = new USDZLoader(manager).parse(await file.arrayBuffer())
    } else if (ext === '3mf') {
      rawScene = new ThreeMFLoader(manager).parse(await file.arrayBuffer())
    } else {
      throw new Error(`Unsupported 3D format .${ext}`)
    }

    const { scene, stats } = prepareScene(rawScene)
    if (stats.meshes === 0) throw new Error('The file contains no 3D meshes')
    const glbFile = keepOriginal ? file : await exportGlb(scene, stem)
    return { scene, stats, glbFile, usedCompanions }
  } finally {
    for (const u of urls) URL.revokeObjectURL(u)
  }
}

/** A camera looking at the whole model from the front, a little above and to the side (3/4), at an aspect. */
export function frameCamera(scene: THREE.Object3D, aspect: number, dir = new THREE.Vector3(0.9, 0.55, 1.6)): ModelCamera {
  const box = new THREE.Box3().setFromObject(scene)
  const target = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3())
  const radius = box.isEmpty() ? 1 : box.getBoundingSphere(new THREE.Sphere()).radius
  const fov = 35
  const fit = radius / Math.sin(THREE.MathUtils.degToRad(fov / 2)) / Math.min(1, aspect)
  const position = target.clone().add(dir.normalize().multiplyScalar(fit * 1.05))
  return { position: position.toArray() as [number, number, number], target: target.toArray() as [number, number, number], fov }
}

function lights(scene: THREE.Scene, renderer: THREE.WebGLRenderer, kind: Lighting) {
  const pmrem = new THREE.PMREMGenerator(renderer)
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
  pmrem.dispose()
  const rig = new THREE.Group()
  rig.name = 'artex-lights'
  if (kind === 'studio') {
    scene.environmentIntensity = 0.9
    const key = new THREE.DirectionalLight(0xffffff, 2.2)
    key.position.set(3, 5, 4)
    const fill = new THREE.DirectionalLight(0xdfe8ff, 0.8)
    fill.position.set(-4, 2, 2)
    rig.add(key, fill, new THREE.AmbientLight(0xffffff, 0.25))
  } else if (kind === 'soft') {
    scene.environmentIntensity = 1.3
    rig.add(new THREE.HemisphereLight(0xffffff, 0x666670, 1.2))
  } else {
    scene.environmentIntensity = 0.25
    const key = new THREE.DirectionalLight(0xfff1dd, 3.5)
    key.position.set(-4, 3, 2)
    const rim = new THREE.DirectionalLight(0x8fb4ff, 2)
    rim.position.set(3, 2, -4)
    rig.add(key, rim)
  }
  scene.getObjectByName('artex-lights')?.removeFromParent()
  scene.add(rig)
}

function applyCamera(cam: THREE.PerspectiveCamera, c: ModelCamera, aspect: number) {
  cam.fov = c.fov
  cam.aspect = aspect
  cam.position.fromArray(c.position)
  cam.lookAt(new THREE.Vector3().fromArray(c.target))
  cam.near = Math.max(0.001, cam.position.distanceTo(new THREE.Vector3().fromArray(c.target)) / 1000)
  cam.far = cam.near * 1e6
  cam.updateProjectionMatrix()
}

/** Render a model off screen at w × h from a camera (default: framed 3/4), as a PNG data URL. */
export function renderPng(model: THREE.Object3D, w: number, h: number, o: { camera?: ModelCamera; lighting?: Lighting; backdrop?: Backdrop; cavity?: number; cavityType?: CavityType } = {}) {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true })
  const cavity = o.cavity ?? 0.5
  const cavityType = o.cavityType ?? 'both'
  const pass = cavity > 0 ? new CavityPass() : null
  try {
    renderer.setSize(w, h, false)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    const scene = new THREE.Scene()
    const bg = BACKDROP[o.backdrop ?? 'transparent']
    if (bg != null) scene.background = new THREE.Color(bg)
    lights(scene, renderer, o.lighting ?? 'studio')
    scene.add(model)
    const cam = new THREE.PerspectiveCamera()
    applyCamera(cam, o.camera ?? frameCamera(model, w / h), w / h)
    if (pass && cavity > 0) {
      const box = new THREE.Box3().setFromObject(model)
      const radius = box.isEmpty() ? 1 : box.getBoundingSphere(new THREE.Sphere()).radius
      try {
        pass.render(renderer, scene, cam, cavity, cavityType, Math.max(0.01, radius * 0.14))
      } catch {
        renderer.setRenderTarget(null)
        renderer.render(scene, cam)
      }
    } else {
      renderer.render(scene, cam)
    }
    const png = canvas.toDataURL('image/png')
    scene.remove(model)
    return png
  } finally {
    pass?.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
  }
}

/** The four sides for a turnaround, from a camera's distance and height around its target. */
export function sideCameras(c: ModelCamera): { side: 'front' | 'left' | 'back' | 'right'; camera: ModelCamera }[] {
  const t = new THREE.Vector3().fromArray(c.target)
  const d = new THREE.Vector3().fromArray(c.position).sub(t)
  const dist = d.length()
  const sides = [
    ['front', new THREE.Vector3(0, 0, 1)],
    ['left', new THREE.Vector3(-1, 0, 0)],
    ['back', new THREE.Vector3(0, 0, -1)],
    ['right', new THREE.Vector3(1, 0, 0)],
  ] as const
  return sides.map(([side, dir]) => ({ side, camera: { fov: c.fov, target: c.target, position: t.clone().add(dir.clone().multiplyScalar(dist)).toArray() as [number, number, number] } }))
}

/** The model's materials for a shading (Lit gives the originals back); the made ones are disposed by the caller. */
function shadingMaterial(orig: THREE.Material, shading: Exclude<Shading, 'lit'>): THREE.Material {
  const o = orig as THREE.MeshStandardMaterial
  const common = { side: o.side, transparent: o.transparent, opacity: o.opacity, alphaTest: o.alphaTest }
  if (shading === 'shaded') return new THREE.MeshStandardMaterial({ ...common, color: 0x8e8e94, roughness: 0.85, metalness: 0, alphaMap: o.alphaMap ?? null })
  return new THREE.MeshBasicMaterial({ ...common, color: o.color ?? 0xffffff, map: o.map ?? null, alphaMap: o.alphaMap ?? null, vertexColors: o.vertexColors, toneMapped: false })
}

/** A faint floor grid through the model's pivot, sized to it in round units. */
function floorGrid(model: THREE.Object3D) {
  const box = new THREE.Box3().setFromObject(model)
  const radius = box.isEmpty() ? 1 : box.getBoundingSphere(new THREE.Sphere()).radius
  // A round cell (1, 2 or 5 × 10ⁿ) of about a quarter of the model's radius.
  const want = Math.max(radius, 1e-6) / 4
  const pow = 10 ** Math.floor(Math.log10(want))
  const cell = [5, 2, 1].map((n) => n * pow).find((c) => c <= want) ?? pow
  const divisions = Math.min(200, 2 * Math.ceil((radius * 3) / cell))
  const grid = new THREE.GridHelper(cell * divisions, divisions, 0x9a9aa2, 0x9a9aa2)
  const mat = grid.material as THREE.LineBasicMaterial
  mat.transparent = true
  mat.opacity = 0.16
  mat.depthWrite = false
  grid.position.copy(model.getWorldPosition(new THREE.Vector3()))
  grid.renderOrder = -1
  return grid
}

/** World-space 3D hemisphere cavity + screen-space curvature edge highlight, after Blender Workbench. */
class CavityPass {
  private colorTarget: THREE.WebGLRenderTarget | null = null
  private normalTarget: THREE.WebGLRenderTarget | null = null
  private w = 0
  private h = 0
  private readonly quadScene = new THREE.Scene()
  private readonly quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private readonly quadGeo = new THREE.PlaneGeometry(2, 2)
  private readonly normalMat = new THREE.ShaderMaterial({
    vertexShader: /* glsl */ `
      varying vec3 vViewNormal;
      void main() {
        vViewNormal = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vViewNormal;
      void main() {
        gl_FragColor = vec4(normalize(vViewNormal) * 0.5 + 0.5, 1.0);
      }
    `,
  })
  private readonly compMat = new THREE.ShaderMaterial({
    // Written as it is, over the cleared canvas: alpha blending here would square the alpha, so on a transparent
    // background the floor grid (a faint line) and the model's soft edges would all but vanish.
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      tColor: { value: null as THREE.Texture | null },
      tNormal: { value: null as THREE.Texture | null },
      tDepth: { value: null as THREE.Texture | null },
      uTexel: { value: new THREE.Vector2(1, 1) },
      uProj: { value: new THREE.Matrix4() },
      uProjInv: { value: new THREE.Matrix4() },
      uIntensity: { value: 0.5 },
      uWorldAmount: { value: 1.0 },
      uScreenAmount: { value: 1.0 },
      uWorldRadius: { value: 0.2 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tColor;
      uniform sampler2D tNormal;
      uniform sampler2D tDepth;
      uniform vec2 uTexel;
      uniform mat4 uProj;
      uniform mat4 uProjInv;
      uniform float uIntensity;
      uniform float uWorldAmount;
      uniform float uScreenAmount;
      uniform float uWorldRadius;
      varying vec2 vUv;

      vec3 viewPos(vec2 uv, float d) {
        vec4 clip = vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
        vec4 v = uProjInv * clip;
        return v.xyz / v.w;
      }

      vec3 sampleNormal(vec2 uv, out float mask) {
        vec4 t = texture2D(tNormal, uv);
        mask = t.a;
        return normalize(t.xyz * 2.0 - 1.0);
      }

      float hash12(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }

      void main() {
        vec4 col = texture2D(tColor, vUv);
        float mask = 0.0;
        vec3 N = sampleNormal(vUv, mask);
        if (mask > 0.5 && uIntensity > 0.001) {
          float depth = texture2D(tDepth, vUv).r;
          vec3 P = viewPos(vUv, depth);

          // 1. World-space cavity: 16-tap 3D hemisphere around P with fixed world-space radius.
          float worldAO = 0.0;
          if (uWorldAmount > 0.001) {
            float r1 = hash12(gl_FragCoord.xy);
            float r2 = hash12(gl_FragCoord.xy + vec2(17.3, 41.7));
            vec3 rvec = normalize(vec3(cos(r1 * 6.2831853), sin(r1 * 6.2831853), 0.0));
            vec3 T = normalize(rvec - N * dot(rvec, N));
            vec3 B = cross(N, T);
            float bias = uWorldRadius * 0.025;
            float occ = 0.0;
            for (int i = 0; i < 16; i++) {
              float fi = float(i);
              float ang = fi * 2.3999632 + r2 * 6.2831853;
              float frac = (fi + 0.5) / 16.0;
              float scale = mix(0.1, 1.0, frac * frac);
              float sinTheta = sqrt(1.0 - frac * 0.65);
              vec3 h = vec3(cos(ang) * sinTheta, sin(ang) * sinTheta, sqrt(frac * 0.65));
              vec3 samplePos = P + (T * h.x + B * h.y + N * h.z) * (uWorldRadius * scale);
              vec4 proj = uProj * vec4(samplePos, 1.0);
              vec2 suv = (proj.xy / proj.w) * 0.5 + 0.5;
              if (suv.x >= 0.0 && suv.x <= 1.0 && suv.y >= 0.0 && suv.y <= 1.0) {
                float sm = texture2D(tNormal, suv).a;
                if (sm > 0.5) {
                  float sd = texture2D(tDepth, suv).r;
                  vec3 sp = viewPos(suv, sd);
                  float rangeCheck = smoothstep(0.0, 1.0, uWorldRadius / max(abs(P.z - sp.z), 1e-4));
                  occ += (sp.z >= samplePos.z + bias ? 1.0 : 0.0) * rangeCheck;
                }
              }
            }
            worldAO = clamp((occ / 16.0) * 1.45, 0.0, 1.0) * uWorldAmount;
          }

          // 2. Screen-space curvature: ridge edge highlight & crease darkening.
          float ridge = 0.0;
          float crease = 0.0;
          if (uScreenAmount > 0.001) {
            vec2 stepUv = uTexel * 1.5;
            float mL, mR, mD, mU;
            vec3 nL = sampleNormal(vUv - vec2(stepUv.x, 0.0), mL);
            vec3 nR = sampleNormal(vUv + vec2(stepUv.x, 0.0), mR);
            vec3 nD = sampleNormal(vUv - vec2(0.0, stepUv.y), mD);
            vec3 nU = sampleNormal(vUv + vec2(0.0, stepUv.y), mU);
            if (mL < 0.5) nL = N;
            if (mR < 0.5) nR = N;
            if (mD < 0.5) nD = N;
            if (mU < 0.5) nU = N;
            float curv = (nR.x - nL.x) + (nU.y - nD.y);
            ridge = clamp(curv * 1.35, 0.0, 1.0) * uScreenAmount;
            crease = clamp(-curv * 1.5, 0.0, 1.0) * uScreenAmount;
          }

          float darken = clamp(max(worldAO, crease * 0.85), 0.0, 0.92) * uIntensity * 0.82;
          float brighten = ridge * uIntensity * 0.85;
          col.rgb = col.rgb * (1.0 - darken) + (col.rgb * 0.75 + vec3(0.25)) * brighten;
        }
        gl_FragColor = col;
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  })

  constructor() {
    this.quadScene.add(new THREE.Mesh(this.quadGeo, this.compMat))
  }

  private ensureSize(w: number, h: number) {
    if (this.w === w && this.h === h && this.colorTarget && this.normalTarget) return
    this.colorTarget?.dispose()
    this.normalTarget?.dispose()
    this.w = w
    this.h = h
    this.colorTarget = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4 })
    const depth = new THREE.DepthTexture(w, h)
    depth.type = THREE.UnsignedIntType
    this.normalTarget = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.UnsignedByteType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthTexture: depth,
    })
  }

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, intensity: number, cavityType: CavityType, worldRadius: number, grid?: THREE.Object3D) {
    const size = renderer.getDrawingBufferSize(new THREE.Vector2())
    const w = Math.max(1, Math.round(size.x))
    const h = Math.max(1, Math.round(size.y))
    this.ensureSize(w, h)

    const prevTarget = renderer.getRenderTarget()
    const prevOverride = scene.overrideMaterial
    const prevBg = scene.background
    const prevClearAlpha = renderer.getClearAlpha()
    const prevClearColor = renderer.getClearColor(new THREE.Color())
    const gridVis = grid ? grid.visible : true

    // 1. Normal + depth pass (model only, no grid or background).
    if (grid) grid.visible = false
    scene.background = null
    scene.overrideMaterial = this.normalMat
    renderer.setRenderTarget(this.normalTarget)
    renderer.setClearColor(0x8080ff, 0)
    renderer.clear()
    renderer.render(scene, camera)

    // 2. Main color pass (with lighting, grid, background).
    if (grid) grid.visible = gridVis
    scene.background = prevBg
    scene.overrideMaterial = prevOverride
    renderer.setRenderTarget(this.colorTarget)
    renderer.setClearColor(prevClearColor, prevClearAlpha)
    renderer.clear()
    renderer.render(scene, camera)

    // 3. Fullscreen cavity + edge highlight composite.
    this.compMat.uniforms.tColor.value = this.colorTarget!.texture
    this.compMat.uniforms.tNormal.value = this.normalTarget!.texture
    this.compMat.uniforms.tDepth.value = this.normalTarget!.depthTexture
    this.compMat.uniforms.uTexel.value.set(1 / w, 1 / h)
    this.compMat.uniforms.uProj.value.copy(camera.projectionMatrix)
    this.compMat.uniforms.uProjInv.value.copy(camera.projectionMatrixInverse)
    this.compMat.uniforms.uIntensity.value = intensity
    this.compMat.uniforms.uWorldAmount.value = cavityType === 'world' || cavityType === 'both' ? 1 : 0
    this.compMat.uniforms.uScreenAmount.value = cavityType === 'screen' || cavityType === 'both' ? 1 : 0
    this.compMat.uniforms.uWorldRadius.value = worldRadius
    renderer.setRenderTarget(prevTarget)
    renderer.clear()
    renderer.render(this.quadScene, this.quadCam)
  }

  dispose() {
    this.colorTarget?.dispose()
    this.normalTarget?.dispose()
    this.quadGeo.dispose()
    this.normalMat.dispose()
    this.compMat.dispose()
  }
}

/** The 3D view: an interactive renderer on a canvas, orbiting the model. */
export class Viewer {
  readonly renderer: THREE.WebGLRenderer
  readonly scene = new THREE.Scene()
  readonly camera = new THREE.PerspectiveCamera()
  readonly controls: OrbitControls
  private home: ModelCamera
  private frame = 0
  lighting: Lighting = 'studio'
  backdrop: Backdrop = 'transparent'
  shading: Shading = 'lit'
  cavity = 0.5
  cavityType: CavityType = 'both'
  private originals = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>()
  private readonly grid: THREE.GridHelper
  private readonly cavityPass = new CavityPass()
  private readonly worldRadius: number

  /** `camera` is the saved one (Reset goes back to it); `start`, where the view was last left, is where it opens. */
  constructor(
    readonly canvas: HTMLCanvasElement,
    readonly model: THREE.Object3D,
    camera: ModelCamera | null,
    start?: ModelCamera | null,
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true })
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.scene.add(model)
    const box = new THREE.Box3().setFromObject(model)
    const radius = box.isEmpty() ? 1 : box.getBoundingSphere(new THREE.Sphere()).radius
    this.worldRadius = Math.max(0.01, radius * 0.14)
    this.grid = floorGrid(model)
    this.scene.add(this.grid)
    model.traverse((o) => {
      const m = o as THREE.Mesh
      if (m.isMesh) this.originals.set(m, m.material)
    })
    lights(this.scene, this.renderer, this.lighting)
    this.home = camera ?? frameCamera(model, canvas.width / Math.max(1, canvas.height))
    this.controls = new OrbitControls(this.camera, canvas)
    this.controls.enableDamping = true
    this.controls.addEventListener('change', () => this.render())
    this.look(start ?? this.home)
  }

  /** Back to the saved camera (the poster's). */
  reset() {
    this.look(this.home)
  }

  private look(c: ModelCamera) {
    applyCamera(this.camera, c, this.aspect)
    this.controls.target.fromArray(c.target)
    this.controls.update()
    this.render()
  }

  get aspect() {
    return this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight)
  }

  resize(w: number, h: number) {
    this.renderer.setPixelRatio(devicePixelRatio)
    this.renderer.setSize(w, h, false)
    this.camera.aspect = w / Math.max(1, h)
    this.camera.updateProjectionMatrix()
    this.render()
  }

  setLighting(l: Lighting) {
    this.lighting = l
    lights(this.scene, this.renderer, l)
    this.render()
  }

  setBackdrop(b: Backdrop) {
    this.backdrop = b
    const c = BACKDROP[b]
    this.scene.background = c == null ? null : new THREE.Color(c)
    this.render()
  }

  setShading(sh: Shading) {
    if (sh === this.shading) return
    this.shading = sh
    for (const [mesh, orig] of this.originals) {
      const was = mesh.material
      mesh.material = sh === 'lit' ? orig : Array.isArray(orig) ? orig.map((m) => shadingMaterial(m, sh)) : shadingMaterial(orig, sh)
      if (was !== orig) for (const m of Array.isArray(was) ? was : [was]) m.dispose()
    }
    this.render()
  }

  setCavity(v: number) {
    this.cavity = Math.max(0, Math.min(1, v))
    this.render()
  }

  setCavityType(t: CavityType) {
    this.cavityType = t
    this.render()
  }

  /** The camera now (to save as the poster's, or render from). */
  cameraNow(): ModelCamera {
    return { position: this.camera.position.toArray() as [number, number, number], target: this.controls.target.toArray() as [number, number, number], fov: this.camera.fov }
  }

  render() {
    if (this.frame) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      this.controls.update()
      if (this.cavity > 0) this.cavityPass.render(this.renderer, this.scene, this.camera, this.cavity, this.cavityType, this.worldRadius, this.grid)
      else this.renderer.render(this.scene, this.camera)
    })
  }

  /** A PNG of the model from the camera now, at w × h, with this view's lighting and backdrop. */
  renderAt(w: number, h: number, camera = this.cameraNow()) {
    this.scene.remove(this.model)
    try {
      return renderPng(this.model, w, h, { camera, lighting: this.lighting, backdrop: this.backdrop, cavity: this.cavity, cavityType: this.cavityType })
    } finally {
      this.scene.add(this.model)
      this.render()
    }
  }

  dispose() {
    this.setShading('lit')
    this.cavityPass.dispose()
    this.grid.dispose()
    cancelAnimationFrame(this.frame)
    this.controls.dispose()
    this.scene.remove(this.model)
    this.renderer.dispose()
    this.renderer.forceContextLoss()
  }
}

/** The meta for a model's version: its stats and the camera its poster was taken from. */
export const metaOf = (stats: Awaited<ReturnType<typeof loadModel>>['stats'], camera: ModelCamera): ModelMeta => ({ ...stats, camera })
