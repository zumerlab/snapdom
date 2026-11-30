import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../src/utils/browser', { spy: true })
import * as browser from '../src/utils/browser'
import { toCanvas } from '../src/exporters/toCanvas.js'

const ONE_BY_ONE_PNG =
  'data:image/png;base64,' +
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='

beforeEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

afterEach(() => {
  document.body.innerHTML = ''
})

// On Safari, the outer SVG can decode before embedded images have painted.
describe('toCanvas — #394 Safari compositing wait', () => {
  it('does NOT append the <img> on non-Safari (no speed cost)', async () => {
    vi.mocked(browser.isSafari).mockReturnValue(false)
    const appendSpy = vi.spyOn(HTMLBodyElement.prototype, 'appendChild')
    await toCanvas(ONE_BY_ONE_PNG, { scale: 1, dpr: 1 })
    // Realm-safe: the decode <img> belongs to the throwaway decode frame's document, so the
    // main realm's HTMLImageElement is not in its prototype chain.
    const appendedImgs = appendSpy.mock.calls.filter(c => c[0]?.tagName === 'IMG')
    expect(appendedImgs.length).toBe(0)
  })

  it('appends the <img> offscreen and removes it on Safari', async () => {
    vi.mocked(browser.isSafari).mockReturnValue(true)
    const appendSpy = vi.spyOn(HTMLBodyElement.prototype, 'appendChild')
    const imgCountBefore = document.querySelectorAll('img').length
    const canvas = await toCanvas(ONE_BY_ONE_PNG, { scale: 1, dpr: 1 })
    const imgCountAfter = document.querySelectorAll('img').length

    const appendedImgs = appendSpy.mock.calls.filter(c => c[0]?.tagName === 'IMG')
    expect(appendedImgs.length).toBe(1)
    // The appended img has offscreen positioning so it doesn't flash
    const appended = appendedImgs[0][0]
    expect(appended.style.position).toBe('fixed')
    expect(appended.style.left).toBe('-99999px')

    // And it was removed before return (no DOM leak)
    expect(imgCountAfter).toBe(imgCountBefore)
    expect(canvas).toBeInstanceOf(HTMLCanvasElement)
  })

  it('repaints when a CSS background disappears but the first draw still has ink (#330)', async () => {
    vi.mocked(browser.isSafari).mockReturnValue(true)
    const width = 64, height = 48
    const tile = document.createElement('canvas')
    tile.width = tile.height = 1
    const tileCtx = tile.getContext('2d')
    tileCtx.fillStyle = '#0f0'
    tileCtx.fillRect(0, 0, 1, 1)
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
      '<foreignObject width="100%" height="100%">' +
      `<div xmlns="http://www.w3.org/1999/xhtml" style="width:${width}px;height:${height}px;` +
      `background:#f00 url('${tile.toDataURL()}') right / 50% 100% no-repeat"></div>` +
      '</foreignObject></svg>'
    const output = document.createElement('canvas')
    const nativeDraw = CanvasRenderingContext2D.prototype.drawImage
    let firstOutputDraw = true
    let dropBackground = false
    // Emulate one incomplete SVG raster at the first full-size draw. Keep the red half
    // in both the real output and the following probe so an alpha-only check passes.
    const draw = vi.spyOn(CanvasRenderingContext2D.prototype, 'drawImage').mockImplementation(function (image, ...args) {
      if (image.tagName !== 'IMG' || image.naturalWidth !== width || image.naturalHeight !== height) {
        return nativeDraw.call(this, image, ...args)
      }
      if (this.canvas === output && firstOutputDraw) {
        firstOutputDraw = false
        dropBackground = true
        requestAnimationFrame(() => { dropBackground = false })
      }
      if (!dropBackground) return nativeDraw.call(this, image, ...args)
      this.save()
      const clip = new Path2D()
      clip.rect(0, 0, width / 2, this.canvas.height)
      this.clip(clip)
      try { nativeDraw.call(this, image, ...args) } finally { this.restore() }
    })
    try {
      const canvas = await toCanvas(`data:image/svg+xml,${encodeURIComponent(svg)}`, { canvas: output, dpr: 1 })
      const ctx = canvas.getContext('2d')
      expect([...ctx.getImageData(width / 4, height / 2, 1, 1).data]).toEqual([255, 0, 0, 255])
      const [r, g, b, a] = ctx.getImageData(width * 3 / 4, height / 2, 1, 1).data
      expect(g).toBeGreaterThan(245)
      expect(r + b).toBeLessThan(8)
      expect(a).toBe(255)
    } finally {
      draw.mockRestore()
    }
  })
})
