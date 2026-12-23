// Changes that leave no mutation record under the captured element: an event or a layout change
// beside it, focus on another branch, a font face added once loaded, a class inside the shadow
// tree the element is slotted into. Each capture is asked with the memo and without it.
import { describe, it, expect, afterEach, beforeAll } from 'vitest'
import { noteCaptured } from '../src/core/changes.js'
import { mount, unmount, paint, isRed, RED, BLUE } from './helpers/paint.js'

// A document is scanned once its captures can pay for it, and an unscanned one drops every
// snapshot on every change.
beforeAll(() => noteCaptured(document, 1e6))
afterEach(unmount)

const box = 'width:40px;height:40px;background:rgb(0,0,255)'
/** Two captures first: the page's snapshots and the memo have to be warm. */
const warm = async (el, options) => { await paint(el, options); await paint(el, options) }

describe.each([['memo', undefined], ['no memo', false]])('a change beside the captured element (%s)', (_, burst) => {
  it(':focus-within on a common ancestor, focus moving in another branch', async () => {
    const host = mount(`<style>.hint{${box}}.fw:focus-within .hint{background:rgb(255,0,0)}</style>
      <div class="fw"><section><div class="hint"></div></section><p><button>go</button></p></div>`)
    const card = host.querySelector('section'), button = host.querySelector('button')
    await warm(card, { burst })
    button.focus()
    expect((await paint(card, { burst })).at(20, 20)).toEqual(RED)
    button.blur()
    expect((await paint(card, { burst })).at(20, 20)).toEqual(BLUE)
  })

  it('a class inside the shadow tree the element is slotted into', async () => {
    const host = mount('<div><b style="display:block;width:40px;height:40px"></b></div>')
    const shell = host.firstElementChild
    const root = shell.attachShadow({ mode: 'open' })
    root.innerHTML = '<style>::slotted(b){background:rgb(0,0,255)}.on ::slotted(b){background:rgb(255,0,0)}</style><div><slot></slot></div>'
    const b = host.querySelector('b')
    await warm(b, { burst })
    root.querySelector('div').className = 'on'
    expect((await paint(b, { burst })).at(20, 20)).toEqual(RED)
  })

  it('a font face that was loaded before it was added', async () => {
    const url = new URL('./fixtures/fonts/inter-400.woff2', import.meta.url).href
    const localFonts = [{ family: 'snapdom-late', src: url }]
    const host = mount('<span style="font:40px/40px snapdom-late,monospace;background:rgb(255,0,0)">iiiiii</span>')
    await warm(host, { burst, localFonts })
    expect((await paint(host, { burst, localFonts })).box(isRed)[2]).toBeGreaterThan(110)
    const face = await new FontFace('snapdom-late', `url(${url})`).load()
    document.fonts.add(face)
    try {
      const live = host.querySelector('span').getBoundingClientRect().width
      expect(live).toBeLessThan(100)
      expect((await paint(host, { burst, localFonts })).box(isRed)[2]).toBeLessThan(live + 2)
    } finally { document.fonts.delete(face) }
  })
})

describe('the memo', () => {
  it('ends when the root is resized with no record', async () => {
    const host = mount(`<div style="display:flex;width:300px"><div class="card" style="flex:1;height:20px;background:rgb(255,0,0)"></div>
      <div class="side" style="width:0"></div></div>`)
    const card = host.querySelector('.card')
    await warm(card, { burst: undefined })
    const grown = host.querySelector('.side').animate([{ width: '200px' }, { width: '200px' }], { duration: 1, fill: 'forwards' })
    await grown.finished
    expect((await paint(card, { burst: undefined })).box(isRed)[2]).toBe(100)
  })

  it('does not keep the frame of a capture an outside event landed in', async () => {
    const host = mount(`<style>input:checked + .r{background:rgb(255,0,0)!important}</style>
      <input type="checkbox"><div class="r" style="${box}"></div>`)
    const r = host.querySelector('.r')
    // The click lands between the clone and the end of the first capture.
    let clicks = 0
    const late = { name: 'late-click', pure: true, afterClone: () => { if (!clicks++) host.querySelector('input').click() } }
    const options = { burst: undefined, plugins: [late] }
    expect((await paint(r, options)).at(20, 20)).toEqual(BLUE)
    expect((await paint(r, options)).at(20, 20)).toEqual(RED)
  })
})
