import { describe, it, expect, afterEach } from 'vitest'
import { snapdom } from '../src/api/snapdom.js'
import { isSafari } from '../src/utils/browser.js'

// Under clip the font usage walk follows the clone: text the clone culled paints nothing, so
// embedding its font is pure payload, and so is walking it (#604).

describe('clip: font embedding follows the window', () => {
  const nodes = []
  afterEach(() => { for (const n of nodes.splice(0)) n.remove() })

  it('embeds the font of text inside the window and skips one 5000px away', async () => {
    const style = document.createElement('style')
    style.textContent = `
      @font-face { font-family: 'ClipNearFam'; src: url(data:font/woff2;base64,TkVBUg==); }
      @font-face { font-family: 'ClipFarFam'; src: url(data:font/woff2;base64,RkFSRg==); }
    `
    document.head.appendChild(style)
    const wrap = document.createElement('div')
    wrap.style.cssText = 'position:absolute;left:0;top:0;width:300px'
    wrap.innerHTML = `
      <div style="font-family:ClipNearFam;height:40px">near</div>
      <div style="font-family:ClipFarFam;margin-top:5000px">far</div>
    `
    document.body.appendChild(wrap)
    nodes.push(style, wrap)

    const url = await snapdom.toRaw(wrap, { clip: { x: 0, y: 0, width: 300, height: 200 }, embedFonts: true, cache: 'disabled' })
    const svg = decodeURIComponent(url.split(',')[1])
    expect(svg).toContain('TkVBUg==')
    expect(svg).not.toContain('RkFSRg==')
  })

  // A far list of 40 rows: the cull reads each box once, and nothing reads it again. Not on
  // Safari, whose pre-step tells near from far by the box before there is a clone (#605).
  it.skipIf(isSafari())('reads no box inside a subtree the clone culled', async () => {
    const style = document.createElement('style')
    style.textContent = '@font-face { font-family: \'ClipWalkFam\'; src: url(data:font/woff2;base64,V0FMSw==); }'
    document.head.appendChild(style)
    const wrap = document.createElement('div')
    wrap.style.cssText = 'position:absolute;left:0;top:0;width:300px;font-family:ClipWalkFam'
    wrap.innerHTML = '<div style="height:40px">near</div><ul style="margin-top:5000px">' +
      Array.from({ length: 40 }, (_, i) => `<li><b>far</b> row ${i}</li>`).join('') + '</ul>'
    document.body.appendChild(wrap)
    nodes.push(style, wrap)
    const far = new Set(wrap.querySelectorAll('ul *'))
    const real = Element.prototype.getBoundingClientRect
    const reads = async (embedFonts) => {
      let n = 0
      Element.prototype.getBoundingClientRect = function () { if (far.has(this)) n++; return real.call(this) }
      try {
        const url = await snapdom.toRaw(wrap, { clip: { x: 0, y: 0, width: 300, height: 200 }, embedFonts, cache: 'disabled' })
        return [n, decodeURIComponent(url.split(',')[1]).includes('V0FMSw==')]
      } finally { Element.prototype.getBoundingClientRect = real }
    }
    const [without] = await reads(false)
    const [withFonts, embedded] = await reads(true)
    expect(embedded).toBe(true)
    expect(withFonts).toBe(without)
  })
})
