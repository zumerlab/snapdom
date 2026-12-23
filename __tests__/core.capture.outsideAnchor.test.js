// An absolutely positioned box counts its left/top from a containing block the capture may
// leave out: a badge placed from the card around the captured element. The clone has no such
// block, so the box is placed again from the captured element's own corner.
import { describe, it, expect, afterEach } from 'vitest'
import { __diffStats } from '../src/core/diff.js'
import { mount, unmount, paint, isRed } from './helpers/paint.js'

afterEach(unmount)

const badge = 'position:absolute;width:10px;height:10px;background:rgb(255,0,0)'
const card = (inner, style = '') => `<div style="position:relative;width:300px;height:200px;box-sizing:border-box;border:5px solid;padding:45px 0 0 45px;${style}">
  <div class="r" style="width:150px;height:100px;background:rgb(0,0,255)">${inner}</div></div>`

describe('a box anchored outside the captured element', () => {
  it.each([
    ['left and top', 'left:60px;top:65px', '', [15, 20]],
    ['right and bottom', 'right:200px;bottom:100px', '', [35, 35]],
    ['its static position', 'margin:3px', '', [3, 3]],
    ['a scrolled containing block', 'left:60px;top:85px', 'overflow:auto', [15, 40]],
    ['a scaled one', 'left:60px;top:65px', 'transform:scale(.5)', [15, 20]],
  ])('keeps its place: %s', async (_, at, style, [x, y]) => {
    const host = mount(card(`<b style="${badge};${at}"></b>`, style))
    if (style.startsWith('overflow')) {
      host.querySelector('.r').style.marginBottom = '400px'
      host.firstElementChild.scrollTop = 30
    }
    const box = (await paint(host.querySelector('.r'))).box(isRed)
    expect(box).toEqual([x, y, x + 10, y + 10])
  })

  it('keeps it in a differential recapture', async () => {
    const host = mount(card(`<section><b style="${badge};left:60px;top:65px"><i></i></b></section>`))
    const r = host.querySelector('.r')
    await paint(r, { burst: undefined })
    const served = __diffStats.served
    host.querySelector('i').textContent = 'x'
    expect((await paint(r, { burst: undefined })).box(isRed)).toEqual([15, 20, 25, 30])
    expect(__diffStats.served).toBe(served + 1)
  })
})
