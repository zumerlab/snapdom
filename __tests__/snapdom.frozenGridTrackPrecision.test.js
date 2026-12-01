// A frozen grid track list must lay out at the live track sizes, not 1/64px under them.
//
// A grid container's resolved `grid-template-rows` is its used tracks, and getStyleKey froze it
// as read. Blink prints each track at 6 significant digits and floors the length it parses back
// onto its 1/64px grid, so a 38.390625px row (32px text at line-height 1.2) came back as
// "38.3906px" and laid out at 38.375. Every row of a grid lost 1/64px: on a real page an
// `align-items: end` heading sat 1/64px up in its 226.78125px row ("226.781px"), across the .5
// that rounds its baseline, and painted one pixel higher than the live page.
//
// WebKit and Gecko keep the tracks, so this goes red only in Chromium. It runs on all three
// engines as a guard on the nudge itself. Height precision is pinned separately by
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
    // must not be pushed past its size.
    const tracks = [38.390625, 226.78125, 467.203125, 999.984375, 1234.453125, 4321.234375, 9876.546875, 10000.5, 15000.5]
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

  it('keeps the nudged tracks through a differential frame that leaves the grid alone', async () => {
    const mounted = mount()
    root = mounted.root
    // A 4-digit track as well, nudged by more than a 1/1000px compare would let through.
    const tall = document.createElement('div')
    tall.style.height = '1234.453125px'
    mounted.grid.prepend(tall)
    for (let i = 0; i < 4; i++) await snapdom(root) // burst engaged, artifacts retained
    mounted.grid.children[4].textContent = 'Ab'
    await new Promise((resolve) => setTimeout(resolve, 0))
    const { served, reconciled } = __diffStats
    const frame = await snapdom(root)
    // Read live, a track prints a hair under what the key froze; compared as one string, the
    // grid read as drifted and was re-read on every frame.
    expect(__diffStats.served).toBe(served + 1)
    expect(__diffStats.reconciled).toBe(reconciled)
    expect(frame.url).toBe((await snapdom(root, { burst: false })).url)
  })
})
