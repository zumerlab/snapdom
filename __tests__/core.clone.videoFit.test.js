// cloneVideo keeps the video's object-fit and object-position. The fit comes from a stylesheet,
// not an inline style: an inline style on the <video> is copied to the <img> and hid the bug.
// The box is square and the picture is not, so cover, contain and fill paint different pixels.
//
// Proven to fail: `img.style.objectFit = 'contain'` in cloneVideo turns the cover and fill arms
// red. The left-top arm guards object-position, which reaches the img through the class rule.
// Without the inline fit the pixel arms still pass (the class carries it today); the inline
// arms fail.
import { describe, it, expect, beforeAll, afterEach } from 'vitest'
import { snapdom } from '../src/index.js'

const BOX = 120

function solid(w, h, color) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')
  ctx.fillStyle = color
  ctx.fillRect(0, 0, w, h)
  return c
}

// A ~300ms all-blue 160x90 clip, recorded in-browser so the suite needs no fixture.
async function recordBlueClip() {
  const c = solid(160, 90, 'rgb(0,0,255)')
  const rec = new MediaRecorder(c.captureStream(30))
  const chunks = []
  rec.ondataavailable = (e) => chunks.push(e.data)
  const stopped = new Promise((r) => { rec.onstop = r })
  rec.start()
  const ctx = c.getContext('2d')
  const t0 = performance.now()
  while (performance.now() - t0 < 300) {
    ctx.fillRect(0, 0, 160, 90)
    await new Promise((r) => requestAnimationFrame(r))
  }
  rec.stop()
  await stopped
  return URL.createObjectURL(new Blob(chunks, { type: rec.mimeType }))
}

const once = (el, ev) => new Promise((resolve, reject) => {
  el.addEventListener(ev, resolve, { once: true })
  el.addEventListener('error', () => reject(new Error(`video error ${el.error?.code}`)), { once: true })
  setTimeout(() => reject(new Error(`timed out waiting for ${ev}`)), 8000)
})

/** Whether the pixel at (x, y) is the picture's color (red poster or blue frame), not the
 *  white capture background a letterbox bar leaves. */
function isPicture(canvas, x, y) {
  const [r, g, b] = canvas.getContext('2d').getImageData(x, y, 1, 1).data
  return (r > 180 && g < 80 && b < 80) || (b > 180 && r < 80 && g < 80)
}

describe('cloneVideo — object-fit and object-position', () => {
  let clipUrl
  let wrap

  beforeAll(async () => { clipUrl = await recordBlueClip() })
  afterEach(() => wrap?.remove())

  function mount(css) {
    wrap = document.createElement('div')
    const style = document.createElement('style')
    style.textContent = `.fit-under-test { display: block; width: ${BOX}px; height: ${BOX}px; ${css} }`
    const video = document.createElement('video')
    video.className = 'fit-under-test'
    video.muted = true
    wrap.append(style, video)
    document.body.appendChild(wrap)
    return video
  }

  async function mountFrame(css) {
    const video = mount(css)
    video.preload = 'auto'
    video.src = clipUrl
    await once(video, 'loadeddata')
    video.currentTime = 0.1
    await once(video, 'seeked')
    return video
  }

  async function mountPoster(css) {
    const video = mount(css)
    video.preload = 'none'
    // A portrait poster (90x160) in the square box: contain leaves bars left and right.
    video.setAttribute('poster', solid(90, 160, 'rgb(255,0,0)').toDataURL())
    const probe = new Image()
    probe.src = video.poster
    await probe.decode()
    return video
  }

  const capture = (video) => snapdom.toCanvas(video, { burst: false, scale: 1, dpr: 1, backgroundColor: '#fff' })

  it('object-fit: cover on the poster fills the box', async () => {
    const canvas = await capture(await mountPoster('object-fit: cover;'))
    expect(isPicture(canvas, 2, BOX / 2)).toBe(true)
    expect(isPicture(canvas, BOX - 3, BOX / 2)).toBe(true)
  }, 15000)

  it('object-fit: fill on the current frame fills the box', async () => {
    const canvas = await capture(await mountFrame('object-fit: fill;'))
    expect(isPicture(canvas, BOX / 2, 2)).toBe(true)
    expect(isPicture(canvas, BOX / 2, BOX - 3)).toBe(true)
  }, 15000)

  it('object-position: left top puts the letterbox bar below the frame only', async () => {
    const canvas = await capture(await mountFrame('object-fit: contain; object-position: left top;'))
    // 160x90 contained in 120x120: the frame is 120x67.5, at the top.
    expect(isPicture(canvas, BOX / 2, 2)).toBe(true)
    expect(isPicture(canvas, BOX / 2, BOX - 3)).toBe(false)
  }, 15000)

  // The default-style probe reads `fill` for a video, so the class already carries its fit,
  // contain included. The inline value is what keeps the img off its own `fill` default if the
  // probe ever reads the video default (contain) and drops it from the class: pinned here.
  it.each([['cover', 'object-fit: cover;'], ['fill', 'object-fit: fill;'], ['contain', '']])(
    'writes the video\'s computed fit inline on the img (%s)', async (fit, css) => {
      const video = await mountPoster(css)
      expect(getComputedStyle(video).objectFit).toBe(fit)
      const result = await snapdom(video, { burst: false })
      const svg = new DOMParser().parseFromString(decodeURIComponent(result.url.split(',')[1]), 'image/svg+xml')
      const img = svg.getElementsByTagNameNS('http://www.w3.org/1999/xhtml', 'img')[0]
      expect(img.style.objectFit).toBe(fit)
    }, 15000)

  it('keeps the default contain of an unstyled video', async () => {
    const canvas = await capture(await mountFrame(''))
    // Centered 120x67.5 frame: bars above and below.
    expect(isPicture(canvas, BOX / 2, BOX / 2)).toBe(true)
    expect(isPicture(canvas, BOX / 2, 2)).toBe(false)
    expect(isPicture(canvas, BOX / 2, BOX - 3)).toBe(false)
  }, 15000)
})
