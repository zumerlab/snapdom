// The page's background covers the whole canvas in the browser, also outside the box of the
// element it is declared on. A capture of <html> or <body> paints it the same way (#594).
import { afterEach, expect, it } from 'vitest'
import { snapdom } from '../src/index.js'

let frame
afterEach(() => { frame?.remove(); frame = null })

const page = async (css, rows) => {
  frame = document.createElement('iframe')
  frame.style.cssText = 'width:400px;height:600px;border:0'
  frame.srcdoc = `<!doctype html><html><head><style>${css}.row{height:40px;margin:16px 0;background:rgb(58,110,165)}</style></head>` +
    `<body>${'<div class="row"></div>'.repeat(rows)}</body></html>`
  await new Promise(resolve => { frame.onload = resolve; document.body.appendChild(frame) })
  return frame.contentDocument
}
const pixel = (canvas, x, y) => [...canvas.getContext('2d').getImageData(x, y, 1, 1).data]
const OPTIONS = { dpr: 1, embedFonts: false, cache: 'disabled' }

it('a capture of <html> paints the body margins', async () => {
  const doc = await page('body{background:rgb(244,233,208)}', 3)
  const canvas = await snapdom.toCanvas(doc.documentElement, OPTIONS)
  expect(pixel(canvas, 3, 3)).toEqual([244, 233, 208, 255])
  expect(pixel(canvas, 200, 30)).toEqual([58, 110, 165, 255])
})

it('a capture of a page shorter than the window paints below the content', async () => {
  const doc = await page('html{background:rgb(244,233,208)}', 1)
  const canvas = await snapdom.toCanvas(doc.documentElement, OPTIONS)
  expect(canvas.height).toBe(600)
  expect(pixel(canvas, 200, 500)).toEqual([244, 233, 208, 255])
})

for (const target of ['documentElement', 'body']) {
  it(`a viewport clip of ${target} paints past a root one window high`, async () => {
    const doc = await page('html,body{height:100%}body{background:rgb(244,233,208)}', 60)
    doc.defaultView.scrollTo(0, 1500)
    const canvas = await snapdom.toCanvas(doc[target], { ...OPTIONS, clip: 'viewport' })
    const row = [...doc.querySelectorAll('.row')].find((r) => r.getBoundingClientRect().bottom > 0)
    const y = Math.round(row.getBoundingClientRect().bottom + 8)
    expect(pixel(canvas, 200, y)).toEqual([244, 233, 208, 255])
    expect(pixel(canvas, 200, y - 20)).toEqual([58, 110, 165, 255])
  })
}

it('a translucent page colour is painted once', async () => {
  const doc = await page('body{background:rgba(200,0,0,.4)}', 3)
  // The second pass of each is served from the retained capture.
  for (const target of ['documentElement', 'body', 'documentElement', 'body']) {
    const canvas = await snapdom.toCanvas(doc[target], { dpr: 1, embedFonts: false })
    // Down the middle: the rows are opaque, and everything between them is the page colour.
    const column = canvas.getContext('2d').getImageData(200, 0, 1, canvas.height).data
    const alphas = new Set()
    for (let i = 3; i < column.length; i += 4) if (column[i] !== 255) alphas.add(column[i])
    expect([...alphas].every((a) => Math.abs(a - 102) <= 1) && alphas.size > 0, `${target}: ${[...alphas]}`).toBe(true)
  }
})
