// The backdrop of a frosted element is what paints under it, which is not what precedes it in
// the tree: a header is often written before the content it blurs. invert(1) stands for the
// blur, so a backdrop that is missing, or that holds too much, shows as another color.
import { describe, it, expect, afterEach } from 'vitest'
import { mount, unmount, paint, svgText } from './helpers/paint.js'

const CYAN = [0, 255, 255, 255]
const bar = (style, tag = 'header') => `<${tag} style="height:20px;backdrop-filter:invert(1);${style}"></${tag}>`
const RED_BLOCK = '<main style="height:40px;background:red"></main>'

/** Channel by channel, because the engines round a half-transparent color apart. */
const near = (got, want) => got.forEach((v, i) => expect(Math.abs(v - want[i]), `${got} against ${want}`).toBeLessThan(4))

describe('what a frosted element is drawn over', () => {
  afterEach(unmount)

  it.each([
    ['an absolute header', bar('position:absolute;left:0;right:0;top:0') + RED_BLOCK],
    ['a sticky header', bar('position:sticky;top:0;margin-bottom:-20px;z-index:2') + RED_BLOCK],
    ['a header inside a raised box', `<nav style="position:relative;z-index:1">${bar('position:absolute;left:0;right:0;top:0')}</nav>${RED_BLOCK}`],
    ['a header above a lower level', bar('position:absolute;left:0;right:0;top:0;z-index:2') + `<div style="position:relative;z-index:1">${RED_BLOCK}</div>`],
  ])('holds the content that %s comes before', async (_, html) => {
    const { at } = await paint(mount(html, 'position:relative;background:#fff'))
    near(at(200, 10), CYAN)
    near(at(200, 30), [255, 0, 0, 255])
  })

  it.each([
    ['written before it, on a higher level', 9, true],
    ['written after it, on the same level', 0, false],
  ])('leaves out a box %s', async (_, z, first) => {
    const box = `<div style="position:absolute;z-index:${z};left:0;top:0;width:100px;height:20px;background:rgba(0,0,255,.5)"></div>`
    const glass = bar('position:absolute;z-index:0;left:0;right:0;top:0')
    const { at } = await paint(mount(RED_BLOCK + (first ? box + glass : glass + box), 'position:relative;background:#fff'))
    // Half blue over cyan. With the box in the backdrop as well, over its inverse.
    near(at(50, 10), [0, 128, 255, 255])
    near(at(200, 10), CYAN)
  })

  it.each([
    ['a flex row', 'display:flex;gap:10px', 'flex:1'],
    ['a centered line', 'text-align:center;font-size:0', 'display:inline-block;width:100px;margin:0 5px'],
    ['a grid', 'display:grid;grid-template-columns:repeat(3,1fr);gap:10px', ''],
  ])('keeps the other cards of %s in their place', async (_, row, card) => {
    const cards = bar(`background:rgba(255,255,255,.5);${card}`, 'div').repeat(3)
    const { at } = await paint(mount(cards, `background:red;${row}`))
    // Half white over cyan, on the three of them. The cards sit within each other's reach.
    for (const x of [67, 200, 333]) near(at(x, 10), [128, 255, 255, 255])
  })

  it('does not copy what comes after it and lies elsewhere', async () => {
    const el = mount(`<div style="height:20px;background:red">before</div>${bar('position:absolute;left:0;right:0;top:0')}${'<p>elsewhere</p>'.repeat(3)}`, 'position:relative')
    const svg = await svgText(el)
    expect(svg.split('>before<')).toHaveLength(3)
    expect(svg.split('>elsewhere<')).toHaveLength(4)
  })
})
