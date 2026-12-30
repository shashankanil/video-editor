// Runs inside the scene's own frame. Sets up three.js and the helpers, runs the scene's code, and
// draws the moments it is asked for.
import * as THREE from 'three'

const BASE = location.href.split('/ui/')[0]
const say = (message) => parent.postMessage(message, '*')
const clamp = (n, a = 0, b = 1) => Math.min(b, Math.max(a, n))
const random = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x) }
let seed = 1
Math.random = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const ease = (t, from, to, a = 0, b = 1) => { const x = clamp((t - from) / (to - from || 1e-6)); return a + (b - a) * (x < .5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2) }

const knobs = (scene) => Object.fromEntries((scene.fields ?? []).map((f) => { const v = scene.values?.[f.key] ?? f.default; return [f.key, f.kind === 'number' ? Number(v) : v] }))
let canvas, draw, shaderError
const footage = []

async function load(url) {
  const answer = await fetch(url)
  if (!answer.ok) throw new Error('a file could not be read')
  const picture = new Image()
  const address = URL.createObjectURL(await answer.blob())
  picture.src = address
  try { await picture.decode() } finally { URL.revokeObjectURL(address) }
  return picture
}

function helpers(job, renderer, scene, camera) {
  const file = (name) => {
    const found = job.files[name]
    if (!found) throw new Error(`the scene has no file named "${name}"; it has: ${Object.keys(job.files).join(', ') || 'none'}`)
    return found
  }
  async function texture(name, { start = 0, speed = 1 } = {}) {
    const info = file(name)
    const made = new THREE.Texture()
    made.colorSpace = THREE.SRGBColorSpace
    made.anisotropy = 8
    if (info.kind === 'video') {
      let shown
      const show = async (t) => {
        const ms = Math.round(clamp(start + t * speed, 0, Math.max(0, info.duration - .04)) * 1000)
        if (ms === shown) return
        const picture = await load(`${BASE}/shot/${info.id}/${ms}`)
        shown = ms
        made.image = picture
        made.needsUpdate = true
      }
      footage.push(show)
      await show(0)
    } else if (info.kind === 'image') {
      made.image = await load(`${BASE}/file/${info.id}`)
      made.needsUpdate = true
    } else throw new Error(`"${name}" isn't a picture or a video`)
    return made
  }
  function panel(map, width, height, { radius = 0, bend = 0, opacity = 1 } = {}) {
    const shape = new THREE.PlaneGeometry(width, height, bend ? 64 : 1, 1)
    if (bend) {
      const p = shape.attributes.position, r = 1 / bend
      for (let i = 0; i < p.count; i++) { const a = p.getX(i) / r; p.setXYZ(i, Math.sin(a) * r, p.getY(i), r - Math.cos(a) * r) }
      shape.computeVertexNormals()
    }
    const surface = new THREE.MeshBasicMaterial({ map, transparent: true, opacity, side: THREE.DoubleSide, toneMapped: false })
    surface.onBeforeCompile = (s) => {
      s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
        vec2 size = vec2(${width.toFixed(5)}, ${height.toFixed(5)});
        vec2 q = abs(vMapUv - .5) * size - size * .5 + ${Math.max(radius, .0001).toFixed(5)};
        float d = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - ${Math.max(radius, .0001).toFixed(5)};
        diffuseColor.a *= 1. - smoothstep(-fwidth(d), 0., d);`)
    }
    surface.customProgramCacheKey = () => `${width}/${height}/${radius}`
    return new THREE.Mesh(shape, surface)
  }
  let font
  return {
    texture,
    async plane(name, options = {}) {
      const map = await texture(name, options)
      const { naturalWidth: w, naturalHeight: h } = map.image
      const width = options.width ?? 4
      return panel(map, width, options.height ?? width * h / w, options)
    },
    async text(words, { size = .5, fit = Infinity, depth = .1, color = '#ffffff', bevel = .012, material } = {}) {
      const [{ TextGeometry }, { FontLoader }] = await Promise.all([import('three/addons/geometries/TextGeometry.js'), import('three/addons/loaders/FontLoader.js')])
      font ??= new FontLoader().parse(await (await fetch(`${BASE}/ui/lib/three/font.json`)).json())
      const shape = new TextGeometry(String(words), { font, size, depth, curveSegments: 10, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 3 })
      shape.center()
      shape.computeBoundingBox()
      const wide = shape.boundingBox.max.x - shape.boundingBox.min.x
      if (wide > fit) shape.scale(fit / wide, fit / wide, 1)
      return new THREE.Mesh(shape, material ?? new THREE.MeshStandardMaterial({ color, roughness: .35, metalness: .1 }))
    },
    label(words, { size = .4, fit = Infinity, color = '#ffffff', font = 'system-ui, -apple-system, sans-serif', weight = 700 } = {}) {
      const paper = document.createElement('canvas'), pen = paper.getContext('2d'), style = `${weight} 200px ${font}`
      pen.font = style
      paper.width = Math.ceil(pen.measureText(words).width) + 40
      paper.height = 280
      Object.assign(pen, { font: style, fillStyle: color, textBaseline: 'middle' })
      pen.fillText(words, 20, 144)
      const map = new THREE.CanvasTexture(paper)
      map.colorSpace = THREE.SRGBColorSpace
      map.anisotropy = 8
      const wide = Math.min(fit, size * 1.4 * paper.width / paper.height)
      return panel(map, wide, wide * paper.height / paper.width)
    },
    async model(name) {
      const info = file(name)
      const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js')
      const data = await (await fetch(`${BASE}/file/${info.id}`)).arrayBuffer()
      const made = await new GLTFLoader().parseAsync(data, '')
      made.scene.animations = made.animations
      return made.scene
    },
    glow(options = {}) { job.glow = { strength: .6, radius: .5, threshold: .75, ...options } },
    ease, random, clamp,
  }
}

async function three(job, renderer) {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(35, job.width / job.height, .05, 500)
  camera.position.z = 6
  scene.background = new THREE.Color('#050508')
  renderer.toneMapping = THREE.NeutralToneMapping
  renderer.shadowMap.enabled = true
  const { RoomEnvironment } = await import('three/addons/environments/RoomEnvironment.js')
  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), .04).texture
  scene.environmentIntensity = .5
  const address = URL.createObjectURL(new Blob([job.scene.code], { type: 'text/javascript' }))
  const code = await import(address)
  if (typeof code.default !== 'function') throw new Error('the code needs `export default (kit) => { ...; return (t) => { ... } }`')
  const step = await code.default({ THREE, scene, camera, renderer, width: job.width, height: job.height, duration: job.scene.duration, files: job.files, values: knobs(job.scene), ...helpers(job, renderer, scene, camera) })
  let show = () => renderer.render(scene, camera)
  if (job.glow) {
    const [{ EffectComposer }, { RenderPass }, { UnrealBloomPass }, { OutputPass }] = await Promise.all(['EffectComposer', 'RenderPass', 'UnrealBloomPass', 'OutputPass'].map((n) => import(`three/addons/postprocessing/${n}.js`)))
    const target = new THREE.WebGLRenderTarget(job.width, job.height, { type: THREE.HalfFloatType, samples: 4 })
    const chain = new EffectComposer(renderer, target)
    chain.addPass(new RenderPass(scene, camera))
    chain.addPass(new UnrealBloomPass(new THREE.Vector2(job.width, job.height), job.glow.strength, job.glow.radius, job.glow.threshold))
    chain.addPass(new OutputPass())
    show = () => chain.render(0)
  }
  return async (t) => { await step?.(t); show() }
}

async function shader(job, renderer) {
  const scene = new THREE.Scene(), camera = new THREE.Camera()
  const kit = helpers(job, renderer, scene, camera)
  const uniforms = { iTime: { value: 0 }, iDuration: { value: job.scene.duration }, iResolution: { value: new THREE.Vector3(job.width, job.height, 1) } }
  for (const name of Object.keys(job.files)) uniforms[name] = { value: await kit.texture(name) }
  const types = {}
  for (const [name, v] of Object.entries(knobs(job.scene))) {
    if (typeof v === 'number') { uniforms[name] = { value: v }; types[name] = 'float' }
    else if (/^#[0-9a-f]{6}$/i.test(v)) { uniforms[name] = { value: new THREE.Vector3(...[1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16) / 255)) }; types[name] = 'vec3' }
  }
  for (const u of Object.values(uniforms)) if (u.value.isTexture) u.value.colorSpace = THREE.NoColorSpace
  const head = `precision highp float; precision highp int; uniform float iTime, iDuration; uniform vec3 iResolution; ${Object.keys(job.files).map((n) => `uniform sampler2D ${n};`).join(' ')} ${Object.entries(types).map(([n, type]) => `uniform ${type} ${n};`).join(' ')} out vec4 outColor;\n#line 1\n`
  const surface = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, uniforms, depthTest: false,
    vertexShader: 'in vec3 position; void main() { gl_Position = vec4(position, 1.); }',
    fragmentShader: `${head}${job.scene.code}\nvoid main() { vec4 c = vec4(0., 0., 0., 1.); mainImage(c, gl_FragCoord.xy); outColor = vec4(c.rgb, 1.); }` })
  const sheet = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), surface)
  sheet.frustumCulled = false
  scene.add(sheet)
  return (t) => { uniforms.iTime.value = t; renderer.setRenderTarget(null); renderer.render(scene, camera) }
}

async function start(job) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' })
  renderer.setPixelRatio(1)
  renderer.setSize(job.width, job.height, false)
  if (job.scene.engine === 'shader') renderer.outputColorSpace = THREE.LinearSRGBColorSpace
  renderer.debug.onShaderError = (gl, program, vertex, fragment) => { shaderError ??= (gl.getShaderInfoLog(fragment) || gl.getShaderInfoLog(vertex) || gl.getProgramInfoLog(program)).trim() }
  canvas = renderer.domElement
  document.body.append(canvas)
  const step = await (job.scene.engine === 'shader' ? shader : three)(job, renderer)
  draw = async (t) => {
    await Promise.all(footage.map((show) => show(t)))
    await step(t)
    if (shaderError) throw new Error(`the shader has a mistake: ${shaderError}`)
  }
}

// The code's own line, without the made-up address it was loaded from.
function explain(error) {
  const line = /blob:[^\s)]*?:(\d+):\d+/.exec(error?.stack ?? '')
  return `${error?.name && error.name !== 'Error' ? `${error.name}: ` : ''}${error?.message ?? error}${line ? ` (line ${line[1]})` : ''}`
}

addEventListener('message', async ({ source, data }) => {
  if (source !== parent) return
  try {
    let value = null
    if (data.what === 'start') await start(data.job)
    else {
      await draw(data.time)
      if (data.what === 'picture') {
        const blob = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', .97))
        value = await new Promise((done) => { const r = new FileReader(); r.onload = () => done(r.result.split(',')[1]); r.readAsDataURL(blob) })
      }
    }
    say({ number: data.number, value })
  } catch (error) { say({ number: data.number, error: explain(error) }) }
})
say({ ready: true })
