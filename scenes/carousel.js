/*{"name":"Picture ring","engine":"three","description":"Pictures and clips on panels that circle around you.","duration":8,"files":["one","two","three","four"],"fields":[{"key":"turns","label":"Turns","kind":"number","default":"0.6","min":-2,"max":2},{"key":"tilt","label":"Tilt","kind":"number","default":"5","min":-25,"max":25},{"key":"back","label":"Background","kind":"color","default":"#07070c"}]}*/
export default async ({ THREE, scene, camera, values, files, duration, plane, ease }) => {
  const names = Object.keys(files), count = Math.max(8, names.length), far = 3.6
  scene.background = new THREE.Color(values.back)
  scene.fog = new THREE.Fog(values.back, 5.5, 11.5)
  const ring = new THREE.Group()
  for (let i = 0; i < count; i++) {
    const panel = await plane(names[i % names.length], { width: 2.35, height: 1.45, radius: .09, bend: .22, start: i * .4 })
    const a = i / count * Math.PI * 2
    panel.position.set(Math.sin(a) * far, (i % 2 ? .12 : -.12), Math.cos(a) * far)
    panel.rotation.y = a
    ring.add(panel)
  }
  const lean = new THREE.Group()
  lean.add(ring)
  lean.rotation.x = THREE.MathUtils.degToRad(values.tilt)
  lean.position.y = Math.sin(lean.rotation.x) * far * .75
  scene.add(lean)
  return (t) => {
    ring.rotation.y = -ease(t, -duration * .15, duration * 1.15) * values.turns * Math.PI * 2
    camera.position.set(0, 0, ease(t, 0, duration, 8.6, 7.6))
  }
}
