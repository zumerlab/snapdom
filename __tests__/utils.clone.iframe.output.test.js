// An iframe is captured on its own and placed as a picture. The options of the output reached
// that inner capture: its background colour filled a transparent frame, and `scale` did not,
// so the frame was a 1x picture stretched.
import { describe, it, expect, afterEach } from 'vitest'
import { snapdom } from '../src/index.js'
import { mount, unmount, paint, RED } from './helpers/paint.js'

afterEach(unmount)

async function withFrame(body, style = '') {
  const host = mount(`<div style="background:rgb(255,0,0);width:60px;height:60px;${style}"><iframe style="border:0;width:60px;height:60px;display:block"></iframe></div>`)
  const frame = host.querySelector('iframe')
  await new Promise((resolve) => { frame.onload = resolve; frame.srcdoc = `<body style="margin:0">${body}</body>` })
  return host.firstElementChild
}

describe('an iframe in the output', () => {
  it.each([{ backgroundColor: 'rgb(0,0,255)' }, {}])('shows what is behind a transparent one %j', async (options) => {
    const el = await withFrame('')
    expect((await paint(el, options)).at(30, 30)).toEqual(RED)
    const jpg = await snapdom.toJpg(el, { dpr: 1, ...options })
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 60
    const ctx = canvas.getContext('2d')
    ctx.drawImage(jpg, 0, 0)
    const [r, g, b] = ctx.getImageData(30, 30, 1, 1).data
    expect(r).toBeGreaterThan(240)
    expect(Math.max(g, b)).toBeLessThan(20)
  })

  it('is white on a dark page when the frame is not dark', async () => {
    const el = await withFrame('', 'color-scheme:dark')
    expect((await paint(el)).at(30, 30)).toEqual([255, 255, 255, 255])
  })

  it('is drawn at the scale of the output', async () => {
    // Lines of one CSS half pixel: at 1x they blur into grey.
    const el = await withFrame('<div style="height:60px;background:repeating-linear-gradient(90deg,#000 0 .5px,#fff .5px 1px)"></div>')
    const canvas = await snapdom.toCanvas(el, { dpr: 1, scale: 2, burst: false })
    const row = canvas.getContext('2d').getImageData(20, 60, 40, 1).data
    const dark = Array.from({ length: 40 }, (_, i) => row[i * 4]).filter((v) => v < 60).length
    expect(dark).toBeGreaterThan(15)
  })
})
