// A frozen grid track list must lay out at the live track sizes, not 1/64px under them.
//
// A grid container's resolved `grid-template-rows` is its used tracks, and getStyleKey froze it
// as read. Blink prints each track at 6 significant digits and floors the length it parses back
// onto its 1/64px grid, so a 38.390625px row (32px text at line-height 1.2) came back as
// "38.3906px" and laid out at 38.375. Every row of a grid lost 1/64px: on a real page an
// `align-items: end` heading sat 1/64px up in its 226.78125px row ("226.781px"), across the .5
// that rounds its baseline, and painted one pixel higher than the live page.
//
// Gecko prints the tracks short too, but rounds the length it parses back to the nearest
// 1/60px, which hides the loss; WebKit keeps its tracks. So the painting tests go red only in
// Chromium. They run on all three engines as a guard on the nudge itself, and the round-trip
// test pins that the larger nudge stays Chromium-only. Height precision is pinned separately by
// __tests__/snapdom.frozenHeightPrecision.test.js.
import { describe, it, expect, afterEach } from 'vitest'
import { snapdom } from '../src/index'
import { __diffStats } from '../src/core/diff.js'
import { nudgeTrackList } from '../src/utils/css.js'

const ROWS = 40

function mount(inlineRows = '') {
  const root = document.createElement('div')
  root.style.cssText = 'position:absolute;left:0;top:0;width:200px;background:#fff'
  const grid = document.createElement('div')
  grid.style.display = 'grid'
  grid.style.gridTemplateRows = inlineRows
  for (let i = 0; i < ROWS; i++) {
    const row = document.createElement('p')
    row.style.cssText = 'font:32px/1.2 Arial, Helvetica, sans-serif;color:#fff;margin:0'
    row.textContent = 'Ag'
    grid.appendChild(row)
  }
  const mark = document.createElement('div')
  mark.style.cssText = 'height:4px;background:#000'
  grid.appendChild(mark)
  root.appendChild(grid)
  document.body.appendChild(root)
  return { root, grid, mark }
}

/** First row, in a middle column, whose pixel is darker than mid-gray. */
function firstDarkRow(canvas) {
  const ctx = canvas.getContext('2d')
  const data = ctx.getImageData(Math.floor(canvas.width / 2), 0, 1, canvas.height).data
  for (let y = 0; y < canvas.height; y++) {
    if (data[y * 4] < 128) return y
  }
  return -1
}

describe('frozen grid track precision', () => {
  let root
  afterEach(() => root?.remove())

  it('lays a nudged track list out at the live track sizes, from tens to thousands of px', async () => {
    // 1/64px multiples whose 6-digit print is under the size, by up to half its last digit: a
    // fixed 1/1000px nudge leaves the 4-digit ones 1/64px short. A 5-digit one printed exactly
    // must not be pushed past its size. Gecko prints at 6 digits too but rounds a length to the
    // nearest 1/60px, which hides the loss: there the larger nudge would push a k/60 track one
    // step past its size, so those tracks are here as well.
    const tracks = [38.390625, 226.78125, 467.203125, 999.984375, 1234.453125, 4321.234375, 9876.546875, 10000.5, 15000.5,
      1234 + 1 / 60, 2000 + 31 / 60, 5000 + 7 / 60, 7777 + 43 / 60]
    root = document.createElement('div')
    const grids = [0, 1].map(() => {
      const grid = document.createElement('div')
      grid.style.cssText = 'display:grid;position:absolute;left:0;top:0;width:10px'
      for (let i = 0; i < tracks.length; i++) grid.appendChild(document.createElement('div'))
      root.appendChild(grid)
      return grid
    })
    document.body.appendChild(root)
    grids[0].style.gridTemplateRows = tracks.map((t) => `${t}px`).join(' ')
    const live = Array.from(grids[0].children, (row) => row.getBoundingClientRect().height)
    grids[1].style.gridTemplateRows = nudgeTrackList(getComputedStyle(grids[0]).gridTemplateRows)
    const frozen = Array.from(grids[1].children, (row) => row.getBoundingClientRect().height)
    expect(frozen).toEqual(live)
  })

  it.each([
    ['implicit rows', ''],
    // An inline value that resolves against its context is re-resolved onto the clone inline,
    // where it outranks the frozen class.
    ['inline calc() rows', `repeat(${ROWS}, calc(32px * 1.2))`],
  ])('paints the last row of a 40-row grid with fractional tracks where the live page does (%s)', async (_, inlineRows) => {
    const mounted = mount(inlineRows)
    root = mounted.root
    const liveTop = mounted.mark.getBoundingClientRect().top - root.getBoundingClientRect().top

    const result = await snapdom(root, { embedFonts: false })
    const canvas = await result.toCanvas({ dpr: 1, scale: 1 })
    const row = firstDarkRow(canvas)

    // Chromium live: 40 x 38.390625 = 1535.625, painted from row 1536. With the tracks floored
    // the clone stacks 40 x 38.375 = 1535 and the mark starts a row early.
    expect(row).toBeGreaterThan(0)
    expect(Math.abs(row - liveTop)).toBeLessThan(0.5)
  })

  // A page whose grid nothing changes must not be captured again from scratch on every frame.
  // Read live, each track prints a hair under what the key froze: compared as one string, or
  // with the 2/1000px tolerance of a single length, the grid read as drifted on every frame and
  // the reconcile read it again. There is no counter of full captures: a frame the differential
  // path does not serve is one, so each frame must be attempted and served.
  it.each([
    // A 4-digit track, nudged by more than a 1/1000px compare would let through.
    ['implicit rows with a 4-digit track', ''],
    // Written inline, the list is re-resolved onto the clone inline (normalizeInlineStyleToComputed).
    ['an inline calc() track list with a 4-digit track', `calc(1000px + 234.453125px) repeat(${ROWS}, calc(32px * 1.2))`],
  ])('serves frame after frame of an untouched grid without a full capture or a re-read (%s)', async (_, inlineRows) => {
    const FRAMES = 5
    const mounted = mount(inlineRows)
    root = mounted.root
    const tall = document.createElement('div')
    tall.style.height = '1234.453125px'
    mounted.grid.prepend(tall)
    const rows = getComputedStyle(mounted.grid).gridTemplateRows
    expect(rows.startsWith('1234.')).toBe(true)
    for (let i = 0; i < 4; i++) await snapdom(root) // burst engaged, artifacts retained
    for (let f = 0; f < FRAMES; f++) {
      // Text that keeps the row's size: the grid's tracks stay as they are.
      mounted.grid.children[1 + f].textContent = f % 2 ? 'Ag' : 'Ab'
      await new Promise((resolve) => setTimeout(resolve, 0))
      const { attempts, served, reconciled } = __diffStats
      const frame = await snapdom(root)
      expect(__diffStats.attempts, `frame ${f}: attempted`).toBe(attempts + 1)
      expect(__diffStats.served, `frame ${f}: served without a full capture`).toBe(served + 1)
      expect(__diffStats.reconciled, `frame ${f}: no box read again`).toBe(reconciled)
      expect(frame.url, `frame ${f}: equals a full capture`).toBe((await snapdom(root, { burst: false })).url)
    }
    expect(getComputedStyle(mounted.grid).gridTemplateRows).toBe(rows)
  })
})
