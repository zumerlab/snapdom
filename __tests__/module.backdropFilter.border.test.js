// The frost of a bordered backdrop-filter element shows what lies under the element. It sat
// one border width right and down, and a translucent border showed no frost (#593).
import { afterEach, describe, expect, it } from 'vitest'
import { snapdom } from '../src/index.js'

let host
afterEach(() => { host?.remove(); host = null })

// A backdrop with one sharp edge at x = 150, under a box whose border box spans 60 to 240.
const capture = async (box, inner = '') => {
  host = document.createElement('div')
  host.style.cssText = 'position:relative;width:300px;height:200px;background:linear-gradient(90deg,rgb(200,0,0) 0 150px,rgb(0,0,200) 150px)'
  host.innerHTML = `<div style="position:absolute;left:60px;top:50px;width:180px;height:110px;box-sizing:border-box;border:solid transparent;${box};backdrop-filter:brightness(.5)">${inner}</div>`
  document.body.appendChild(host)
  const canvas = await snapdom.toCanvas(host, { dpr: 1, cache: 'disabled' })
  return (x, y = 100) => [...canvas.getContext('2d').getImageData(x, y, 1, 1).data].slice(0, 3)
}
const near = (rgb, want) => rgb.every((v, i) => Math.abs(v - want[i]) <= 4)
const RED = [200, 0, 0], DARK_RED = [100, 0, 0], DARK_BLUE = [0, 0, 100], BLUE = [0, 0, 200]

describe('backdrop-filter on a bordered box', () => {
  for (const [name, box] of [['an even border', 'border-width:10px'], ['an uneven border', 'border-width:4px 16px 10px 20px'],
    ['an opaque border', 'border-width:10px;border-color:rgb(20,90,40)'], ['rounded corners', 'border-width:10px;border-radius:24px'], ['overflow: hidden', 'border-width:10px;overflow:hidden'],
    ['a scroll container', 'border-width:10px;overflow:auto']]) {
    it(`${name}: the frost keeps the backdrop's edge where the page has it`, async () => {
      const px = await capture(box)
      expect(near(px(147), DARK_RED), `147: ${px(147)}`).toBe(true)
      expect(near(px(153), DARK_BLUE), `153: ${px(153)}`).toBe(true)
      expect(near(px(55), RED), `55: ${px(55)}`).toBe(true)
      expect(near(px(245), BLUE), `245: ${px(245)}`).toBe(true)
    })
  }

  it('a translucent border shows the frost under it', async () => {
    const px = await capture('border-width:10px')
    expect(near(px(65), DARK_RED), `65: ${px(65)}`).toBe(true)
    expect(near(px(235), DARK_BLUE), `235: ${px(235)}`).toBe(true)
    expect(near(px(150, 55), DARK_BLUE) || near(px(149, 55), DARK_RED)).toBe(true)
  })
  // WebKit has no overflow-clip-margin, and its clipping boxes keep an unfrosted border.
  describe.skipIf(!CSS.supports('overflow-clip-margin', '1px'))('a box that clips its content', () => {
    for (const overflow of ['hidden', 'clip']) {
      it(`overflow: ${overflow} shows the frost under a translucent border`, async () => {
        const px = await capture(`border-width:10px;overflow:${overflow}`)
        expect(near(px(65), DARK_RED), `65: ${px(65)}`).toBe(true)
        expect(near(px(235), DARK_BLUE), `235: ${px(235)}`).toBe(true)
        expect(near(px(55), RED), `55: ${px(55)}`).toBe(true)
      })
    }

    it('still cuts its content at the border box, under an opaque border', async () => {
      const px = await capture('border-width:10px;border-color:transparent rgb(20,90,40);overflow:hidden',
        '<div style="width:400px;height:30px;margin-top:30px;background:rgb(0,160,0)"></div>')
      expect(near(px(200, 95), [0, 160, 0]), `200: ${px(200, 95)}`).toBe(true)
      expect(near(px(235, 95), [20, 90, 40]), `235: ${px(235, 95)}`).toBe(true)
      expect(near(px(245, 95), BLUE), `245: ${px(245, 95)}`).toBe(true)
    })

    it('keeps a positioned child at the padding edge', async () => {
      const px = await capture('border-width:10px;overflow:hidden',
        '<div style="position:absolute;left:0;top:0;width:20px;height:20px;background:rgb(0,160,0)"></div>')
      expect(near(px(72, 62), [0, 160, 0]), `72: ${px(72, 62)}`).toBe(true)
      expect(near(px(66, 62), DARK_RED), `66: ${px(66, 62)}`).toBe(true)
    })
  })
})
