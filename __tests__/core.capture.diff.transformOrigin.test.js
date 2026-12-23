// The point a box scales around is a used value: it follows the box's height, and an `auto`
// height is nowhere else in the style key. Tailwind 4 writes `scale-*` as the `scale` property.
import { describe, it, expect, afterEach } from 'vitest'
import { snapdom } from '../src/index.js'
import { mount, unmount, paint, isRed } from './helpers/paint.js'

describe('differential frame and the scale property', () => {
  afterEach(unmount)

  it.each(['scale:.5', 'rotate:180deg'])('turns around the new center when the box grows (%s)', async (css) => {
    const host = mount(`<div style="${css}"><div style="height:20px;background:red"></div><section><p style="margin:0;font:16px/20px Arial,sans-serif">x</p></section></div><b>end</b>`,
      'background:#fff')
    for (let i = 0; i < 3; i++) await snapdom(host, { dpr: 1 })
    host.querySelector('p').innerHTML = 'x<br>'.repeat(9)
    const want = (await paint(host)).box(isRed)
    expect((await paint(host, { burst: true })).box(isRed)).toEqual(want)
  })
})
