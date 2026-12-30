/*{"name":"Floating screen","engine":"three","description":"Your footage on a curved screen in the dark, with a neon edge and a mirror floor.","duration":6,"files":["clip"],"fields":[{"key":"title","label":"Title","kind":"text","default":"TONIGHT"},{"key":"edge","label":"Edge light","kind":"color","default":"#ff3b5c"},{"key":"turn","label":"Turn","kind":"number","default":"28","min":-60,"max":60},{"key":"bend","label":"Curve","kind":"number","default":"0.12","min":0,"max":0.4}]}*/
import { Reflector } from 'three/addons/objects/Reflector.js'

export default async ({ THREE, scene, camera, values, duration, plane, label, glow, ease }) => {
  const W = 5.2, bend = Math.max(values.bend, .001)
  const screen = await plane('clip', { width: W, radius: .1, bend })
  const H = screen.geometry.parameters.height
  const at = (x, y) => new THREE.Vector3(Math.sin(x * bend) / bend, y, (1 - Math.cos(x * bend)) / bend - .02)

  // A tube of light that follows the screen's edge.
  const path = new THREE.CurvePath(), w = W / 2 + .05, h = H / 2 + .05
  const side = (a, b) => path.add(new THREE.CatmullRomCurve3(Array.from({ length: 25 }, (_, i) => at(a[0] + (b[0] - a[0]) * i / 24, a[1] + (b[1] - a[1]) * i / 24))))
  side([-w, -h], [w, -h]); side([w, -h], [w, h]); side([w, h], [-w, h]); side([-w, h], [-w, -h])
  const tube = new THREE.Mesh(new THREE.TubeGeometry(path, 400, .018, 10, true), new THREE.MeshBasicMaterial({ color: new THREE.Color(values.edge).multiplyScalar(2.4) }))

  const stand = new THREE.Group()
  stand.add(screen, tube)
  scene.add(stand)

  const floor = -H / 2 - .35
  const mirror = new Reflector(new THREE.PlaneGeometry(60, 60), { textureWidth: 1920, textureHeight: 1080, color: 0x5a5a66 })
  mirror.rotation.x = -Math.PI / 2
  mirror.position.y = floor
  // Darkens the mirror towards the back, like a polished black floor.
  const shade = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.MeshBasicMaterial({ color: '#050508', transparent: true, opacity: .74 }))
  shade.rotation.x = -Math.PI / 2
  shade.position.y = floor + .002
  scene.add(mirror, shade)
  scene.fog = new THREE.Fog('#050508', 9, 20)

  let words
  if (values.title.trim()) {
    words = label(values.title, { size: .62, fit: 4.4, weight: 800, color: '#dddbe6' })
    words.position.set(0, floor + .5, 1.7)
    scene.add(words)
  }
  glow({ strength: .5, radius: .6, threshold: .85 })

  return (t) => {
    stand.rotation.y = -THREE.MathUtils.degToRad(values.turn) * ease(t, 0, duration, 1.25, .75)
    if (words) { words.position.x = words.geometry.parameters.width / 2 + ease(t, .4, 1.8, -3.9, -2.35); words.material.opacity = ease(t, .4, 1.4) }
    camera.position.set(ease(t, 0, duration, -.7, .5), .35, ease(t, 0, duration, 8.4, 7.2))
    camera.lookAt(0, -.15, 0)
  }
}
