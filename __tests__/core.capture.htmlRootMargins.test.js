import { describe, it, expect, afterEach } from 'vitest'
import { snapdom } from '../src/index.js'

// The root element establishes a block formatting context: a margin of the body or of its
// first or last child stays inside <html>, whose box includes it. A capture of <html> zeroed
// those margins as if they collapsed through its edge (#426), and drew the page shifted up by
// them. Without the zeroing, its clone, an ordinary block in the SVG, let them collapse through
// and came out taller by the top margin, with a blank band at the bottom.

/** First and last row, at column x, whose pixel passes `pred`. */
function rows(canvas, x, pred) {
  const d = canvas.getContext('2d').getImageData(x, 0, 1, canvas.height).data
  let first = -1, last = -1
  for (let y = 0; y < canvas.height; y++) {
    if (pred(d[y * 4], d[y * 4 + 1], d[y * 4 + 2], d[y * 4 + 3])) {
      if (first < 0) first = y
      last = y
    }
  }
  return { first, last }
}
const isRed = (r, g, b, a) => r > 200 && g < 50 && b < 50 && a > 200
const isGreen = (r, g, b, a) => g > 100 && r < 50 && b < 50 && a > 200
const isBlue = (r, g, b, a) => b > 200 && r < 50 && g < 50 && a > 200

describe('capture of <html> with margins inside it', () => {
  const undo = []
  afterEach(() => { while (undo.length) undo.pop()() })

  /** A red block with a 30px top margin first in the body, a tall green one last, a blue box placed on the page. */
  function mountPage() {
    for (const c of [...document.body.children]) {
      const display = c.style.display
      c.style.display = 'none'
      undo.push(() => { c.style.display = display })
    }
    const red = document.createElement('div')
    red.style.cssText = 'margin-top:30px;height:40px;width:100px;background:rgb(255,0,0)'
    const green = document.createElement('div')
    green.style.cssText = 'margin-bottom:20px;height:1500px;width:100px;background:rgb(0,128,0)'
    // Its containing block is the page, so it never moved with the margins.
    const blue = document.createElement('div')
    blue.style.cssText = 'position:absolute;left:150px;top:100px;height:40px;width:40px;background:rgb(0,0,255)'
    document.body.prepend(red, green, blue)
    undo.push(() => { red.remove(); green.remove(); blue.remove() })
    const top = document.documentElement.getBoundingClientRect().top
    return {
      x: Math.round(red.getBoundingClientRect().left + 5),
      redTop: Math.round(red.getBoundingClientRect().top - top),
      greenBottom: Math.round(green.getBoundingClientRect().bottom - top),
      blueX: Math.round(blue.getBoundingClientRect().left + 5),
      blueTop: Math.round(blue.getBoundingClientRect().top - top),
    }
  }

  const opts = { embedFonts: false, scale: 1, dpr: 1 }

  it('draws the page where it is, at the page height', async () => {
    const page = mountPage()
    const canvas = await snapdom.toCanvas(document.documentElement, opts)
    expect(page.redTop).toBe(30)
    expect(page.blueTop).toBe(100)
    expect(rows(canvas, page.x, isRed).first).toBe(page.redTop)
    expect(rows(canvas, page.blueX, isBlue).first).toBe(page.blueTop)
    expect(rows(canvas, page.x, isGreen).last + 1).toBe(page.greenBottom)
    expect(canvas.height).toBe(document.documentElement.offsetHeight)
  })

  it('draws the page where it is under clip: viewport', async () => {
    const page = mountPage()
    const canvas = await snapdom.toCanvas(document.documentElement, { ...opts, clip: 'viewport' })
    expect(rows(canvas, page.x, isRed).first).toBe(page.redTop)
    expect(rows(canvas, page.blueX, isBlue).first).toBe(page.blueTop)
    expect(canvas.height).toBe(document.documentElement.clientHeight)
  })

  // A <html> that already forms a block formatting context keeps its own display: as flex, it
  // places <body> at its end, where flow-root would put it back on the left.
  it('keeps the display and layout of a <html> that is a flex container', async () => {
    const html = document.documentElement
    const style = html.getAttribute('style')
    html.style.display = 'flex'
    html.style.justifyContent = 'flex-end'
    undo.push(() => { if (style === null) html.removeAttribute('style'); else html.setAttribute('style', style) })
    const page = mountPage()
    expect(page.x).toBeGreaterThan(200)
    const canvas = await snapdom.toCanvas(html, opts)
    expect(rows(canvas, page.x, isRed).first).toBe(page.redTop)
    expect(rows(canvas, page.x, isGreen).last + 1).toBe(page.greenBottom)
    expect(rows(canvas, 10, isRed).first).toBe(-1)
    expect(canvas.height).toBe(html.offsetHeight)
  })

  it('draws the page where it is at the pinned border box', async () => {
    const page = mountPage()
    const canvas = await snapdom.toCanvas(document.documentElement, { ...opts, __pinned: true })
    expect(rows(canvas, page.x, isRed).first).toBe(page.redTop)
    expect(rows(canvas, page.blueX, isBlue).first).toBe(page.blueTop)
    expect(rows(canvas, page.x, isGreen).last + 1).toBe(page.greenBottom)
    expect(canvas.height).toBe(document.documentElement.offsetHeight)
  })
})
