// A table with a sticky header row inside a dialog that is its own stacking context (a fixed
// box with a z-index, as every modal dialog of a UI library is). The freeze pass moved the
// sticky cells to the clone root, out of the dialog's stacking context: the dialog, higher in
// the root's stacking order, then painted over them and the header row was missing.
import { describe, it, expect, afterEach } from 'vitest'
import { snapdom } from '../src/index.js'

let frame
afterEach(() => { frame?.remove(); frame = null })

const HEAD = [30, 41, 59], WHITE = [255, 255, 255], MENU = [234, 88, 12]

/**
 * A 480x400 window with a dialog at (40, 40), 400x300: a title bar, then a box at (56, 96),
 * 368x200, holding the table. `scrolled`: 30 rows, the box scrolled by 100px. `menu`: an open
 * menu inside the dialog, above the header row in the dialog's own stacking order.
 */
async function page({ dialogZ = '1300', scrolled = false, menu = false, centered = false } = {}) {
  frame = document.createElement('iframe')
  frame.style.cssText = 'position:fixed;left:0;top:0;width:480px;height:400px;border:0'
  let rows = ''
  for (let r = 0; r < (scrolled ? 30 : 2); r++) rows += `<tr><td>Row ${r + 1}</td><td>${r * 7}</td></tr>`
  // `centered`: the same place, by the usual centering transform.
  const place = centered ? 'left: 50%; top: 47.5%; transform: translate(-50%, -50%)' : 'left: 40px; top: 40px'
  frame.srcdoc = `<!doctype html><html><head><style>
    body { margin: 0; background: #e5e7eb; font: bold 12px/1 Arial, sans-serif }
    .dialog { position: fixed; ${place}; width: 400px; height: 300px; z-index: ${dialogZ}; background: #fff }
    .title { height: 56px }
    #box { position: absolute; left: 16px; top: 56px; width: 368px; height: 200px; overflow: auto; scrollbar-width: none }
    table { width: 100%; border-collapse: separate; border-spacing: 0 }
    th, td { height: 30px; padding: 0 6px; text-align: left }
    th { position: sticky; top: 0; z-index: 2; background: #1e293b; color: #fff }
    .menu { position: absolute; left: 200px; top: 60px; width: 120px; height: 80px; z-index: 5; background: #ea580c }
  </style></head><body><div class="dialog"><div class="title">Dialog</div>
    <div id="box"><table><thead><tr><th>Role</th><th>Id</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${menu ? '<div class="menu"></div>' : ''}</div></body></html>`
  await new Promise((resolve) => { frame.onload = resolve; document.body.appendChild(frame) })
  const doc = frame.contentDocument
  if (scrolled) doc.getElementById('box').scrollTo(0, 100)
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  return doc
}

async function shoot(doc, clip) {
  const canvas = await snapdom.toCanvas(doc.documentElement, { clip, dpr: 1, backgroundColor: '#fff', embedFonts: false, cache: 'disabled' })
  const g = canvas.getContext('2d', { willReadFrequently: true })
  return (x, y) => Array.from(g.getImageData(x, y, 1, 1).data.slice(0, 3))
}

const near = (got, want) => got.every((v, i) => Math.abs(v - want[i]) <= 16)

describe('clip: a sticky header row inside a dialog with a z-index', () => {
  for (const dialogZ of ['1300', 'auto']) {
    it(`is drawn, dialog z-index ${dialogZ}`, async () => {
      const at = await shoot(await page({ dialogZ }), 'viewport')
      // The header row's background, away from its text: the box's top band, (56..424, 96..126).
      for (const x of [150, 330, 410]) expect(near(at(x, 120), HEAD), `header, x ${x}: ${at(x, 120)}`).toBe(true)
      // The dialog around it is still white.
      expect(near(at(60, 70), WHITE), `title bar: ${at(60, 70)}`).toBe(true)
    })
  }

  it('is drawn in a dialog centered by a translation', async () => {
    const at = await shoot(await page({ centered: true }), 'viewport')
    for (const x of [150, 330, 410]) expect(near(at(x, 120), HEAD), `header, x ${x}: ${at(x, 120)}`).toBe(true)
    expect(near(at(60, 70), WHITE), `title bar: ${at(60, 70)}`).toBe(true)
  })

  it('is drawn when the box is scrolled, with a clip and without one', async () => {
    for (const clip of ['viewport', null]) {
      const at = await shoot(await page({ scrolled: true }), clip)
      for (const x of [150, 330]) expect(near(at(x, 120), HEAD), `clip ${clip}, header, x ${x}: ${at(x, 120)}`).toBe(true)
    }
  })

  for (const dialogZ of ['1300', 'auto']) {
    it(`stays under what the dialog stacks above it, dialog z-index ${dialogZ}`, async () => {
      const at = await shoot(await page({ dialogZ, menu: true }), 'viewport')
      // The menu covers (240..360, 100..180), over the header row's right part.
      expect(near(at(300, 120), MENU), `menu over the header: ${at(300, 120)}`).toBe(true)
      expect(near(at(150, 120), HEAD), `header beside the menu: ${at(150, 120)}`).toBe(true)
    })
  }
})

describe('clip: a fixed box inside a stacking context that clips', () => {
  it('is not cut by it, as on the page', async () => {
    frame = document.createElement('iframe')
    frame.style.cssText = 'position:fixed;left:0;top:0;width:300px;height:300px;border:0'
    frame.srcdoc = `<!doctype html><html><head><style>
      body { margin: 0; background: #fff }
      .card { position: relative; z-index: 1; left: 20px; top: 20px; width: 100px; height: 100px; overflow: hidden; background: #e5e7eb }
      .pin { position: fixed; left: 140px; top: 140px; width: 80px; height: 80px; background: #ea580c }
    </style></head><body><div class="card"><div class="pin"></div></div></body></html>`
    await new Promise((resolve) => { frame.onload = resolve; document.body.appendChild(frame) })
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    const at = await shoot(frame.contentDocument, 'viewport')
    expect(near(at(180, 180), MENU), `fixed box outside the card: ${at(180, 180)}`).toBe(true)
  })
})
