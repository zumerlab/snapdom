import { loadPlugin } from '../../demo-runtime.js'

const source = document.querySelector('#stream-source')
const output = document.querySelector('#stream-output')
const stats = document.querySelector('#stream-stats')
const toggle = document.querySelector('#stream-toggle')
const patches = document.querySelector('#stream-patches')
const points = source.querySelectorAll('b')
const clock = source.querySelector('time')
let live, timer, visible, paused = false, generation = 0
let seconds = 0

for (const button of document.querySelectorAll('[data-point]')) {
  button.onclick = () => {
    const score = points[button.dataset.point]
    score.textContent = Number(score.textContent) + 1
  }
}
document.querySelector('#stream-reset').onclick = () => {
  points[0].textContent = 0
  points[1].textContent = 0
}

function paint({ canvas, rects, full, ms, reason }) {
  if (output.firstChild !== canvas) output.replaceChildren(canvas)
  for (const mark of output.querySelectorAll('i')) mark.remove()
  let pixels = 0
  for (const { x, y, width, height } of rects) {
    const mark = document.createElement('i')
    mark.style.cssText = `left:${100*x/canvas.width}%;top:${100*y/canvas.height}%;width:${100*width/canvas.width}%;height:${100*height/canvas.height}%`
    output.append(mark)
    pixels += width * height
  }
  const area = (100 * pixels / (canvas.width * canvas.height)).toFixed(1)
  stats.textContent = `${full ? 'Full frame · ' + reason : 'Patch'} · ${area}% redrawn · ${ms.toFixed(1)} ms · ${canvas.width} × ${canvas.height} px`
}

async function sync() {
  const id = ++generation
  live?.stop()
  clearInterval(timer)
  if (!visible || paused) {
    toggle.disabled = false
    toggle.textContent = 'Resume stream'
    stats.textContent = 'Paused · the canvas holds the last frame.'
    return
  }
  toggle.disabled = true
  const fail = error => {
    if (id !== generation) return
    clearInterval(timer)
    paused = true
    stats.textContent = error.message || String(error)
    toggle.textContent = 'Retry stream'
    toggle.disabled = false
  }
  try {
    const { stream } = await loadPlugin('stream')
    if (id !== generation) return
    live = stream(source, { patches: patches.checked, onFrame: paint, onError: fail })
    await live.ready
    if (id !== generation) return
    toggle.textContent = 'Pause stream'
    toggle.disabled = false
    timer = setInterval(() => {
      seconds++
      clock.textContent = [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':')
    }, 1000)
  } catch (error) { fail(error) }
}

toggle.onclick = () => { paused = !paused; sync() }
patches.onchange = sync
new IntersectionObserver(([entry]) => {
  visible = entry.isIntersecting
  sync()
}).observe(document.querySelector('#stream-demo'))
addEventListener('pagehide', () => { generation++; live?.stop(); clearInterval(timer) })
addEventListener('pageshow', e => { if (e.persisted) sync() })
