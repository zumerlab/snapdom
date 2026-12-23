// An id, and a radio group, end at their shadow root. The capture is one document, where the
// first gradient `a` painted every icon and the last checked radio unchecked the others.
import { describe, it, expect, afterEach } from 'vitest'
import { mount, unmount, paint, svgText, isRed, RED, BLUE } from './helpers/paint.js'

const icon = (color, body) => '<svg width="40" height="20" style="display:block"><defs>' +
  `<linearGradient id="a"><stop stop-color="${color}"/></linearGradient>` +
  `<symbol id="b"><rect width="40" height="20" fill="${color}"/></symbol>` +
  `<clipPath id="c"><rect x="${color === 'red' ? 0 : 20}" width="20" height="20"/></clipPath></defs>${body}</svg>`

/** A 40px column of components, one per shadow content. */
function components(...contents) {
  const host = mount('<div></div>'.repeat(contents.length), 'width:40px')
  contents.forEach((html, i) => { host.children[i].attachShadow({ mode: 'open' }).innerHTML = html })
  return host
}

describe('names that end at a shadow root', () => {
  afterEach(unmount)

  it.each([
    ['a fill', '<rect width="40" height="20" fill="url(#a)"/>'],
    ['a fill in a style', '<rect width="40" height="20" style="fill:url(#a)"/>'],
    ['a <use>', '<use href="#b"/>'],
  ])('paints each component with its own def through %s', async (_, body) => {
    const { at } = await paint(components(icon('red', body), icon('blue', body)))
    expect(at(20, 10)).toEqual(RED)
    expect(at(20, 30)).toEqual(BLUE)
  })

  it('clips an HTML element with the def of its own component', async () => {
    const box = '<div style="width:40px;height:20px;background:red;clip-path:url(#c)"></div>'
    const { at } = await paint(components(icon('red', '') + box, icon('blue', '') + box))
    expect(isRed(...at(10, 30))).toBe(true)
    expect(isRed(...at(30, 30))).toBe(false)
    expect(isRed(...at(10, 70))).toBe(false)
    expect(isRed(...at(30, 70))).toBe(true)
  })

  it('leaves the ids of the captured tree and the ones that do not repeat alone', async () => {
    const body = '<rect width="40" height="20" fill="url(#a)"/>'
    const host = components(icon('red', body).replace('id="b"', 'id="only"'))
    host.insertAdjacentHTML('beforeend', icon('blue', body))
    const { at } = await paint(host)
    expect(at(20, 10)).toEqual(RED)
    expect(at(20, 30)).toEqual(BLUE)
    const svg = await svgText(host)
    expect(svg).toContain('id="only"')
    expect(svg.match(/id="a"/g)).toHaveLength(1)
  })

  it('keeps the checked radio of each component', async () => {
    const field = '<input type="radio" name="g" checked style="display:block;margin:0;width:20px;height:20px;accent-color:red">'
    const { at } = await paint(components(field, field))
    // The first mark is the one that was lost, so the two halves must be alike.
    for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) expect(at(x, y)).toEqual(at(x, y + 20))
  })
})
