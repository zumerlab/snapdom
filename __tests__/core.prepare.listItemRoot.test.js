// A captured <li>, or one a captured wrapper holds, is an item of no list in the clone, so its
// marker restarted at 1 instead of the number the page shows (#610, #615).
import { afterEach, describe, expect, it } from 'vitest'
import { snapdom } from '../src/index.js'

let host
afterEach(() => { host?.remove(); host = null })

function mount(html) {
  host = document.createElement('div')
  host.innerHTML = html
  document.body.appendChild(host)
  return host
}

async function cloneRootStyle(el) {
  return itemStyle(el, 't')
}

async function itemStyle(el, id) {
  const svg = decodeURIComponent((await snapdom(el, { cache: 'disabled' })).url.split(',')[1])
  const root = svg.match(new RegExp(`<li id="${id}"[^>]*>`))
  expect(root, 'the clone holds the <li>').toBeTruthy()
  return root[0]
}

// Captures `el` and the whole list at dpr 1 and counts the pixels where `el` differs from the
// list's rows from `top` down: the browser numbers the items of a captured <ol> itself.
async function diffFromList(el, list, top, width, height) {
  const canvas = (node) => snapdom.toCanvas(node, { dpr: 1, cache: 'disabled', embedFonts: false })
  const [part, whole] = await Promise.all([canvas(el), canvas(list)])
  const got = part.getContext('2d').getImageData(0, 0, width, height).data
  const ref = whole.getContext('2d').getImageData(0, top, width, height).data
  let diff = 0
  for (let i = 0; i < got.length; i += 4) if (Math.abs(got[i] - ref[i]) > 64) diff++
  return diff
}

const ROW = 'height:24px;background:#fff'
const LIST = 'font:20px/24px monospace;margin:0;padding:0;list-style-position:inside;background:#fff;color:#000;width:120px'

describe('a captured list item keeps its number', () => {
  it('numbers the item from its list', async () => {
    const h = mount('<ol start="3"><li>Drain</li><li value="7">Replace</li><li id="t">Refill</li></ol>')
    expect(await cloneRootStyle(h.querySelector('#t'))).toMatch(/counter-set:\s*list-item 8/)
  })

  it('numbers the second item of a plain list 2', async () => {
    const h = mount('<ol><li>First</li><li id="t">Second</li></ol>')
    expect(await cloneRootStyle(h.querySelector('#t'))).toMatch(/counter-set:\s*list-item 2/)
  })

  it('counts down in a reversed list', async () => {
    const h = mount('<ol reversed><li id="t">a</li><li>b</li><li>c</li></ol>')
    expect(await cloneRootStyle(h.querySelector('#t'))).toMatch(/counter-set:\s*list-item 3/)
  })

  it('leaves the first item alone', async () => {
    const h = mount('<ol><li id="t">First</li><li>Second</li></ol>')
    expect(await cloneRootStyle(h.querySelector('#t'))).not.toMatch(/counter-set:\s*list-item/)
  })

  it('paints the number the page shows', async () => {
    const h = mount(`<ol id="list" style="${LIST}" start="7"><li style="${ROW}">x</li><li id="t" style="${ROW}">x</li></ol>`)
    expect(await diffFromList(h.querySelector('#t'), h.querySelector('#list'), 24, 120, 24)).toBe(0)
  })
})

describe('a list item inside a captured wrapper keeps its number (#615)', () => {
  it('numbers the item from its list', async () => {
    const h = mount('<ol start="3"><li>Drain</li><li value="7">Replace</li><div id="w"><li id="t">Refill</li></div></ol>')
    expect(await itemStyle(h.querySelector('#w'), 't')).toMatch(/counter-set:\s*list-item 8/)
  })

  it('sets the first wrapped item and lets the rest count on', async () => {
    const h = mount('<ol><li>a</li><div id="w"><li id="t">b</li><li id="u">c</li></div></ol>')
    const w = h.querySelector('#w')
    expect(await itemStyle(w, 't')).toMatch(/counter-set:\s*list-item 2/)
    expect(await itemStyle(w, 'u')).not.toMatch(/counter-set:\s*list-item/)
  })

  it('leaves a nested list to count itself', async () => {
    const h = mount('<ol><li>a</li><div id="w"><ol><li id="t">x</li><li id="u">y</li></ol></div></ol>')
    const w = h.querySelector('#w')
    expect(await itemStyle(w, 't')).not.toMatch(/counter-set:\s*list-item/)
    expect(await itemStyle(w, 'u')).not.toMatch(/counter-set:\s*list-item/)
  })

  it('paints the numbers the page shows', async () => {
    const h = mount(`<ol id="list" style="${LIST}" start="7"><li style="${ROW}">x</li><div id="w"><li style="${ROW}">x</li><li style="${ROW}">x</li></div></ol>`)
    expect(await diffFromList(h.querySelector('#w'), h.querySelector('#list'), 24, 120, 48)).toBe(0)
  })

  it('paints the numbers of a reversed list', async () => {
    const h = mount(`<ol id="list" style="${LIST}" reversed><li style="${ROW}">x</li><div id="w"><li style="${ROW}">x</li><li style="${ROW}">x</li></div></ol>`)
    expect(await diffFromList(h.querySelector('#w'), h.querySelector('#list'), 24, 120, 48)).toBe(0)
  })
})
