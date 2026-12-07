// #600: what the background pass does not write (an image in the page's own CSS, copied into
// each class rule, and pseudo-element rules) is shared when the svg is put together: from
// its second use a data: URL becomes `var(--snapdom-uN)`, declared in one `:root` rule.
import { describe, it, expect, afterEach } from 'vitest'
import { snapdom } from '../src/index.js'

const mounted = []
afterEach(() => { for (const node of mounted.splice(0)) node.remove() })

function mount(html, css) {
  const host = document.createElement('div')
  host.style.cssText = 'width:400px;background:#fff;font-size:0'
  host.innerHTML = html
  document.body.appendChild(host)
  mounted.push(host)
  if (css) {
    const sheet = document.createElement('style')
    sheet.textContent = css
    document.head.appendChild(sheet)
    mounted.push(sheet)
  }
  return host
}

/** A solid tile over a band of noise that keeps the PNG large. */
function tile([r, g, b], seed = 1) {
  const c = document.createElement('canvas')
  c.width = 64
  c.height = 64
  const ctx = c.getContext('2d')
  const noise = ctx.createImageData(64, 32)
  let x = seed
  for (let i = 0; i < noise.data.length; i++) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; noise.data[i] = i % 4 === 3 ? 255 : x >>> 24 }
  ctx.putImageData(noise, 0, 32)
  ctx.fillStyle = `rgb(${r},${g},${b})`
  ctx.fillRect(0, 0, 64, 32)
  return c.toDataURL('image/png')
}

const svgOf = (res) => decodeURIComponent(res.url.slice(res.url.indexOf(',') + 1))
const count = (text, part) => text.split(part).length - 1
const GREEN = [30, 160, 60]
const near = (px, [r, g, b]) => Math.abs(px[0] - r) + Math.abs(px[1] - g) + Math.abs(px[2] - b) < 40

describe('a data: image the svg would repeat (#600)', () => {
  it('from the page CSS, in rules of different classes, is written once', async () => {
    const url = tile(GREEN)
    // Different widths give each box its own class rule, each with the image.
    const el = mount(Array.from({ length: 6 }, (_, i) => `<div class="su-box" style="width:${40 + i * 8}px"></div>`).join(''),
      `.su-box{height:20px;background:url("${url}") no-repeat}`)
    const res = await snapdom(el, { burst: false, compress: false })
    const text = svgOf(res)
    expect(count(text, 'data:image/png')).toBe(1)
    const ctx = (await res.toCanvas({ dpr: 1, scale: 1 })).getContext('2d')
    for (let i = 0; i < 6; i++) expect(near(ctx.getImageData(10, i * 20 + 10, 1, 1).data, GREEN), `box ${i}`).toBe(true)
  })

  it('in pseudo-elements, is written once', async () => {
    const url = tile(GREEN, 3)
    const el = mount(Array.from({ length: 5 }, (_, i) => `<div class="su-ps" style="width:${40 + i * 8}px;height:20px"></div>`).join(''),
      `.su-ps::before{content:"";display:block;width:30px;height:20px;background:url("${url}") no-repeat}`)
    const res = await snapdom(el, { burst: false, compress: false })
    expect(count(svgOf(res), 'data:image/png')).toBe(1)
    const ctx = (await res.toCanvas({ dpr: 1, scale: 1 })).getContext('2d')
    for (let i = 0; i < 5; i++) expect(near(ctx.getImageData(10, i * 20 + 10, 1, 1).data, GREEN), `box ${i}`).toBe(true)
  })

  it('leaves text, attributes and a kept <style> that show the URL as they are', async () => {
    const url = tile(GREEN, 5)
    const shown = `url("${url}")`
    const el = mount(`<div><style>.su-kept{background:${shown}}</style>` +
      `<pre style="font-size:10px;height:20px;overflow:hidden">${shown} ${shown}</pre>` +
      `<p title='${shown}' style="height:10px"></p><p title='${shown}' style="height:10px"></p></div>`)
    const res = await snapdom(el.firstChild, { burst: false, compress: false })
    const doc = new DOMParser().parseFromString(svgOf(res), 'image/svg+xml')
    expect(doc.querySelector('pre').textContent).toBe(`${shown} ${shown}`)
    expect(Array.from(doc.querySelectorAll('p'), (p) => p.getAttribute('title'))).toEqual([shown, shown])
    expect(Array.from(doc.querySelectorAll('style')).some((s) => s.textContent.includes(`.su-kept{background:${shown}}`))).toBe(true)
    expect(svgOf(res)).not.toContain('--snapdom-u')
  })
})
