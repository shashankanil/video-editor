/*{"name":"Neon sign","engine":"three","description":"A word in glass tubes that flickers on against a dark wall.","duration":5,"files":[],"fields":[{"key":"words","label":"Words","kind":"text","default":"OPEN LATE"},{"key":"color","label":"Tubes","kind":"color","default":"#ff3b5c"},{"key":"line","label":"Underline","kind":"color","default":"#2de2ff"}]}*/
export default async ({ THREE, scene, camera, values, duration, glow, ease, random }) => {
  const { FontLoader } = await import('three/addons/loaders/FontLoader.js')
  const font = new FontLoader().parse(await (await fetch(new URL('./lib/three/font.json', document.baseURI))).json())
  const sign = new THREE.Group()
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(40, 24, 1, 1), new THREE.MeshStandardMaterial({ color: '#23232d', roughness: .62, metalness: .1 }))
  wall.position.z = -.35
  // Panel lines, so the light has something to fall across.
  for (let i = -9; i <= 9; i++) { const seam = new THREE.Mesh(new THREE.BoxGeometry(.025, 24, .02), new THREE.MeshStandardMaterial({ color: '#0d0d12' })); seam.position.set(i * 1.15, 0, -.34); scene.add(seam) }
  scene.add(wall, sign)
  scene.environmentIntensity = .06

  // Each letter's outline becomes a tube.
  const letters = []
  let x = 0
  for (const letter of values.words) {
    const shapes = font.generateShapes(letter, 1), width = (font.data.glyphs[letter]?.ha ?? 500) / font.data.resolution
    const tubes = []
    for (const shape of shapes) for (const line of [shape, ...shape.holes]) {
      const points = line.getSpacedPoints(90).slice(0, -1).map((p) => new THREE.Vector3(p.x + x, p.y, 0))
      if (points.length > 4) tubes.push(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points, true), 180, .026, 8, true), new THREE.MeshBasicMaterial()))
    }
    if (tubes.length) letters.push(tubes)
    sign.add(...tubes)
    x += width + .06
  }
  const under = new THREE.Mesh(new THREE.CapsuleGeometry(.016, x, 6, 10).rotateZ(Math.PI / 2), new THREE.MeshBasicMaterial())
  under.position.set(x / 2, -.36, 0)
  sign.add(under)
  const size = Math.min(1.35, 5.3 / x)
  sign.scale.setScalar(size)
  sign.position.set(-x * size / 2, -.28 * size, 0)

  const lamps = [[values.color, -1.6], [values.color, 1.6]].map(([c, at]) => { const l = new THREE.PointLight(c, 0, 9, 1.6); l.position.set(at, .25, .7); scene.add(l); return l })
  const low = new THREE.PointLight(values.line, 0, 6, 1.7); low.position.set(0, -.9, .6); scene.add(low)
  glow({ strength: .75, radius: .7, threshold: .6 })

  const on = (t, n) => { const start = .35 + n * .16, d = t - start; return d < 0 ? .03 : d < .5 ? (random(Math.floor(t * 22) + n * 31) > .45 ? 1 : .12) : .96 + .04 * Math.sin(t * 40 + n) }
  const color = new THREE.Color(values.color), line = new THREE.Color(values.line)
  return (t) => {
    let sum = 0
    letters.forEach((tubes, n) => { const l = on(t, n); sum += l; for (const tube of tubes) tube.material.color.copy(color).multiplyScalar(.1 + l * 3) })
    for (const lamp of lamps) lamp.intensity = 7 * sum / letters.length
    const u = on(t, letters.length + 1)
    under.material.color.copy(line).multiplyScalar(.1 + u * 1.15)
    low.intensity = u * 1.8
    camera.position.set(ease(t, 0, duration, -1.1, .7), .12, ease(t, 0, duration, 6.6, 5.7))
    camera.lookAt(0, 0, 0)
  }
}
