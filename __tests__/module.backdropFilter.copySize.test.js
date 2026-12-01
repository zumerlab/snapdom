import { describe, it, expect, afterEach, vi } from 'vitest'
import { snapdom } from '../src/index.js'
import { prepareClone } from '../src/core/prepare.js'
import { createContext } from '../src/core/context.js'
import { emulateBackdropFilters } from '../src/modules/backdropFilter.js'

// Each frosted element gets a copy of the clone to blur. A copy of the whole clone, author
// sheets and all, made the SVG grow with every frosted element (#576). The copies keep what
// the frost can show and, as clip mode does, only the boxes of the rest.

const BLOCKS = 30
// A 1x1 red GIF.
const RED = 'data:image/gif;base64,R0lGODlhAQABAIABAP8AAP///ywAAAAAAQABAAACAkQBADs='

/** A tall page in a <main>: a badge, blocks of text, then a striped band with a frosted panel. */
function mountPage(panelStyle) {
  const root = document.createElement('div')
  root.style.cssText = 'position:relative;width:300px;font:14px/20px sans-serif;background:#fff'
  root.innerHTML =
    '<style>.block{margin:12px 0;padding:6px;border:1px solid #ccc}</style><main>' +
    `<div id="badge" style="position:absolute;right:0;top:0;padding:4px;background:url(${RED})"><b>New</b></div>` +
    Array.from({ length: BLOCKS }, (_, i) => `<div class="block" data-b="${i}"><p>Block ${i}</p><span>text</span></div>`).join('') +
    '<div id="band" style="position:relative;height:60px;background:repeating-linear-gradient(45deg,#000 0 10px,#fff 10px 20px)">' +
    `<div id="panel" style="position:absolute;left:40px;top:10px;width:120px;height:40px;${panelStyle}"></div></div></main>`
  document.body.appendChild(root)
  return root
}

/** The copy of the clone inside the panel's frost. */
async function frostCopy(root) {
  const { clone, nodeMap } = await prepareClone(root, createContext({}))
  emulateBackdropFilters(root, clone, nodeMap)
  return { clone, copy: clone.querySelector('#panel').firstElementChild.firstElementChild }
}

describe('backdrop-filter copies', () => {
  let root
  afterEach(() => { root?.remove(); vi.restoreAllMocks() })

  it('carry no copy of the author sheets', async () => {
    root = mountPage('backdrop-filter:blur(2px)')
    const { clone, copy } = await frostCopy(root)
    const copied = [...copy.querySelectorAll('style')]
    expect(copied.length).toBeGreaterThan(0)
    for (const style of copied) expect(style.textContent).toBe('')
    expect(clone.querySelector(':scope > style').textContent).toContain('.block')
  })

  it('keep only the boxes of what paints far from the frosted element', async () => {
    root = mountPage('backdrop-filter:blur(2px)')
    const { clone, copy } = await frostCopy(root)
    const far = copy.querySelector('[data-b="0"]')
    expect(far.children.length).toBe(0)
    expect(far.style.visibility).toBe('hidden')
    // An absolute box keeps the style it was cloned with, frozen at its size, but no image.
    const badge = copy.querySelector('#badge')
    expect(clone.querySelector('#badge').style.backgroundImage).toContain('data:image/gif')
    expect(badge.style.backgroundImage).toBe('none')
    expect(badge.children.length).toBe(0)
    expect(badge.style.visibility).toBe('hidden')
    expect(badge.className).not.toBe('')
    expect(badge.className).toBe(clone.querySelector('#badge').className)
    expect(badge.style.width).toBe(`${root.querySelector('#badge').offsetWidth}px`)
    expect(copy.querySelector('#band')).not.toBeNull()
  })

  it('keep what the blur reaches', async () => {
    // Block 26 ends about 300px above the panel: out of reach of blur(2px), which reads 6px
    // out, and within reach of blur(110px), which reads 330px out.
    root = mountPage('backdrop-filter:blur(2px)')
    expect((await frostCopy(root)).copy.querySelector('[data-b="26"] p')).toBeNull()
    root.remove()
    root = mountPage('backdrop-filter:blur(110px)')
    expect((await frostCopy(root)).copy.querySelector('[data-b="26"] p')).not.toBeNull()
  })

  it('still line up with what is under the frosted element', async () => {
    // brightness(1) changes no pixel, so the frost must show exactly the stripes under it.
    // Every block becomes a husk, and the first one's margin collapses through <main> and the
    // root's top edge: a husk that took it back moved the band 12px down in the copy.
    root = mountPage('backdrop-filter:brightness(1)')
    const frosted = await snapdom.toCanvas(root, { embedFonts: false, scale: 1, dpr: 1 })
    root.querySelector('#panel').style.backdropFilter = 'none'
    const plain = await snapdom.toCanvas(root, { embedFonts: false, scale: 1, dpr: 1 })
    const panel = root.querySelector('#panel').getBoundingClientRect()
    const base = root.getBoundingClientRect()
    const x = Math.round(panel.left - base.left), y = Math.round(panel.top - base.top)
    const a = frosted.getContext('2d').getImageData(x + 4, y + 4, 100, 30).data
    const b = plain.getContext('2d').getImageData(x + 4, y + 4, 100, 30).data
    let differing = 0
    for (let i = 0; i < a.length; i += 4) {
      if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 30) differing++
    }
    expect(differing).toBe(0)
  })

  it('read the layout of each box once for all the frosted elements', async () => {
    // Every copy holds the 200 rows, and each frosted element culls them for its own window.
    // The page does not change while the copies are trimmed, so they share the reads: 20 panels
    // read about as much layout as one. Each read its own made 1,000 rows under 20 panels
    // slower to capture than the uncut copies. The rows count, so they do not fold into one
    // spacer: each husk measures its own size and the gaps to its siblings.
    const reads = async (panels) => {
      root = document.createElement('div')
      root.style.cssText = 'position:relative;width:300px;font:14px/20px sans-serif'
      root.innerHTML =
        Array.from({ length: 200 }, (_, i) =>
          `<div style="counter-increment:row;margin:4px 0"><b>${i}</b> <span>row</span></div>`).join('') +
        Array.from({ length: panels }, (_, i) =>
          `<div style="position:absolute;left:20px;top:${40 + i * 200}px;width:120px;height:40px;backdrop-filter:blur(4px)"></div>`).join('')
      document.body.appendChild(root)
      const { clone, nodeMap } = await prepareClone(root, createContext({}))
      const spies = {
        rect: vi.spyOn(Element.prototype, 'getBoundingClientRect'),
        scrollWidth: vi.spyOn(Element.prototype, 'scrollWidth', 'get'),
        scrollHeight: vi.spyOn(Element.prototype, 'scrollHeight', 'get'),
        offsetWidth: vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get'),
        offsetHeight: vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get'),
      }
      emulateBackdropFilters(root, clone, nodeMap)
      const n = {}
      for (const [k, spy] of Object.entries(spies)) {
        n[k] = spy.mock.calls.length
        spy.mockRestore()
      }
      root.remove()
      return n
    }
    const one = await reads(1)
    const twenty = await reads(20)
    for (const k of Object.keys(one)) {
      expect(one[k], k).toBeGreaterThan(150)
      expect(twenty[k], k).toBeLessThan(one[k] * 1.5)
    }
  })

  it('keep a prelude-less @scope sheet and empty the rest', async () => {
    root = document.createElement('div')
    root.style.cssText = 'position:relative;width:300px;height:200px'
    root.innerHTML =
      '<style>.plain{color:red}</style>' +
      '<div><style>@scope { .scoped { color: blue } }</style><p class="scoped">x</p></div>' +
      '<div id="panel" style="position:absolute;left:0;top:0;width:100px;height:50px;backdrop-filter:blur(2px)"></div>'
    document.body.appendChild(root)
    const { copy } = await frostCopy(root)
    const copied = [...copy.querySelectorAll('style:not([data-sd])')].map(s => s.textContent)
    expect(copied.filter(t => t.includes('@scope')).length).toBe(1)
    expect(copied.filter(t => t.includes('.plain')).length).toBe(0)
  })
})
