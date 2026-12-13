// A captured <li> is the only item of no list in the clone, so its marker restarted at 1
// instead of the number the page shows (#610).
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
  const svg = decodeURIComponent((await snapdom(el, { cache: 'disabled' })).url.split(',')[1])
  const root = svg.match(/<li id="t"[^>]*>/)
  expect(root, 'the clone holds the <li>').toBeTruthy()
  return root[0]
}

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
    const style = 'font:20px/24px monospace;margin:0;padding:0;list-style-position:inside;background:#fff;color:#000;width:120px'
    const h = mount(`<ol id="list" style="${style}" start="7"><li style="height:24px;background:#fff">x</li><li id="t" style="height:24px;background:#fff">x</li></ol>`)
    const canvas = (el) => snapdom.toCanvas(el, { dpr: 1, cache: 'disabled', embedFonts: false })
    // The browser numbers the items of a captured <ol> itself: its second row is the reference.
    const [item, whole] = await Promise.all([canvas(h.querySelector('#t')), canvas(h.querySelector('#list'))])
    const got = item.getContext('2d').getImageData(0, 0, 120, 24).data
    const ref = whole.getContext('2d').getImageData(0, 24, 120, 24).data
    let diff = 0
    for (let i = 0; i < got.length; i += 4) if (Math.abs(got[i] - ref[i]) > 64) diff++
    expect(diff).toBe(0)
  })
})
