// #606: a table that scrolls inside its own box, header row and first column frozen with
// position: sticky. The freeze pass moved every sticky cell to the clone root, where nothing
// clips it: the cells of the rows scrolled out of the box were drawn over the page above and
// below it, the header row ran past its sides, and each cell lost its vertical-align.
import { describe, it, expect, afterEach } from 'vitest'
import { snapdom } from '../src/index.js'

let frame
afterEach(() => { frame?.remove(); frame = null })

const ABOVE = [255, 236, 179], BELOW = [220, 252, 231], HEAD = [30, 41, 59], WHITE = [255, 255, 255]

/** The demo of the issue in a 480x560 window. `tall`: three 64px rows that fit the box. */
async function page({ tall = false } = {}) {
  frame = document.createElement('iframe')
  frame.style.cssText = 'position:fixed;left:0;top:0;width:480px;height:560px;border:0'
  const rows = tall ? 3 : 40, cols = tall ? 2 : 8
  let table = '<thead><tr><th class="frozen">Row</th>'
  for (let c = 0; c < cols; c++) table += `<th>Col ${'BCDEFGHI'[c]}</th>`
  table += '</tr></thead><tbody>'
  for (let r = 0; r < rows; r++) {
    table += `<tr><td class="frozen" style="background:rgb(${40 + r * 5},160,90)">Row ${r + 1}</td>`
    for (let c = 0; c < cols; c++) table += `<td style="background:${r % 2 ? '#eef2f7' : '#fff'}">${((r * 7 + c * 3) % 97) * 13} units</td>`
    table += '</tr>'
  }
  frame.srcdoc = `<!doctype html><html><head><style>
    body { margin: 0; background: #fff; font: bold 12px/1 Arial, sans-serif }
    .above { height: 100px; background: #ffecb3 }
    .below { height: 200px; background: #dcfce7 }
    #box { box-sizing: border-box; width: 440px; height: 260px; margin: 0 16px; overflow: auto; border: 1px solid #94a3b8; scrollbar-width: none }
    table { border-collapse: separate; border-spacing: 0 }
    th, td { height: ${tall ? 64 : 28}px; min-width: 80px; padding: 0 6px; text-align: left; vertical-align: middle; white-space: nowrap }
    th { position: sticky; top: 0; z-index: 2; height: ${tall ? 64 : 30}px; background: #1e293b; color: #fff }
    .frozen { position: sticky; left: 0; z-index: 1 }
    th.frozen { z-index: 3 }
  </style></head><body><div class="above"></div><div id="box"><table>${table}</tbody></table></div><div class="below"></div></body></html>`
  await new Promise((resolve) => { frame.onload = resolve; document.body.appendChild(frame) })
  const doc = frame.contentDocument
  if (!tall) doc.getElementById('box').scrollTo(260, 336)
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  return doc
}

async function shoot(doc, target, clip) {
  const canvas = await snapdom.toCanvas(target, { clip, dpr: 1, backgroundColor: '#fff', embedFonts: false, cache: 'disabled' })
  const g = canvas.getContext('2d', { willReadFrequently: true })
  const at = (x, y) => Array.from(g.getImageData(x, y, 1, 1).data.slice(0, 3))
  /** Middle of the rows in `rect` (CSS px of the capture) that hold a pixel `ink` accepts. */
  const inkMiddle = (rect, ink) => {
    const x0 = Math.ceil(rect.left), y0 = Math.ceil(rect.top), w = Math.floor(rect.width), h = Math.floor(rect.height)
    const d = g.getImageData(x0, y0, w, h).data
    let first = -1, last = -1
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4
        if (ink(d[i], d[i + 1], d[i + 2])) { if (first < 0) first = y; last = y; break }
      }
    }
    return first < 0 ? null : y0 + (first + last + 1) / 2
  }
  return { canvas, at, inkMiddle }
}

const near = (got, want) => got.every((v, i) => Math.abs(v - want[i]) <= 16)
const isRowColour = ([r, g, b]) => g > 140 && g < 180 && b > 70 && b < 110 && r < 250

describe('clip: sticky cells of a table scrolled inside its own box (#606)', () => {
  it('are not drawn over the page above and below the box', async () => {
    const doc = await page()
    const { at } = await shoot(doc, doc.documentElement, 'viewport')
    for (const y of [10, 50, 90]) expect(near(at(60, y), ABOVE), `above, y ${y}: ${at(60, y)}`).toBe(true)
    for (const y of [370, 450, 540]) expect(near(at(60, y), BELOW), `below, y ${y}: ${at(60, y)}`).toBe(true)
  })

  it('keep the header row inside the sides of the box', async () => {
    const doc = await page()
    const { at } = await shoot(doc, doc.documentElement, 'viewport')
    expect(near(at(8, 116), WHITE), `left of the box: ${at(8, 116)}`).toBe(true)
    expect(near(at(468, 116), WHITE), `right of the box: ${at(468, 116)}`).toBe(true)
  })

  it('stay frozen inside the box', async () => {
    const doc = await page()
    const { at } = await shoot(doc, doc.documentElement, 'viewport')
    // The header's background, away from its text, and the frozen column under it.
    expect(near(at(105, 104), HEAD), `header: ${at(105, 104)}`).toBe(true)
    expect(near(at(300, 104), HEAD), `header: ${at(300, 104)}`).toBe(true)
    for (const y of [150, 250, 340]) expect(isRowColour(at(100, y)), `frozen column, y ${y}: ${at(100, y)}`).toBe(true)
    // The corner cell is above both.
    expect(near(at(100, 104), HEAD), `corner: ${at(100, 104)}`).toBe(true)
  })

  for (const tall of [false, true]) {
    it(`keep their text in the middle of the cell${tall ? ' in a tall row' : ''}`, async () => {
      const doc = await page({ tall })
      const { inkMiddle } = await shoot(doc, doc.documentElement, 'viewport')
      const box = doc.getElementById('box').getBoundingClientRect()
      const cells = [...doc.querySelectorAll('td.frozen')].filter((c) => {
        const r = c.getBoundingClientRect()
        return r.top > box.top + (tall ? 70 : 40) && r.bottom < box.bottom - 4
      }).slice(0, 3)
      expect(cells.length).toBeGreaterThan(0)
      for (const cell of cells) {
        const r = cell.getBoundingClientRect()
        // Black text on the row's colour.
        const middle = inkMiddle(r, (red, green, blue) => red < 60 && green < 80 && blue < 60)
        expect(middle, cell.textContent).not.toBeNull()
        expect(Math.abs(middle - (r.top + r.height / 2)), `${cell.textContent}: text at ${middle}, cell middle ${r.top + r.height / 2}`).toBeLessThanOrEqual(2.5)
      }
    })
  }

  it('are frozen without a clip too, on a window that is not scrolled', async () => {
    const doc = await page()
    const { at } = await shoot(doc, doc.documentElement, null)
    expect(near(at(300, 104), HEAD), `header: ${at(300, 104)}`).toBe(true)
    for (const y of [150, 250, 340]) expect(isRowColour(at(100, y)), `frozen column, y ${y}: ${at(100, y)}`).toBe(true)
    expect(near(at(60, 50), ABOVE), `above: ${at(60, 50)}`).toBe(true)
    expect(near(at(60, 450), BELOW), `below: ${at(60, 450)}`).toBe(true)
  })

  it('and a capture of the box itself keeps the text of its cells in the middle', async () => {
    const doc = await page()
    const box = doc.getElementById('box')
    const { inkMiddle } = await shoot(doc, box, null)
    const b = box.getBoundingClientRect()
    const cell = [...doc.querySelectorAll('td.frozen')].find((c) => c.getBoundingClientRect().top > b.top + 60)
    const r = cell.getBoundingClientRect()
    const inBox = { left: r.left - b.left, top: r.top - b.top, width: r.width, height: r.height }
    const middle = inkMiddle(inBox, (red, green, blue) => red < 60 && green < 80 && blue < 60)
    expect(Math.abs(middle - (inBox.top + inBox.height / 2)), `text at ${middle}`).toBeLessThanOrEqual(2.5)
  })
})
