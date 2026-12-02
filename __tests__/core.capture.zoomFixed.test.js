// A fixed or stuck box on a page under `zoom`: its rects are in window pixels, the capture in
// the root's own. It was drawn 300px low and 60px tall for 48 on `html { zoom: 1.25 }` (#595).
// WebKit has no currentCSSZoom and reports other rects there; its zoomed pages are not covered.
import { afterEach, describe, expect, it } from 'vitest'
import { snapdom } from '../src/index.js'

let frame
afterEach(() => { frame?.remove(); frame = null })

const RED = [220, 30, 30], GREEN = [30, 160, 60]
const page = async (css, header) => {
  frame = document.createElement('iframe')
  frame.style.cssText = 'width:400px;height:600px;border:0'
  frame.srcdoc = '<!doctype html><html><head><style>body{margin:0;height:4000px;background:rgb(150,200,250)}' +
    `.child{width:100px;height:20px;margin-left:200px;background:rgb(30,160,60)}${css}</style></head><body>${header}</body></html>`
  await new Promise(resolve => { frame.onload = resolve; document.body.appendChild(frame) })
  const doc = frame.contentDocument
  doc.defaultView.scrollTo(0, 1500)
  return doc
}
const reader = (canvas) => (x, y) => [...canvas.getContext('2d').getImageData(x, y, 1, 1).data].slice(0, 3)
const HEADER = '<div class="header"><div class="child"></div></div>'
const OPTIONS = { dpr: 1, embedFonts: false, cache: 'disabled' }

describe.skipIf(!('currentCSSZoom' in Element.prototype))('fixed and sticky boxes under zoom', () => {
  for (const position of ['fixed', 'sticky']) {
    it(`a ${position} header on a zoomed page stays at the top of a viewport clip`, async () => {
      const doc = await page(`html{zoom:1.25}.header{position:${position};top:0;left:0;right:0;height:48px;background:rgb(220,30,30)}`, HEADER)
      const canvas = await snapdom.toCanvas(doc.documentElement, { ...OPTIONS, clip: 'viewport' })
      const px = reader(canvas)
      expect([canvas.width, canvas.height]).toEqual([320, 480])
      expect(px(10, 2)).toEqual(RED)
      expect(px(10, 46)).toEqual(RED)
      expect(px(10, 50)).not.toEqual(RED)
      expect(px(10, 300)).not.toEqual(RED)
      expect(px(250, 10)).toEqual(GREEN)
    })
  }

  it('a fixed header on a zoomed page sits at the window in a full capture', async () => {
    const doc = await page('html{zoom:1.25}.header{position:fixed;top:0;left:0;right:0;height:48px;background:rgb(220,30,30)}', HEADER)
    const px = reader(await snapdom.toCanvas(doc.documentElement, OPTIONS))
    expect(px(10, 1202)).toEqual(RED)
    expect(px(10, 1246)).toEqual(RED)
    expect(px(10, 1250)).not.toEqual(RED)
    expect(px(10, 1510)).not.toEqual(RED)
  })

  it('a fixed header keeps the zoom of the ancestor it is hoisted out of', async () => {
    const doc = await page('.wrap{zoom:1.25}.header{position:fixed;top:0;left:0;right:0;height:48px;background:rgb(220,30,30)}', `<div class="wrap">${HEADER}</div>`)
    const px = reader(await snapdom.toCanvas(doc.documentElement, { ...OPTIONS, clip: 'viewport' }))
    expect(px(10, 57)).toEqual(RED)
    expect(px(10, 63)).not.toEqual(RED)
    expect(px(245, 10)).toEqual(RED)
    expect(px(255, 10)).toEqual(GREEN)
    expect(px(370, 10)).toEqual(GREEN)
  })

  it('a fixed box with its own zoom sits at the window in a full capture', async () => {
    const doc = await page('.header{position:fixed;top:0;left:0;width:200px;height:48px;zoom:1.5;background:rgb(220,30,30)}', HEADER)
    const px = reader(await snapdom.toCanvas(doc.documentElement, OPTIONS))
    expect(px(10, 1502)).toEqual(RED)
    expect(px(10, 1568)).toEqual(RED)
    expect(px(10, 1576)).not.toEqual(RED)
    expect(px(295, 1560)).toEqual(RED)
    expect(px(10, 2260)).not.toEqual(RED)
  })
})
