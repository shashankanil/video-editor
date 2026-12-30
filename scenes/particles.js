/*{"name":"Light tunnel","engine":"three","description":"Thousands of sparks rushing past. Good behind a title.","duration":6,"files":[],"fields":[{"key":"near","label":"Main colour","kind":"color","default":"#ff3b5c"},{"key":"far","label":"Second colour","kind":"color","default":"#2de2ff"},{"key":"speed","label":"Speed","kind":"number","default":"6","min":1,"max":20},{"key":"count","label":"Sparks","kind":"number","default":"2600","min":200,"max":8000}]}*/
export default ({ THREE, scene, camera, values, random, glow }) => {
  const count = Math.round(values.count), depth = 44
  const sparks = new THREE.InstancedMesh(new THREE.CylinderGeometry(.006, .006, 1, 5).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial(), count)
  const a = new THREE.Color(values.near), b = new THREE.Color(values.far)
  const all = Array.from({ length: count }, (_, i) => {
    const angle = random(i) * Math.PI * 2, r = .7 + random(i + .3) ** 1.6 * 5
    sparks.setColorAt(i, (random(i + .7) > .32 ? a : b).clone().multiplyScalar(.5 + random(i + .9) * 2.2))
    return { x: Math.cos(angle) * r, y: Math.sin(angle) * r, z: random(i + .5) * depth, speed: .6 + random(i + .2) * .8, long: .15 + random(i + .4) * .7 }
  })
  scene.add(sparks)
  scene.fog = new THREE.Fog('#050508', 8, 40)
  camera.fov = 62
  camera.updateProjectionMatrix()
  glow({ strength: .55, radius: .6, threshold: .4 })
  const place = new THREE.Matrix4()
  return (t) => {
    all.forEach((s, i) => {
      place.makeScale(1, 1, s.long * (1 + values.speed / 8))
      place.setPosition(s.x, s.y, ((s.z + t * values.speed * s.speed) % depth) - depth + 6)
      sparks.setMatrixAt(i, place)
    })
    sparks.instanceMatrix.needsUpdate = true
    camera.rotation.z = t * .05
    camera.position.set(Math.sin(t * .5) * .25, Math.cos(t * .4) * .2, 6)
  }
}
