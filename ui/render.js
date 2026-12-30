import { DesignFrame } from './design.js'
import { SceneFrame } from './scene.js'

const frame = new DesignFrame(1920, 1080)
document.body.append(frame.element)

/** Lay a design out at a moment. The answer describes how it looks, so equal ones need one picture. */
window.draw = async ({ design, placed, time, width, height }) => {
  frame.size(width, height)
  await frame.show(design, placed.values, placed.duration)
  frame.seek(time)
  // Reading a size makes the browser lay the page out now.
  frame.element.contentDocument.body.getBoundingClientRect()
  return frame.look()
}

let scene
window.endScene = () => { scene?.remove(); scene = null }
window.startScene = async (job) => {
  window.endScene()
  scene = new SceneFrame()
  Object.assign(scene.element.style, { width: `${job.width}px`, height: `${job.height}px` })
  document.body.append(scene.element)
  await scene.start(job)
}
window.sceneFrame = (time) => scene.picture(time)
