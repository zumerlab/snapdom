// `appearance: none` with the mark drawn in ::after is how a custom checkbox is made. The pass
// writes a pseudo as a child span, and nothing inside an <input> renders.
import { it, expect, afterEach, describe } from 'vitest'
import { snapdom } from '../src/index.js'
import { mount, unmount, paint, RED } from './helpers/paint.js'

const CSS_TEXT = `<style>
  .c { appearance: none; width: 20px; height: 20px; margin: 0; display: block; position: relative; background: #fff }
  .c:checked::after { content: ""; position: absolute; inset: 4px; background: red }
</style>`

describe('a pseudo-element of an <input>', () => {
  afterEach(unmount)

  it('paints the mark of a checked box, and none on the others', async () => {
    const host = mount(CSS_TEXT + '<input class="c" type="checkbox" checked><input class="c" type="checkbox"><input class="c" type="radio" checked>')
    const { at } = await paint(host)
    expect([at(10, 10), at(10, 30), at(10, 50)]).toEqual([RED, [255, 255, 255, 255], RED])
  })

  it('keeps a column of native boxes a column', async () => {
    const host = mount('<input type="checkbox" checked style="display:block;margin:0;width:20px;height:20px"><input type="checkbox" checked style="display:block;margin:0;width:20px;height:20px">')
    const { box } = await paint(host)
    const [, , right, bottom] = box((r, g, b, a) => a > 200)
    expect([right <= 20, bottom > 30]).toEqual([true, true])
  })

  it('follows a box checked between two captures', async () => {
    const host = mount(CSS_TEXT + '<div><input class="c" type="checkbox"></div><p>text</p>')
    const live = { burst: true }
    await paint(host, live)
    host.querySelector('input').checked = true
    expect((await paint(host, live)).at(10, 10)).toEqual(RED)
    host.querySelector('p').textContent = 'changed'
    expect((await paint(host, live)).at(10, 10)).toEqual(RED)
    host.querySelector('input').checked = false
    expect((await paint(host, live)).at(10, 10)).toEqual([255, 255, 255, 255])
    expect((await snapdom(host)).url).not.toContain('data-sd-p1')
  })
})
