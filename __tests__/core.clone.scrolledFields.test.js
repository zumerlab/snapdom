// A <textarea> or an <input> scrolled to its end was captured from its start: the scroll of a
// field is no attribute, and the browser that draws the SVG lays the text out from the top.
import { describe, it, expect, afterEach } from 'vitest'
import { mount, unmount, paint, isRed } from './helpers/paint.js'

afterEach(unmount)

const isBlue = (r, g, b, a) => a > 200 && b > 200 && r < 100 && g < 100
const T = 'font:16px/20px monospace;color:rgb(0,0,255);background:rgb(255,255,255);border:2px solid rgb(255,0,0);margin:0;'

describe('a scrolled field', () => {
  it('a <textarea> keeps its lines, its box and its wrapping', async () => {
    const host = mount(`<textarea style="${T}width:100px;height:40px;padding:0;overflow:hidden;resize:none">\n\n\n\nMMMMMMMMMMMMMMM</textarea>`)
    const area = host.firstElementChild
    expect((await paint(area)).box(isBlue)).toBeNull()
    area.scrollTop = 999
    const { box, width, height } = await paint(area)
    expect([width, height]).toEqual([104, 44])
    expect(box(isRed)).toEqual([0, 0, 104, 44])
    // Ten letters of 9.6px on the last line but one, the rest under them.
    const [l, t, , b] = box(isBlue)
    expect(l).toBeLessThan(5)
    expect(t).toBeLessThan(12)
    expect(b).toBeGreaterThan(30)
  })

  it('a <textarea> sizes its box whatever the page rules say', async () => {
    const host = mount(`<style>.nothing{width:1px!important}</style>
      <textarea style="${T}width:100px;height:40px;padding:10px;resize:none">a</textarea>`)
    expect((await paint(host.querySelector('textarea'))).box(isRed)).toEqual([0, 0, 124, 64])
  })

  it.each(['ltr', 'rtl'])('an <input> shows the end of its text (%s)', async (dir) => {
    const text = dir === 'ltr' ? '..............................MMMMMMMM' : '..............................אאאאאאאא'
    const host = mount(`<input dir="${dir}" style="${T}width:60px;padding:0" value="${text}">`)
    const input = host.firstElementChild
    const tall = (r) => { const b = r.box(isBlue); return b[3] - b[1] }
    expect(tall(await paint(input))).toBeLessThan(5)
    input.scrollLeft = dir === 'ltr' ? 9999 : -9999
    expect(tall(await paint(input))).toBeGreaterThan(7)
  })
})
