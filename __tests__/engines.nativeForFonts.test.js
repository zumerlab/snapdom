// A shortcut that hands back pixels only (snapdom.toCanvas, toPng, ...) paints a capture with
// the native engine when its svg would carry a large font embed: an svg image decodes every
// embedded font on every raster, the native paint uses the fonts the page already holds.
// The draw API is stubbed at the CanvasRenderingContext2D seam the engine uses, as in
// engines.htmlInCanvas.test.js, so this runs the same on browsers with and without it. The
// native paint itself is checked in Chrome 157+ with scripts/live-parity.mjs.
import { describe, it, expect, afterEach, beforeEach } from 'vitest'
import { snapdom } from '../src/api/snapdom.js'
import { cache } from '../src/core/cache.js'

const GREEN = [0, 200, 0]
const proto = Object.getPrototypeOf(document.createElement('canvas').getContext('2d'))
const previous = Object.getOwnPropertyDescriptor(proto, 'drawElementImage')
let draws = 0
const mounted = []

/** The shipped API, painting green through the real 2D context. */
function stubDrawApi(draw = function (el, x, y, w, h) { this.fillStyle = 'rgb(0,200,0)'; this.fillRect(x, y, w, h) }) {
  Object.defineProperty(proto, 'drawElementImage', {
    configurable: true,
    writable: true,
    value(...args) { draws++; return draw.apply(this, args) },
  })
}

beforeEach(() => {
  draws = 0
  cache.resource.clear()
})

afterEach(() => {
  if (previous) Object.defineProperty(proto, 'drawElementImage', previous)
  else delete proto.drawElementImage
  while (mounted.length) mounted.pop().remove()
})

let serial = 0
/** A red card set in a webfont whose file is inlined in the stylesheet, `kb` KB of it. */
async function card(kb) {
  const family = `NativeFonts${++serial}`
  const style = document.createElement('style')
  style.textContent = `@font-face { font-family: "${family}"; src: url("data:font/woff2;base64,${'QUJD'.repeat(kb * 256)}") format("woff2"); }`
  document.head.appendChild(style)
  const el = document.createElement('div')
  el.style.cssText = `box-sizing:border-box;width:120px;height:60px;background:#e33;color:#fff;padding:8px;font-family:"${family}",sans-serif`
  el.textContent = 'native fonts'
  document.body.appendChild(el)
  mounted.push(style, el)
  // The page's own load of that file fails; the native engine waits for a settled document.
  await document.fonts.load(`16px "${family}"`, el.textContent).catch(() => {})
  for (let i = 0; i < 50 && document.fonts.status === 'loading'; i++) await new Promise((r) => setTimeout(r, 20))
  return el
}

const OPTS = { dpr: 1, embedFonts: true, burst: false }
const LARGE = 1200
const SMALL = 20

function centre(canvas) {
  return Array.from(canvas.getContext('2d', { willReadFrequently: true })
    .getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data.slice(0, 3))
}
const isRed = ([r, g, b]) => r > 150 && g < 120 && b < 120

describe('a pixels-only shortcut with a large font embed', () => {
  it('toCanvas is painted by the native engine', async () => {
    stubDrawApi()
    const canvas = await snapdom.toCanvas(await card(LARGE), OPTS)

    expect(draws).toBe(1)
    expect(centre(canvas)).toEqual(GREEN)
    expect(canvas.width).toBe(120)
    expect(canvas.height).toBe(60)
  })

  it('toPng, toJpg, toWebp, a raster toBlob and download formats are too', async () => {
    stubDrawApi()
    const el = await card(LARGE)

    expect((await snapdom.toPng(el, OPTS)).src.startsWith('data:image/png')).toBe(true)
    expect(draws).toBe(1)
    await snapdom.toJpg(el, OPTS)
    expect(draws).toBe(2)
    await snapdom.toWebp(el, OPTS)
    expect(draws).toBe(3)
    expect((await snapdom.toBlob(el, { ...OPTS, type: 'png' })).type).toBe('image/png')
    expect(draws).toBe(4)
  })

  it('falls back to svg, fonts embedded, when the native paint fails', async () => {
    stubDrawApi(() => { throw new Error('no paint record') })
    const canvas = await snapdom.toCanvas(await card(LARGE), OPTS)

    expect(draws).toBe(1)
    expect(isRed(centre(canvas))).toBe(true)
  })
})

describe('burst shares one memo between snapdom(el) and the pixels-only shortcuts', () => {
  const MEMO = { dpr: 1, embedFonts: true }

  it('never serves the native bitmap to a call that can be asked for the svg', async () => {
    stubDrawApi()
    const el = await card(LARGE)

    expect(centre(await snapdom.toCanvas(el, MEMO))).toEqual(GREEN)
    expect(draws).toBe(1)
    // Unchanged: the bitmap is the memo of the next pixels-only call.
    expect(centre(await snapdom.toCanvas(el, MEMO))).toEqual(GREEN)
    expect(draws).toBe(1)

    const result = await snapdom(el, MEMO)
    expect(result.url.startsWith('data:image/svg+xml')).toBe(true)
    expect(draws).toBe(1)

    // And the svg capture is a memo any call can be served.
    expect(await snapdom(el, MEMO)).toBe(result)
    expect(isRed(centre(await snapdom.toCanvas(el, MEMO)))).toBe(true)
    expect(draws).toBe(1)
  })
})

describe('captures that stay on the svg engine', () => {
  const stays = async (run, kb = LARGE) => {
    stubDrawApi()
    const out = await run(await card(kb))
    expect(draws).toBe(0)
    return out
  }

  it('a small font embed: the svg engine is the faster one', async () => {
    const canvas = await stays((el) => snapdom.toCanvas(el, OPTS), SMALL)
    expect(isRed(centre(canvas))).toBe(true)
  })

  it('snapdom(el): its result can still be asked for the svg', async () => {
    const result = await stays((el) => snapdom(el, OPTS))
    expect(result.url.startsWith('data:image/svg+xml')).toBe(true)
    expect(isRed(centre(await result.toCanvas()))).toBe(true)
    expect(draws).toBe(0)
  })

  it('toBlob with no raster format, toSvg and toRaw', async () => {
    const blob = await stays((el) => snapdom.toBlob(el, OPTS))
    expect(blob.type).toBe('image/svg+xml')
    await stays((el) => snapdom.toSvg(el, OPTS))
    await stays((el) => snapdom.toRaw(el, OPTS))
  })

  it("engine: 'svg'", async () => {
    await stays((el) => snapdom.toCanvas(el, { ...OPTS, engine: 'svg' }))
  })

  it('a capture with plugins, which read the embed off ctx.artifacts', async () => {
    await stays((el) => snapdom.toCanvas(el, { ...OPTS, plugins: [{ name: 'reads-artifacts' }] }))
  })

  it('localFonts: the page may not hold those fonts', async () => {
    await stays((el) => snapdom.toCanvas(el, {
      ...OPTS,
      localFonts: [{ family: 'NotOnThePage', src: 'data:font/woff2;base64,QUJD', weight: 400 }],
    }))
  })

  it('embedFonts: false', async () => {
    await stays((el) => snapdom.toCanvas(el, { ...OPTS, embedFonts: false }))
  })

  it('options the native engine does not paint (an output width)', async () => {
    stubDrawApi()
    const canvas = await snapdom.toCanvas(await card(LARGE), { ...OPTS, width: 240 })
    expect(draws).toBe(0)
    expect(canvas.width).toBe(240)
    expect(isRed(centre(canvas))).toBe(true)
  })
})

describe('a browser without drawElementImage', () => {
  it('captures exactly as before', async () => {
    delete proto.drawElementImage
    if (typeof proto.drawElementImage === 'function') return // inherited from further up: cannot be removed here
    const canvas = await snapdom.toCanvas(await card(LARGE), OPTS)
    expect(isRed(centre(canvas))).toBe(true)
  })
})
