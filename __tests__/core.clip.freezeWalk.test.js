// The clip freeze pass, three follow-ups to #606, each with the demo of its issue:
// #618: an open popover or modal dialog under a transformed ancestor that clips was cut by it,
// and with #616's stacking hosts, it or a sticky box in it went into a box below the top layer.
// #619: a sticky <thead> in a table with border-spacing was drawn that far right and down, and
// the rows below it that far up.
// #620: a display: contents wrapper with a position was taken for the containing block of an
// absolute scroll box, so the box that holds the wrapper clipped its sticky header away.
import { describe, it, expect, afterEach } from 'vitest'
import { snapdom } from '../src/index.js'

let frame
afterEach(() => { frame?.remove(); frame = null })

async function page(css, body, width = 600, height = 320) {
  frame = document.createElement('iframe')
  frame.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:${height}px;border:0`
  frame.srcdoc = `<!doctype html><html><head><style>body { margin: 0; font: 13px/1.3 Arial, sans-serif } ${css}</style></head><body>${body}</body></html>`
  await new Promise((resolve) => { frame.onload = resolve; document.body.appendChild(frame) })
  return frame.contentDocument
}

const settle = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))

/** A clip capture of `el`'s rect; `at(x, y)` reads it in page coordinates. */
async function shoot(el) {
  await settle()
  const doc = el.ownerDocument
  const { x, y, width, height } = el.getBoundingClientRect()
  const canvas = await snapdom.toCanvas(doc.documentElement, { clip: { x, y, width, height }, dpr: 1, backgroundColor: '#fff', embedFonts: false, cache: 'disabled' })
  const g = canvas.getContext('2d', { willReadFrequently: true })
  const at = (px, py) => Array.from(g.getImageData(Math.round(px - x), Math.round(py - y), 1, 1).data.slice(0, 3))
  /** Pixels of `rgb` (each channel within 16) in the capture. */
  const count = (rgb) => {
    const d = g.getImageData(0, 0, canvas.width, canvas.height).data
    let n = 0
    for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - rgb[0]) <= 16 && Math.abs(d[i + 1] - rgb[1]) <= 16 && Math.abs(d[i + 2] - rgb[2]) <= 16) n++
    return n
  }
  return { at, count }
}

const near = (got, want) => got.every((v, i) => Math.abs(v - want[i]) <= 16)

describe('clip: the top layer is not cut by the boxes below it (#618)', () => {
  const BLUE = [37, 99, 235], GREEN = [22, 163, 74], ORANGE = [234, 88, 12]
  const css = `#live { display: flex; gap: 16px; width: 544px; height: 176px; padding: 16px; box-sizing: border-box; background: #f4f4f5 }
    .clipper { width: 160px; height: 40px; overflow: hidden; background: #fde }
    .top { position: fixed; inset: auto; top: 72px; width: 160px; height: 88px; margin: 0; padding: 8px; border: 0; box-sizing: border-box; color: #fff }
    dialog::backdrop { background: none }`
  const box = (style, el) => `<div class="clipper" style="${style}">${el}</div>`

  it('draws an open popover and a modal dialog under a transform or a filter that clips', async () => {
    const doc = await page(css, `<div id="live">
      ${box('transform: translateZ(0)', '<div class="top" popover="manual" style="left: 16px; background: rgb(37, 99, 235)"></div>')}
      ${box('transform: translateZ(0)', '<dialog class="top" style="left: 192px; background: rgb(22, 163, 74)"></dialog>')}
      ${box('filter: saturate(1.1)', '<div class="top" popover="manual" style="left: 368px; background: rgb(234, 88, 12)"></div>')}
    </div>`)
    doc.querySelector('dialog').showModal()
    for (const p of doc.querySelectorAll('[popover]')) p.showPopover()
    const { count } = await shoot(doc.getElementById('live'))
    // Each box is 160x88 on the page (14,080 px); 3.10.1 drew none of it.
    for (const [name, rgb] of [['popover', BLUE], ['dialog', GREEN], ['filter popover', ORANGE]]) {
      expect(count(rgb), name).toBeGreaterThan(12000)
    }
  })

  it('keeps a sticky header inside a modal dialog with the dialog, past a scaled ancestor', async () => {
    const HEAD = [30, 41, 59]
    let rows = ''
    for (let r = 0; r < 20; r++) rows += `<tr><td>Row ${r + 1}</td></tr>`
    const doc = await page(`${css}
      .scaled { transform: scale(0.5); overflow: hidden; width: 100px; height: 40px }
      dialog { position: fixed; inset: auto; left: 40px; top: 40px; width: 300px; height: 200px; margin: 0; padding: 0; border: 0; background: #fff }
      #box { height: 160px; overflow: auto; scrollbar-width: none }
      table { width: 100%; border-spacing: 0 }
      th, td { height: 30px }
      th { position: sticky; top: 0; z-index: 2; background: rgb(30, 41, 59); color: #fff }`,
    `<div id="live"><div class="scaled"><dialog><div id="box"><table><thead><tr><th>Head</th></tr></thead><tbody>${rows}</tbody></table></div></dialog></div></div>`)
    doc.querySelector('dialog').showModal()
    doc.getElementById('box').scrollTop = 100
    const { at } = await shoot(doc.getElementById('live'))
    const th = doc.querySelector('th').getBoundingClientRect()
    expect(near(at(th.left + 10, th.top + 4), HEAD), `header: ${at(th.left + 10, th.top + 4)}`).toBe(true)
  })

  it('still cuts a plain fixed box there, as the page does', async () => {
    const doc = await page(css, `<div id="live">
      ${box('transform: translateZ(0)', '<div class="top" style="left: 16px; background: rgb(37, 99, 235)"></div>')}
    </div>`)
    const { count } = await shoot(doc.getElementById('live'))
    expect(count(BLUE)).toBe(0)
  })
})

describe('clip: a sticky thead in a table with border-spacing (#619)', () => {
  const HEAD = [30, 41, 59]
  async function table(theadCss = '') {
    let rows = ''
    for (let r = 0; r < 10; r++) rows += `<tr style="background: hsl(${r * 47} 70% 80%)"><td></td><td></td><td></td></tr>`
    const doc = await page(`#live { width: 320px; padding: 16px; background: #f4f4f5 }
      #box { height: 160px; overflow: auto; background: #fff; scrollbar-width: none }
      table { border-collapse: separate; border-spacing: 6px }
      thead { position: sticky; top: 0; ${theadCss} }
      th { width: 90px; height: 30px; background: rgb(30, 41, 59); color: #fff }
      td { height: 28px }`,
    `<div id="live"><div id="box"><table><thead><tr><th>A</th><th>B</th><th>C</th></tr></thead><tbody>${rows}</tbody></table></div></div>`)
    doc.getElementById('box').scrollTop = 100
    return doc
  }

  it('draws the header and the rows where the page has them', async () => {
    const doc = await table()
    const { at } = await shoot(doc.getElementById('live'))
    const th = doc.querySelector('th').getBoundingClientRect()
    // The header's top-left corner: 3.10.1 showed the row behind it there.
    expect(near(at(th.left + 3, th.top + 3), HEAD), `header corner: ${at(th.left + 3, th.top + 3)}`).toBe(true)
    // Its other corner, and the spacing left of it: WebKit's rect of the thead holds the
    // spacing, and the header was drawn that far left and up.
    const last = doc.querySelector('th:last-child').getBoundingClientRect()
    expect(near(at(last.right - 3, last.bottom - 3), HEAD), `header end: ${at(last.right - 3, last.bottom - 3)}`).toBe(true)
    expect(near(at(th.left - 3, th.top + 15), HEAD), `spacing: ${at(th.left - 3, th.top + 15)}`).toBe(false)
    // A body row under the header, near its bottom edge: 3.10.1 drew the next row or a gap there.
    const box = doc.getElementById('box').getBoundingClientRect()
    const tr = [...doc.querySelectorAll('tbody tr')].find((row) => row.getBoundingClientRect().top > th.bottom + 4 && row.getBoundingClientRect().bottom < box.bottom)
    const r = tr.getBoundingClientRect()
    const want = getComputedStyle(tr).backgroundColor.match(/\d+/g).map(Number)
    expect(near(at(r.left + 40, r.bottom - 3), want), `row bottom: ${at(r.left + 40, r.bottom - 3)} for ${want}`).toBe(true)
  })

  it('keeps the thead\'s own background to its cells', async () => {
    const doc = await table('background: rgb(200, 0, 0)')
    const { at } = await shoot(doc.getElementById('live'))
    const th = doc.querySelector('th').getBoundingClientRect()
    expect(near(at(th.left + 3, th.top + 3), HEAD), 'header corner').toBe(true)
    // Left of the first cell, in the table's spacing.
    expect(near(at(th.left - 3, th.top + 15), [200, 0, 0]), `spacing: ${at(th.left - 3, th.top + 15)}`).toBe(false)
    // Between two cells: the block the frozen thead becomes painted it there.
    expect(near(at(th.right + 3, th.top + 15), [200, 0, 0]), `between cells: ${at(th.right + 3, th.top + 15)}`).toBe(false)
    expect(near(at(th.right - 3, th.bottom - 3), HEAD), 'cell kept').toBe(true)
  })
})

describe('clip: a display: contents wrapper does not hold an absolute box (#620)', () => {
  it('draws the sticky header of a scroll box placed past the wrapper', async () => {
    const doc = await page(`#live { position: relative; width: 352px; height: 248px; padding: 16px; box-sizing: border-box; background: #f4f4f5 }
      .clipper { height: 40px; overflow: hidden; background: #fde }
      .wrapper { display: contents; position: relative }
      #box { position: absolute; top: 72px; left: 16px; width: 320px; height: 160px; overflow: auto; background: #fff }
      .head { position: sticky; top: 0; height: 32px; background: rgb(37, 99, 235) }
      .rows { height: 600px }`,
    '<div id="live"><div class="clipper"><div class="wrapper"><div id="box"><div class="head"></div><div class="rows"></div></div></div></div></div>')
    doc.getElementById('box').scrollTop = 100
    const { at } = await shoot(doc.getElementById('live'))
    const head = doc.querySelector('.head').getBoundingClientRect()
    expect(near(at(head.left + 20, head.top + 16), [37, 99, 235]), `header: ${at(head.left + 20, head.top + 16)}`).toBe(true)
  })
})

describe('a scrolled root keeps its frozen boxes at the root (#616 hosts)', () => {
  it('draws a sticky header inside a stacking context where the page has it', async () => {
    const HEAD = [30, 41, 59]
    let rows = ''
    for (let r = 0; r < 30; r++) rows += `<tr><td>Row ${r + 1}</td></tr>`
    const doc = await page(`#root { width: 300px; height: 200px; overflow: auto; scrollbar-width: none; background: #fff }
      .iso { position: relative; z-index: 1 }
      table { width: 100%; border-spacing: 0 }
      th, td { height: 30px }
      th { position: sticky; top: 0; background: rgb(30, 41, 59); color: #fff }`,
    `<div id="root"><div class="iso"><table><thead><tr><th>Head</th></tr></thead><tbody>${rows}</tbody></table></div></div>`)
    const root = doc.getElementById('root')
    root.scrollTop = 120
    await settle()
    const canvas = await snapdom.toCanvas(root, { dpr: 1, backgroundColor: '#fff', embedFonts: false, cache: 'disabled' })
    const px = Array.from(canvas.getContext('2d').getImageData(10, 4, 1, 1).data.slice(0, 3))
    expect(near(px, HEAD), `header at the top: ${px}`).toBe(true)
  })
})

describe('clip: fixed boxes keep their content and order', () => {
  it('keeps the line start of wrapped RTL text and the end of a right-aligned line (#623)', async () => {
    const doc = await page(`
      body { height: 320px }
      div { position: fixed; left: 40px; width: 280px; box-sizing: border-box; padding: 8px; font: 16px/24px sans-serif }
      i { display: inline-block; width: 12px; height: 12px; background: red }`,
    `<div dir="rtl" style="top:40px"><i></i> نص عربي طويل في صندوق ثابت يلتف على سطرين على الأقل داخل عرض الصندوق</div>
     <div style="top:160px;text-align:right">Long text in a fixed box that wraps onto at least two lines inside its width<i></i></div>`)
    const { at } = await shoot(doc.documentElement)
    for (const mark of doc.querySelectorAll('i')) {
      const { left, top } = mark.getBoundingClientRect()
      expect(at(left, top + 6)).toEqual([255, 0, 0])
      expect(at(left + 12, top + 6)).not.toEqual([255, 0, 0])
    }
  })

  // Also guard the Chromium 148/149 case the old 1px offset worked around.
  it.each(['fixed', 'sticky'])('keeps a %s bar on the clip edge and paints its later sibling (#624)', async position => {
    const doc = await page(`
      body { height: 2000px }
      div { position: fixed; inset: 0 0 auto; height: 48px; background: #eee }
      i { position: absolute; left: 10px; top: 10px; width: 12px; height: 12px; background: red }`,
    `<div style="position:${position}"><i></i></div><div style="left:100px;top:100px"><i></i></div>`)
    doc.defaultView.scrollTo(0, 500)
    await settle()
    const canvas = await snapdom.toCanvas(doc.documentElement, { clip: 'viewport', dpr: 1 })
    const ctx = canvas.getContext('2d')
    for (const mark of doc.querySelectorAll('i')) {
      const { left, top } = mark.getBoundingClientRect()
      expect([...ctx.getImageData(left + 11, top + 11, 1, 1).data]).toEqual([255, 0, 0, 255])
      expect([...ctx.getImageData(left - 1, top - 1, 1, 1).data]).toEqual([238, 238, 238, 255])
    }
  })

  it('blurs a nested fixed shell behind a later overlay with an async resolveNode hook (#625)', async () => {
    const doc = await page(`
      #shell, #glass { position: fixed; inset: 0 }
      #shell { background: repeating-linear-gradient(90deg, black 0 8px, white 8px 16px) }
      #glass { z-index: 10; background: rgba(255,255,255,.2); backdrop-filter: blur(8px) }`,
    '<div><div><div id="shell"></div></div></div><div id="glass"></div>')
    const canvas = await snapdom.toCanvas(doc.documentElement, {
      clip: 'viewport', dpr: 1, plugins: [{ name: 'pass', async resolveNode() {} }]
    })
    const row = canvas.getContext('2d').getImageData(100, 100, 32, 1).data
    for (let i = 0; i < row.length; i += 4) expect(Math.abs(row[i] - 153)).toBeLessThan(10)
  })
})
