// WebKit flips the Y offset of a shadow in svg-as-image, so the capture's CSS negates it. A
// shadow in a style attribute keeps the author's text, and a unitless 0 was not counted as a
// length: the spread was negated for the offset, or nothing was (#597).
import { afterEach, describe, expect, it } from 'vitest'
import { snapdom } from '../src/index.js'
import { rewriteSvgShadowOffsets } from '../src/exporters/safariShadows.js'
import { isSafari } from '../src/utils/browser.js'
import { page } from 'vitest/browser'

const negate = (value) => /box-shadow:([^"]*)"/.exec(rewriteSvgShadowOffsets(`<div style="box-shadow:${value}"></div>`, true))[1]

describe('the Y offset of a shadow is the second length, with or without a unit', () => {
  for (const [value, want] of [
    ['inset 0 0 6px 2px #fff', 'inset 0 0 6px 2px #fff'],
    ['0 6px 0 #fff', '0 -6px 0 #fff'],
    ['0px 6px 0px #fff', '0px -6px 0px #fff'],
    ['2px -3px 4px red', '2px 3px 4px red'],
    ['0 .5em 0 0 #000', '0 -.5em 0 0 #000'],
    ['rgb(255, 255, 255) 0px 4px 6px 2px inset', 'rgb(255, 255, 255) 0px -4px 6px 2px inset'],
    ['0 6px 0 #fff, inset 0 0 6px 2px #123', '0 -6px 0 #fff, inset 0 0 6px 2px #123'],
    ['1px +2px #000', '1px -2px #000'],
    ['0 1e1px 0 #333', '0 -1e1px 0 #333'],
    ['#1a2b3c 0 3px', '#1a2b3c 0 -3px'],
  ]) {
    it(value, () => expect(negate(value)).toBe(want))
  }
})

describe.skipIf(!isSafari())('a shadow written with a unitless 0 in the style attribute', () => {
  let root
  afterEach(() => root?.remove())
  const capture = async (shadow) => {
    root = document.createElement('div')
    root.style.cssText = 'position:relative;width:200px;height:110px;background:rgb(17,34,51)'
    root.innerHTML = `<div style="position:absolute;left:25px;top:25px;width:140px;height:60px;background:rgb(68,102,136);box-shadow:${shadow}"></div>`
    document.body.appendChild(root)
    const canvas = await snapdom.toCanvas(root, { dpr: 1, scale: 1, embedFonts: false, cache: 'disabled' })
    return (x, y) => canvas.getContext('2d').getImageData(x, y, 1, 1).data[0]
  }

  it('an outer shadow sits below the box', async () => {
    const red = await capture('0 6px 0 #fff')
    expect(red(95, 88)).toBeGreaterThan(240)
    expect(red(95, 22)).toBeLessThan(40)
  })

  it('an inset glow is as bright as the same shadow written with px', async () => {
    const unitless = (await capture('inset 0 0 6px 2px #fff'))(26, 55)
    root.remove()
    const px = (await capture('inset 0px 0px 6px 2px #fff'))(26, 55)
    expect(Math.abs(unitless - px)).toBeLessThanOrEqual(2)
    expect(unitless).toBeGreaterThan(150)
  })
})

// Shown as an <img>, WebKit paints a capture's shadows where they are written: only the canvas
// draw flips them. toImg negated them like toCanvas, so at any scale but 1 the shadow of a
// displayed image sat above the box (#597). Read from the page's own screenshot.
describe.skipIf(!isSafari())('a scaled toImg shown on the page', () => {
  let root, img
  afterEach(() => { root?.remove(); img?.remove() })

  for (const [name, style] of [
    ['box-shadow', 'width:140px;height:60px;background:rgb(68,102,136);box-shadow:0px 6px 0px rgb(255,255,255)'],
    ['text-shadow', 'width:140px;height:30px;padding-top:15px;font:30px/30px Arial;color:rgb(17,34,51);text-shadow:0 30px 0 rgb(255,255,255);white-space:nowrap'],
  ]) {
    it(`keeps a ${name} below`, async () => {
      root = document.createElement('div')
      root.style.cssText = 'display:flex;width:200px;height:110px;background:rgb(17,34,51)'
      root.innerHTML = `<div style="margin:25px 25px 0;${style}">${name === 'text-shadow' ? '\u2588\u2588\u2588\u2588\u2588' : ''}</div>`
      document.body.appendChild(root)
      img = await snapdom.toImg(root, { dpr: 1, scale: 2, embedFonts: false, cache: 'disabled' })
      img.style.display = 'block'
      document.body.appendChild(img)
      const shot = await page.screenshot({ element: img, base64: true })
      const live = new Image()
      live.src = 'data:image/png;base64,' + shot.base64
      await live.decode()
      const canvas = document.createElement('canvas')
      canvas.width = 200
      canvas.height = 110
      const ctx = canvas.getContext('2d')
      ctx.drawImage(live, 0, 0, 200, 110)
      const red = (x, y) => ctx.getImageData(x, y, 1, 1).data[0]
      // The box (or the text) ends at y = 85: its shadow is under it, and nothing is above it.
      expect(red(95, 88)).toBeGreaterThan(240)
      expect(red(95, 22)).toBeLessThan(40)
    })
  }
})
