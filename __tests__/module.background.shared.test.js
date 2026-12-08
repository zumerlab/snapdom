// #600: an image several elements use as a background was written into the clone, and so
// into the svg, once per element. The background pass now writes it once and hands the other
// elements `var(--snapdom-bN)`, declared on the clone root.
import { describe, it, expect, afterEach } from 'vitest'
import { snapdom } from '../src/index.js'

let host
afterEach(() => { host?.remove(); host = null })

const COLOURS = [[220, 30, 30], [30, 160, 60], [40, 80, 220], [230, 170, 20], [150, 50, 190], [20, 170, 180]]

/** A sprite of 32px blocks, one per colour, over a band of noise that keeps the PNG large. */
function sprite(seed = 1) {
  const c = document.createElement('canvas')
  c.width = COLOURS.length * 32
  c.height = 64
  const g = c.getContext('2d')
  const noise = g.createImageData(c.width, 32)
  let x = seed
  for (let i = 0; i < noise.data.length; i++) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; noise.data[i] = i % 4 === 3 ? 255 : x >>> 24 }
  g.putImageData(noise, 0, 32)
  COLOURS.forEach(([r, gr, b], i) => { g.fillStyle = `rgb(${r},${gr},${b})`; g.fillRect(i * 32, 0, 32, 32) })
  return c.toDataURL('image/png')
}

/** A photo of 1px red and blue columns, with noise in green so the PNG is large. */
function stripes(w, h) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const g = c.getContext('2d')
  const px = g.createImageData(w, h)
  let x = 7
  for (let i = 0; i < px.data.length; i += 4) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0
    const red = (i / 4) % w % 2 === 0
    px.data[i] = red ? 255 : 0
    px.data[i + 1] = x >>> 27
    px.data[i + 2] = red ? 0 : 255
    px.data[i + 3] = 255
  }
  g.putImageData(px, 0, 0)
  return c.toDataURL('image/png')
}

function mount(html) {
  host = document.createElement('div')
  host.style.cssText = 'width:400px;background:#fff;font-size:0'
  host.innerHTML = html
  document.body.appendChild(host)
  return host
}

const svgOf = (res) => decodeURIComponent(res.url.slice(res.url.indexOf(',') + 1))
const docOf = (res) => new DOMParser().parseFromString(svgOf(res), 'image/svg+xml')
const count = (text, part) => text.split(part).length - 1
const near = (px, [r, g, b]) => Math.abs(px[0] - r) + Math.abs(px[1] - g) + Math.abs(px[2] - b) < 40

const icons = (url, n = 12) => Array.from({ length: n }, (_, i) =>
  `<span class="ic" style="display:inline-block;width:32px;height:32px;background:url(${url}) no-repeat -${(i % COLOURS.length) * 32}px 0"></span>`).join('')

describe('an image several elements use as a background (#600)', () => {
  it('is in the svg once, and every element still paints its part of it', async () => {
    const url = sprite()
    const el = mount(icons(url))
    const res = await snapdom(el, { burst: false, compress: false })
    expect(count(svgOf(res), 'data:image/png')).toBe(1)
    expect(svgOf(res).length).toBeLessThan(url.length * 2)

    const canvas = await res.toCanvas({ dpr: 1, scale: 1 })
    const ctx = canvas.getContext('2d')
    const box = el.getBoundingClientRect()
    el.querySelectorAll('.ic').forEach((icon, i) => {
      const r = icon.getBoundingClientRect()
      const px = ctx.getImageData(Math.round(r.left - box.left) + 16, Math.round(r.top - box.top) + 16, 1, 1).data
      expect(near(px, COLOURS[i % COLOURS.length]), `icon ${i}: ${Array.from(px)}`).toBe(true)
    })
  })

  it('is declared on the clone root, and read by the elements after the first', async () => {
    const el = mount(icons(sprite()))
    const doc = docOf(await snapdom(el, { burst: false, compress: false }))
    const root = doc.querySelector('foreignObject > div > div')
    expect(root.getAttribute('style')).toContain('--snapdom-b0')
    const uses = Array.from(doc.querySelectorAll('.ic'), (n) => n.getAttribute('style') || '')
    expect(uses.slice(1).every((s) => s.includes('var(--snapdom-b0)'))).toBe(true)
  })

  it('keeps two images apart, layer by layer', async () => {
    const a = sprite(1), b = sprite(2)
    const el = mount(Array.from({ length: 4 }, () =>
      // The upper layer starts at y 32, so the lower one shows above it.
      `<span class="two" style="display:inline-block;width:32px;height:64px;background:url(${b}) no-repeat -64px 32px, url(${a}) no-repeat -32px 0"></span>`).join(''))
    const res = await snapdom(el, { burst: false, compress: false })
    expect(count(svgOf(res), 'data:image/png')).toBe(2)
    const ctx = (await res.toCanvas({ dpr: 1, scale: 1 })).getContext('2d')
    expect(near(ctx.getImageData(16, 16, 1, 1).data, COLOURS[1])).toBe(true)
    expect(near(ctx.getImageData(16, 48, 1, 1).data, COLOURS[2])).toBe(true)
  })

  it('leaves a short data URL where it is written', async () => {
    const dot = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%228%22 height=%228%22%3E%3Crect width=%228%22 height=%228%22 fill=%22red%22/%3E%3C/svg%3E'
    const el = mount(Array.from({ length: 6 }, (_, i) =>
      `<span style="display:inline-block;width:${10 + i}px;height:8px;background:url('${dot}')"></span>`).join(''))
    const text = svgOf(await snapdom(el, { burst: false }))
    expect(text).not.toContain('--snapdom-')
  })
})

describe('a shared background that compress downsamples (#600)', () => {
  const boxes = (url) => Array.from({ length: 4 }, () =>
    `<div class="card" style="display:inline-block;width:200px;height:150px;background:url(${url}) center / cover no-repeat"></div>`).join('')

  it('carries no copy of the full image once every box has its own size', async () => {
    const url = stripes(800, 600)
    const res = await snapdom(mount(boxes(url)), { burst: false, dpr: 1 })
    const text = svgOf(res)
    // Neither the declaration the boxes shared before compress, nor a class rule.
    expect(text).not.toContain('--snapdom-b')
    expect(count(text, url.slice(22, 222))).toBe(0)
    expect(text.length).toBeLessThan(url.length)
  })

  it('still gets the full image back for an export that needs it', async () => {
    const res = await snapdom(mount(boxes(stripes(800, 600))), { burst: false, dpr: 1 })
    // At scale 4 a 200px box is 800px wide: the columns of the photo are whole pixels again.
    const ctx = (await res.toCanvas({ dpr: 1, scale: 4 })).getContext('2d')
    const a = ctx.getImageData(400, 300, 1, 1).data, b = ctx.getImageData(401, 300, 1, 1).data
    expect(Math.abs(a[0] - b[0]), `${Array.from(a)} ${Array.from(b)}`).toBeGreaterThan(150)
    expect(Math.abs(a[2] - b[2])).toBeGreaterThan(150)
  })
})

// Two layers of about 1.5M characters each on every tile: each one fits a custom property,
// but `var(--a), var(--b)` substitutes to 3M, past the 2,097,152 characters Blink and
// Gecko accept for a value that holds a var(), and the whole background was dropped.
describe('two large shared layers on one element (#600)', () => {
  /** 640px of noise with the red channel fixed, about 1.5M characters as a PNG data URL. */
  function noise(seed, red) {
    const c = document.createElement('canvas')
    c.width = c.height = 640
    const g = c.getContext('2d')
    const px = g.createImageData(640, 640)
    let x = seed
    for (let i = 0; i < px.data.length; i++) {
      x = (Math.imul(x, 1103515245) + 12345) >>> 0
      px.data[i] = i % 4 === 3 ? 255 : i % 4 === 0 ? red : x >>> 24
    }
    g.putImageData(px, 0, 0)
    return c.toDataURL('image/png')
  }

  // 'gradient': a long layer that is no image between the two, which the svg pass once read
  // as the end of the declaration.
  for (const where of ['inline', 'class', 'gradient']) {
    it(`paints both layers on every tile, written ${where}`, async () => {
      const a = noise(1, 255), b = noise(2, 0)
      expect(a.length + b.length).toBeGreaterThan(2097152)
      expect(Math.max(a.length, b.length)).toBeLessThan(2000000)
      const clear = `linear-gradient(${Array.from({ length: 60 }, (_, i) => `rgba(${i}, 0, 0, 0) ${i}%`).join(', ')})`
      const bg = `url(${a}) 50px 50px / 100px 100px no-repeat, ${where === 'gradient' ? clear + ', ' : ''}url(${b}) 0 0 / 200px 200px no-repeat`
      const el = mount((where === 'class' ? `<style>.big2{background:${bg}}</style>` : '') +
        Array.from({ length: 3 }, () => `<div class="big2" style="display:inline-block;width:200px;height:200px;${where === 'class' ? '' : `background:${bg}`}"></div>`).join(''))
      el.style.cssText = 'width:600px;font-size:0'
      const res = await snapdom(el, { burst: false, dpr: 1 })
      const ctx = (await res.toCanvas({ dpr: 1, scale: 1 })).getContext('2d')
      for (let tile = 0; tile < 3; tile++) {
        const upper = ctx.getImageData(tile * 200 + 100, 100, 1, 1).data
        const lower = ctx.getImageData(tile * 200 + 10, 10, 1, 1).data
        expect([upper[0], upper[3]], `tile ${tile} upper layer`).toEqual([255, 255])
        expect([lower[0], lower[3]], `tile ${tile} lower layer`).toEqual([0, 255])
      }
    })
  }
})
