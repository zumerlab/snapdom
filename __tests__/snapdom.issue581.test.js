// #581: an item of a flex row gets its used width as its min-width in the clone.
//
// #406 gave every flex item min-width:0. A flex-basis:0 item then lost its min-content floor:
// in a wrapping row it stayed on a line it does not fit, and in a nowrap row it took an equal
// share of the row. min-width:auto fixes that, but lets an item grow with the clone's raster
// drift: one-line labels in a font the capture does not have pushed their row past its end.
// The used width does both: the row breaks and shares as on the page, and its items keep their
// boxes whatever font the capture draws them in.
//
// The cases of the earlier changes to this code are pinned too: #406 below, #429 in
// snapdom.tableCellWidth.test.js, #484 in snapdom.issue484.test.js, #491 in
// snapdom.issue491.test.js and #520 in snapdom.issue520*.test.js.
import { describe, it, expect, afterEach, beforeAll } from 'vitest'
import { snapdom } from '../src/index.js'

const mounts = []
afterEach(() => { for (const mount of mounts.splice(0)) mount.remove() })

function fixture(html) {
  const el = document.createElement('div')
  el.innerHTML = html
  document.body.append(el)
  mounts.push(el)
  return el.firstElementChild
}

/** The capture's foreignObject, mounted in a shadow root so the page's rules cannot style it. */
async function mountClone(root, options = { embedFonts: false }) {
  const result = await snapdom(root, options)
  const svg = new DOMParser().parseFromString(decodeURIComponent(result.url.slice(result.url.indexOf(',') + 1)), 'image/svg+xml').documentElement
  const mount = document.createElement('div')
  document.body.append(mount)
  mounts.push(mount)
  mount.attachShadow({ mode: 'open' }).append(document.importNode(svg, true))
  return mount.shadowRoot.querySelector('foreignObject')
}

/** Boxes of the row's items, relative to the row. */
const read = (row) => [...row.children].map((el) => {
  const r = el.getBoundingClientRect()
  const o = row.getBoundingClientRect()
  return { x: Math.round(r.left - o.left), y: Math.round(r.top - o.top), w: Math.round(r.width) }
})

/** Boxes of the `[data-row]` items, live and in the clone. */
async function boxes(html) {
  const root = fixture(html)
  const live = read(root)
  const clone = await mountClone(root)
  return { live, clone: read(clone.querySelector('[data-row]')) }
}

describe('#581 flex items keep their min-content floor', () => {
  it('a flex-basis:0 item wraps to its own line in a wrapping row, as live', async () => {
    // 170 + 12 + the item's 200px min-content exceed 318px: live, the item goes to line 2.
    const { live, clone } = await boxes(
      '<div data-row style="display:flex;flex-wrap:wrap;gap:12px;width:318px">' +
      '<div style="width:170px;height:36px;background:red"></div>' +
      '<div style="flex:1 1 0%;background:blue"><i style="display:block;width:200px;height:36px"></i></div>' +
      '</div>')
    expect(live[1]).toEqual({ x: 0, y: 48, w: 318 })
    expect(clone).toEqual(live)
  })

  it('two flex:1 items share a nowrap row by their min-content, as live', async () => {
    // Live, A cannot shrink below its 250px content, so B gets the other 50px.
    const { live, clone } = await boxes(
      '<div data-row style="display:flex;width:300px">' +
      '<div style="flex:1 1 0%;background:red"><i style="display:block;width:250px;height:20px"></i></div>' +
      '<div style="flex:1 1 0%;background:blue"><i style="display:block;width:10px;height:20px"></i></div>' +
      '</div>')
    expect(live.map((b) => b.w)).toEqual([250, 50])
    expect(clone).toEqual(live)
  })

  it('fractional items that fill a wrapping row stay on one line', async () => {
    // Each floor is a fractional used width: their sum must not exceed the row and wrap the last.
    for (const [width, count] of [[100, 3], [100, 6], [333, 7], [301, 9]]) {
      const items = '<div style="flex:1 1 0%;height:10px;background:red"></div>'.repeat(count)
      const { live, clone } = await boxes(`<div data-row style="display:flex;flex-wrap:wrap;width:${width}px">${items}</div>`)
      expect(live.every((b) => b.y === 0)).toBe(true)
      expect(clone).toEqual(live)
    }
  })

  it('a column keeps min-width:auto on its items', async () => {
    const { live, clone } = await boxes(
      '<div data-row style="display:flex;flex-direction:column;align-items:flex-start;width:200px">' +
      '<div style="background:red"><i style="display:block;width:120px;height:10px"></i></div>' +
      '<div style="flex:1 1 0%;background:blue"><i style="display:block;width:60px;height:10px"></i></div>' +
      '</div>')
    expect(clone).toEqual(live)
  })
})

describe('#581 labels drawn in a font the capture does not have', () => {
  // The page has the web font; with embedFonts:false the SVG image falls back to monospace.
  const FONT = 'Snap581Inter'
  beforeAll(async () => {
    const face = new FontFace(FONT, 'url(/__tests__/fixtures/fonts/inter-400.woff2)')
    document.fonts.add(await face.load())
  })

  /** Where each item's background runs on canvas row y, as [start, end) per colour. */
  async function runs(root, y, colours) {
    const canvas = await snapdom.toCanvas(root, { embedFonts: false, scale: 1, dpr: 1 })
    const { data, width } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
    return colours.map(([r, g, b]) => {
      let start = -1, end = -1
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4
        if (Math.abs(data[i] - r) < 40 && Math.abs(data[i + 1] - g) < 40 && Math.abs(data[i + 2] - b) < 40 && data[i + 3] > 200) {
          if (start < 0) start = x
          end = x + 1
        }
      }
      return [start, end]
    })
  }
  const liveRuns = (root, row) => [...row.children].map((el) => {
    const r = el.getBoundingClientRect()
    const o = root.getBoundingClientRect()
    return [Math.round(r.left - o.left), Math.round(r.right - o.left)]
  })
  const COLOURS = [[255, 0, 0], [0, 255, 0], [0, 0, 255]]
  // Transparent text: only the boxes paint, so a pixel row reads where each one runs.
  const ROW = `display:flex;font:16px/24px ${FONT}, monospace;color:transparent`

  it('nav labels in a row as wide as they are keep their boxes', async () => {
    const root = fixture(`<div style="width:420px;background:#fff"><div data-row style="${ROW}">` +
      '<span style="background:rgb(255,0,0)">Home page</span><span style="background:rgb(0,255,0)">About us</span>' +
      '<span style="background:rgb(0,0,255)">Contact sales</span></div></div>')
    const row = root.firstElementChild
    let w = 0
    for (const item of row.children) w += item.getBoundingClientRect().width
    row.style.width = `${w}px`
    const live = liveRuns(root, row)
    const got = await runs(root, 2, COLOURS)
    got.forEach(([start, end], i) => {
      expect(Math.abs(start - live[i][0])).toBeLessThanOrEqual(1)
      expect(Math.abs(end - live[i][1])).toBeLessThanOrEqual(1)
    })
  })

  it('two flex:1 labels in a 300px row keep their share', async () => {
    const root = fixture(`<div style="width:420px;background:#fff"><div data-row style="${ROW};width:300px">` +
      '<span style="flex:1 1 0%;background:rgb(255,0,0)">Quarterly revenue</span>' +
      '<span style="flex:1 1 0%;background:rgb(0,0,255)">Notes</span></div></div>')
    const row = root.firstElementChild
    const live = liveRuns(root, row)
    const got = await runs(root, 2, [COLOURS[0], COLOURS[2]])
    got.forEach(([start, end], i) => {
      expect(Math.abs(start - live[i][0])).toBeLessThanOrEqual(1)
      expect(Math.abs(end - live[i][1])).toBeLessThanOrEqual(1)
    })
  })
})

describe('#406 inline-flex button with gap and nowrap', () => {
  it('keeps "Send Invite" one run of text, as wide as live', async () => {
    // The issue's button: a ::first-letter wrapper made the first glyph its own flex item and
    // the gap split the word ("S end Invite").
    const root = fixture('<div style="width:360px;font:500 14px system-ui,sans-serif">' +
      '<button style="display:inline-flex;align-items:center;justify-content:center;gap:8px;white-space:nowrap;' +
      'width:100%;height:36px;padding:0 16px;border:0;border-radius:8px;background:#2563eb;color:#fff;font:inherit">' +
      'Send Invite</button></div>')
    const textWidth = (button) => {
      const range = document.createRange()
      range.selectNodeContents(button)
      return range.getBoundingClientRect().width
    }
    const live = root.querySelector('button')
    const clone = (await mountClone(root)).querySelector('button')
    expect(clone.children).toHaveLength(0)
    expect(clone.textContent).toBe('Send Invite')
    expect(Math.abs(textWidth(clone) - textWidth(live))).toBeLessThan(0.5)
    expect(Math.abs(clone.getBoundingClientRect().width - live.getBoundingClientRect().width)).toBeLessThan(0.5)
  })
})
