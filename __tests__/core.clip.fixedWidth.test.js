// A clip capture re-anchors fixed and sticky boxes at their live rect, with 2px of slack so
// that text set in a system font does not re-wrap. The slack was painted with every box: a
// fixed swatch 80px wide came out 82px wide. It now goes only where text can wrap.
import { describe, it, expect, afterEach } from 'vitest'
import { snapdom } from '../src/index.js'

let frame
afterEach(() => { frame?.remove(); frame = null })

/** Capture the viewport of a page holding `html` and return the red columns of row `y`. */
async function redRun(html, y) {
  frame = document.createElement('iframe')
  frame.style.cssText = 'position:fixed;left:0;top:0;width:500px;height:300px;border:0'
  frame.srcdoc = `<!doctype html><html><head><style>body{margin:0;font:16px/1.2 Arial,sans-serif}
    .f{position:fixed;left:100px;top:100px;background:rgb(230,0,0);color:rgb(230,0,0)}</style></head>
    <body><p>top</p><div style="height:3000px"></div>${html}</body></html>`
  await new Promise((resolve) => { frame.onload = resolve; document.body.appendChild(frame) })
  const doc = frame.contentDocument
  const live = doc.querySelector('.f').getBoundingClientRect()
  const canvas = await snapdom.toCanvas(doc.body, { clip: 'viewport', dpr: 1, embedFonts: false, cache: 'disabled' })
  const d = canvas.getContext('2d').getImageData(0, y, canvas.width, 1).data
  let first = -1, last = -1
  for (let x = 0; x < canvas.width; x++) {
    if (d[x * 4] > 200 && d[x * 4 + 1] < 40 && d[x * 4 + 3] === 255) { if (first < 0) first = x; last = x }
  }
  return { first, width: last - first + 1, live: Math.round(live.width) }
}

describe('clip: a fixed box keeps its width', () => {
  it('with no text in it', async () => {
    const r = await redRun('<i class="f" style="width:80px;height:40px"></i>', 120)
    expect([r.first, r.width]).toEqual([100, 80])
  })

  it('with one line of text', async () => {
    const r = await redRun('<span class="f" style="padding:8px 12px">Save draft</span>', 112)
    expect([r.first, r.width]).toEqual([100, r.live])
  })

  it('and keeps the slack where its text wraps', async () => {
    const r = await redRun('<div class="f" style="width:120px;padding:8px">Several words that take more than one line here</div>', 104)
    expect([r.first, r.width]).toEqual([100, r.live + 2])
  })
})
