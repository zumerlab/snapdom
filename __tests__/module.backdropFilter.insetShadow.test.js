import { describe, it, expect, afterEach, onTestFinished } from 'vitest'
import { snapdom } from '../src/index.js'
import { page } from 'vitest/browser'
import { isSafari } from '../src/utils/browser.js'

// An inset box-shadow paints with the element's background, above its backdrop. The frost
// layers are negative-z children of the element, which paint above its own box-shadow, so an
// inset shadow left on the element ends up under the frost: a frosted pill lost its 1px ring.

/** A frosted box over dark stripes with a 3px white inset ring and a yellow outer ring. */
function mount(extra = '') {
  const root = document.createElement('div')
  root.style.cssText = 'position:relative;width:200px;height:80px;background:repeating-linear-gradient(90deg,#123 0 6px,#246 6px 12px)'
  root.innerHTML = '<div id="pill" style="position:absolute;left:30px;top:20px;width:140px;height:40px;' +
    `backdrop-filter:blur(8px);box-shadow:inset 0 0 0 3px #fff, 0 0 0 6px #ff0;${extra}"></div>`
  document.body.appendChild(root)
  return root
}

const rgbAt = (canvas, x, y) => [...canvas.getContext('2d').getImageData(x, y, 1, 1).data].slice(0, 3)

describe('backdrop-filter with box-shadow', () => {
  let root
  afterEach(() => root?.remove())

  it('paints the inset shadow above the frost', async () => {
    root = mount()
    const canvas = await snapdom.toCanvas(root, { embedFonts: false, scale: 1, dpr: 1 })
    // 1px inside the pill's left edge, inside the 3px ring
    expect(rgbAt(canvas, 31, 40)).toEqual([255, 255, 255])
    // The middle of the pill is the frost, exactly as without the shadows.
    root.querySelector('#pill').style.boxShadow = 'none'
    const bare = await snapdom.toCanvas(root, { embedFonts: false, scale: 1, dpr: 1 })
    expect(rgbAt(canvas, 100, 40)).toEqual(rgbAt(bare, 100, 40))
  })

  it('keeps the outer shadow outside the box', async () => {
    root = mount()
    const canvas = await snapdom.toCanvas(root, { embedFonts: false, scale: 1, dpr: 1 })
    expect(rgbAt(canvas, 27, 40)).toEqual([255, 255, 0])
  })

  it('paints the inset shadow inside a border, above the frost', async () => {
    root = mount('border:2px solid #f00')
    const canvas = await snapdom.toCanvas(root, { embedFonts: false, scale: 1, dpr: 1 })
    expect(rgbAt(canvas, 31, 40)).toEqual([255, 0, 0])
    expect(rgbAt(canvas, 33, 40)).toEqual([255, 255, 255])
  })

  it('rounds the inset shadow to the padding box inside a border', async () => {
    root = mount('border:6px solid #f00;border-radius:20px')
    const canvas = await snapdom.toCanvas(root, { embedFonts: false, scale: 1, dpr: 1 })
    // The padding box starts at (36, 26) with a 14px corner radius, so this pixel, 12px from
    // that corner's center (50, 40), lies in the 3px ring. With the outer 20px radius it would
    // fall outside the layer.
    expect(rgbAt(canvas, 41, 31)).toEqual([255, 255, 255])
  })
  // The frosted box against the same box without backdrop-filter. Their background is opaque,
  // so the frost under it cannot show and only the shadows, border and corners are compared.
  const VARIANTS = {
    'inset, then outer': 'box-shadow:inset 0 0 0 3px #fff, 0 0 0 4px #ff0',
    'outer, then inset': 'box-shadow:0 0 0 4px #ff0, inset 0 0 0 3px #fff',
    'two insets': 'box-shadow:inset 0 0 0 2px #fff, inset 0 0 0 5px #f0f',
    'inset with blur and spread': 'box-shadow:inset 0 0 6px 2px #fff',
    'inset with negative spread': 'box-shadow:inset 0 6px 4px -2px #fff',
    'inset with a var() color': '--ring:#0ff;box-shadow:inset 0 0 0 3px var(--ring)',
    'elliptical radii and a border': 'border:4px solid #f00;border-radius:30px / 12px;box-shadow:inset 0 0 0 3px #fff',
    '50% radius, unequal borders': 'border:solid #f00;border-width:2px 10px 6px 0;border-radius:50%;box-shadow:inset 0 0 0 3px #fff',
    'calc() radius and a border': 'border:6px solid #f00;border-radius:calc(10px + 5%);box-shadow:inset 0 0 0 3px #fff',
    'content over the ring': 'box-shadow:inset 0 0 0 6px #fff',
    'a border, overflow hidden': 'border:4px solid #f00;overflow:hidden;box-shadow:inset 0 0 0 3px #fff',
    'a border, overflow clip': 'border:4px solid #f00;overflow:clip;box-shadow:inset 0 0 0 3px #fff',
    'a border, overflow auto': 'border:4px solid #f00;overflow:auto;box-shadow:inset 0 0 0 3px #fff',
  }

  // WebKit captures a blurred inset shadow without backdrop-filter fainter than it paints it
  // (146 against 81 in red 2px inside the edge), while the frosted box matches the page, so the
  // plain box is no reference there.
  const plainDiffers = (name) => isSafari() && name === 'inset with blur and spread'

  for (const [name, style] of Object.entries(VARIANTS)) {
    it.skipIf(plainDiffers(name))(`matches the box without backdrop-filter: ${name}`, async () => {
      root = document.createElement('div')
      root.style.cssText = 'position:relative;width:420px;height:110px;background:repeating-linear-gradient(90deg,#123 0 6px,#246 6px 12px)'
      const box = (left, bf) => `<div style="position:absolute;left:${left}px;top:25px;width:140px;height:60px;` +
        `background:#468;${bf ? 'backdrop-filter:blur(6px);' : ''}${style}">` +
        '<div style="position:absolute;left:0;top:0;width:24px;height:16px;background:#0c0"></div></div>'
      // 216px apart, a whole number of stripe periods, so the windows see the same stripes.
      root.innerHTML = box(25, true) + box(241, false)
      document.body.appendChild(root)
      const canvas = await snapdom.toCanvas(root, { embedFonts: false, scale: 1, dpr: 1 })
      const ctx = canvas.getContext('2d')
      // Each box with 15px around it, for the outer shadows.
      const a = ctx.getImageData(10, 10, 185, 90).data
      const b = ctx.getImageData(226, 10, 185, 90).data
      let differing = 0
      for (let i = 0; i < a.length; i += 4) {
        if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 8) differing++
      }
      // A ring drawn under the frost, with the wrong corners or over the content, or a border
      // cut off, differs in hundreds.
      expect(differing).toBeLessThanOrEqual(4)
    })
  }

  // Against the page itself. The comparisons above go through snapdom on both sides, so a fault
  // they share stays hidden: a border moved onto the layer of an element that clips its content
  // was cut off at the padding box in both. brightness(1) changes no pixel, so the page's own
  // screenshot is the reference in every engine, though headless Firefox and WebKit paint no
  // backdrop-filter in theirs, and the frost's edge under the border (which the capture leaves
  // out, see insertFrost) does not count. Skipped in WebKit, whose capture of these boxes differs
  // from its screenshot in about 200 pixels even without backdrop-filter.
  const LIVE = {
    'a ring and a radius': 'border:4px solid #f00;border-radius:16px;box-shadow:inset 0 0 0 3px #fff',
    'a dashed border': 'border:4px dashed #f00',
    'a border, overflow hidden': 'border:4px solid #f00;overflow:hidden',
    'a border, overflow clip': 'border:4px solid #f00;overflow:clip',
    'a border, overflow auto': 'border:4px solid #f00;overflow:auto',
  }

  for (const [name, style] of Object.entries(LIVE)) {
    it.skipIf(isSafari())(`matches the page: ${name}`, async () => {
      const viewport = [window.innerWidth, window.innerHeight]
      await page.viewport(400, 300)
      onTestFinished(() => page.viewport(...viewport))
      root = document.createElement('div')
      root.style.cssText = 'position:relative;width:240px;height:130px;background:repeating-linear-gradient(135deg,#e33 0 8px,#36e 8px 16px)'
      // An opaque background: the frost under it does not count, only what paints around it.
      root.innerHTML = '<div style="position:absolute;left:30px;top:30px;width:160px;height:60px;' +
        `background:#28508c;backdrop-filter:brightness(1);${style}"></div>`
      document.body.appendChild(root)
      const shot = await page.screenshot({ element: root, base64: true })
      const live = new Image()
      live.src = 'data:image/png;base64,' + shot.base64
      await live.decode()
      const capture = await snapdom.toCanvas(root, { embedFonts: false, scale: 1, dpr: 1 })
      const canvas = document.createElement('canvas')
      canvas.width = 240
      canvas.height = 130
      const ctx = canvas.getContext('2d')
      ctx.drawImage(live, 0, 0, 240, 130)
      // The box and 6px around it: the stripes further out are not frosted either way.
      const a = ctx.getImageData(24, 24, 192, 72).data
      ctx.drawImage(capture, 0, 0, 240, 130)
      const b = ctx.getImageData(24, 24, 192, 72).data
      let differing = 0
      for (let i = 0; i < a.length; i += 4) {
        if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 8) differing++
      }
      expect(differing).toBeLessThanOrEqual(4)
    })
  }
})
