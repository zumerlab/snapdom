// Two properties that paint nothing and still place boxes.
import { it, expect, afterEach, describe } from 'vitest'
import { mount, unmount, paint, isRed, BLUE } from './helpers/paint.js'

describe('properties that only place boxes', () => {
  afterEach(unmount)

  it('a query container keeps the margins of its content inside', async () => {
    const host = mount('<div style="container-type:inline-size;background:blue"><p style="margin:16px 0;height:18px;background:red"></p></div><footer style="height:20px"></footer>')
    const { at, box } = await paint(host)
    expect(at(2, 5)).toEqual(BLUE)
    expect(box(isRed)).toEqual([0, 16, 400, 34])
  })

  const anchored = CSS.supports('position-area', 'bottom')
  it.runIf(anchored)('a box placed against an anchor stays beside it', async () => {
    const host = mount(`<div style="position:relative;height:100px">
      <b style="anchor-name:--a;position:absolute;left:100px;top:20px;width:40px;height:20px"></b>
      <i style="position:absolute;position-anchor:--a;position-area:bottom;width:20px;height:20px;background:red"></i></div>`)
    expect((await paint(host)).box(isRed)).toEqual([110, 40, 130, 60])
  })

  it.runIf(anchored)('and so does one that names the anchor in its offsets', async () => {
    const host = mount(`<div style="position:relative;height:100px">
      <b style="anchor-name:--a;position:absolute;left:100px;top:20px;width:40px;height:20px"></b>
      <i style="position:absolute;position-anchor:--a;top:anchor(bottom);left:anchor(right);width:20px;height:20px;background:red"></i></div>`)
    expect((await paint(host)).box(isRed)).toEqual([140, 40, 160, 60])
  })
})
