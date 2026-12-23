// ::first-letter styles the first letter of the first line, wherever it stands. The clone wrapped
// the first letter of the element's own text, which `<p><strong>Note:</strong> this` has later.
import { describe, it, expect, afterEach } from 'vitest'
import { isFirefox } from '../src/utils/browser.js'
import { mount, unmount, paint, svgText, isRed } from './helpers/paint.js'

const CSS = '<style>.fl::first-letter{color:red;font-size:40px}</style>'
const FONT = 'margin:0;font:20px/40px Arial,sans-serif;color:#00f'

describe('::first-letter away from the element\'s own text', () => {
  afterEach(unmount)

  it.each([
    ['in an inline child', `<p class="fl" style="${FONT}"><strong>HH</strong> HHHH</p>`, 0],
    ['in a block child', `<article class="fl" style="${FONT}"><p style="margin:0">HHHHHH</p></article>`, 0],
    ['in a ::before', `<style>.b::before{content:"HH "}</style><p class="fl b" style="${FONT}">HHHH</p>`, 0],
    ['in the text itself', `<p class="fl" style="${FONT}">HHHHHH</p>`, 0],
  ])('colors the letter %s', async (_, html) => {
    const el = mount(CSS + html, 'background:#fff').lastElementChild
    const { box } = await paint(el)
    // Firefox gives a block no first letter from the block inside it, on the page either.
    if (isFirefox() && el.localName === 'article') return expect(box(isRed)).toBeNull()
    const [left, , right] = box(isRed)
    // A 40px H is 29px wide, and only the first one is red.
    expect(left).toBeLessThan(8)
    expect(right).toBeLessThan(40)
  })

  it('still wraps a letter that leads the element\'s own text', async () => {
    // The vector and PDF plugins read this span (snapdom-vector, src/adapters/snapdom.js).
    const el = mount(CSS + `<p class="fl" style="${FONT}">Hello</p>`).lastElementChild
    expect(await svgText(el)).toMatch(/data-snapdom-pseudo="::first-letter"[^>]*>H</)
  })
})
