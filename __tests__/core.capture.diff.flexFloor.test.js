// A flex item's min-width floor is its used width. On a differential frame a sibling that
// changed the row moves the item's width, so the item drifts and is read again: it keeps its
// width when the row starts to overflow and may shrink again when it stops.
import { describe, it, expect, afterEach } from 'vitest'
import { snapdom } from '../src/index.js'
import { __diffStats } from '../src/core/diff.js'

let host
afterEach(() => host?.remove())

/** First blue column on row y=10 of a capture: where the second item starts. */
const blueStart = async (el, opts) => {
  const canvas = await (await snapdom(el, { scale: 1, dpr: 1, embedFonts: false, ...opts })).toCanvas()
  const { data, width } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
  for (let x = 0; x < width; x++) {
    const i = (10 * width + x) * 4
    if (data[i] < 60 && data[i + 2] > 200) return x
  }
  return -1
}

describe('differential frame and the flex floor', () => {
  for (const [name, from, to] of [['starts', 50, 300], ['stops', 300, 50]]) {
    it(`a row that ${name} overflowing because a sibling's content changed`, async () => {
      host = document.createElement('div')
      host.style.cssText = 'position:absolute;left:0;top:0;width:300px;background:#fff'
      // Red item of 100px, then a blue item whose content is `from` wide, in a 200px row.
      host.innerHTML = '<div><div style="display:flex;width:200px;height:20px">' +
        '<div style="background:rgb(255,0,0)"><i style="display:block;width:100px;height:20px"></i></div>' +
        `<div style="background:rgb(0,0,255)"><i style="display:block;width:${from}px;height:20px"></i></div>` +
        '</div></div>'
      document.body.appendChild(host)
      const inner = host.querySelectorAll('i')[1]
      for (let i = 0; i < 3; i++) await snapdom(host, { scale: 1, dpr: 1, embedFonts: false })
      inner.style.width = to + 'px'
      const live = Math.round(inner.parentElement.getBoundingClientRect().left - host.getBoundingClientRect().left)
      const served = __diffStats.served
      expect(await blueStart(host)).toBe(live)
      expect(__diffStats.served).toBe(served + 1)
      expect(await blueStart(host, { burst: false })).toBe(live)
    })
  }
})

describe('differential frame and the floor of a wrapping row', () => {
  it('fractional items of a wrapping row do not drift on a frame that leaves them alone', async () => {
    // In a wrapping row the floor is a layout unit under the used width; the reconcile must
    // compare it the same way, or each item is read again on every frame.
    host = document.createElement('div')
    host.style.cssText = 'position:absolute;left:0;top:0;width:300px;background:#fff'
    host.innerHTML = '<div style="display:flex;flex-wrap:wrap;width:100px">' +
      '<div style="flex:1 1 0%;height:10px;background:rgb(255,0,0)"></div>'.repeat(6) + '</div>' +
      '<div style="height:10px"><i style="display:block;width:50px;height:10px"></i></div>'
    document.body.appendChild(host)
    for (let i = 0; i < 3; i++) await snapdom(host, { scale: 1, dpr: 1, embedFonts: false })
    host.querySelector('i').style.width = '80px'
    const { attempts, served, reconciled } = __diffStats
    await snapdom(host, { scale: 1, dpr: 1, embedFonts: false })
    expect(__diffStats.attempts).toBe(attempts + 1)
    expect(__diffStats.served).toBe(served + 1)
    expect(__diffStats.reconciled).toBe(reconciled)
  })

  /** Red and blue pixels on canvas row 5. A line that wraps falls outside the frozen height. */
  const firstLine = async (el, opts) => {
    const canvas = await (await snapdom(el, { scale: 1, dpr: 1, embedFonts: false, ...opts })).toCanvas()
    const { data, width } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
    let red = 0, blue = 0
    for (let x = 0; x < width; x++) {
      const i = (5 * width + x) * 4
      if (data[i] > 200 && data[i + 1] < 60 && data[i + 2] < 60) red++
      if (data[i] < 60 && data[i + 1] < 60 && data[i + 2] > 200) blue++
    }
    return { red, blue }
  }

  it("a row that only starts to wrap gets its items' wrapping floor, their widths unchanged", async () => {
    // Six flex:1 items of a 100px row are 16.671875px each in Blink: at that width as their
    // floor they fill a wrapping row past its end. Turning wrap on changes no item's box. The
    // row's own mutation rebuilds its subtree today, so the floors are written afresh; this
    // frame holds the result whichever path a later change takes.
    host = document.createElement('div')
    host.style.cssText = 'position:absolute;left:0;top:0;width:300px;background:#fff'
    // The row sits one level down: a change to a direct child of the root goes full.
    host.innerHTML = '<div><div style="display:flex;width:100px">' +
      '<div style="flex:1 1 0%;height:10px;background:rgb(255,0,0)"></div>'.repeat(5) +
      '<div style="flex:1 1 0%;height:10px;background:rgb(0,0,255)"></div></div></div>'
    document.body.appendChild(host)
    const row = host.firstElementChild.firstElementChild
    const widths = () => [...row.children].map((el) => getComputedStyle(el).width)
    for (let i = 0; i < 3; i++) await snapdom(host, { scale: 1, dpr: 1, embedFonts: false })
    const before = widths()
    row.style.flexWrap = 'wrap'
    expect(widths()).toEqual(before)
    const served = __diffStats.served
    // All six on the first line: the last one, blue, did not wrap.
    const line = await firstLine(host)
    expect(__diffStats.served).toBe(served + 1)
    expect(line.blue).toBeGreaterThanOrEqual(16)
    expect(line.red + line.blue).toBe(100)
    expect(await firstLine(host, { burst: false })).toEqual(line)
  })

  it("an item whose content changes moves its siblings' floors in a wrapping row", async () => {
    host = document.createElement('div')
    host.style.cssText = 'position:absolute;left:0;top:0;width:400px;background:#fff'
    host.innerHTML = '<div style="display:flex;flex-wrap:wrap;width:300px;height:20px">' +
      // Spans: their width is softened out of the key, so only the floor holds their box.
      '<span style="flex:1 1 0%;background:rgb(255,0,0)"><i style="display:block;width:100px;height:20px"></i></span>' +
      '<span style="flex:1 1 0%;background:rgb(0,0,255)"><i style="display:block;width:50px;height:20px"></i></span>' +
      '</div>'
    document.body.appendChild(host)
    for (let i = 0; i < 3; i++) await snapdom(host, { scale: 1, dpr: 1, embedFonts: false })
    host.querySelector('i').style.width = '250px'
    const blue = host.querySelectorAll('i')[1].parentElement
    const live = Math.round(blue.getBoundingClientRect().left - host.getBoundingClientRect().left)
    expect(live).toBe(250)
    const served = __diffStats.served
    expect(await blueStart(host)).toBe(live)
    expect(__diffStats.served).toBe(served + 1)
    expect(await blueStart(host, { burst: false })).toBe(live)
  })
})
