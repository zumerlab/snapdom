// #605: before the clone, Safari walks the root to wait for the fonts it uses. A clip capture
// read the computed style of every element of the page there, for a window of a few.
import { it, expect, afterEach } from 'vitest'
import { snapdom } from '../src/api/snapdom.js'
import { isSafari } from '../src/utils/browser.js'

const nodes = []
afterEach(() => { for (const node of nodes.splice(0)) node.remove() })

it.skipIf(!isSafari())('a clip capture reads no style far from the window, and still embeds the font of the window', async () => {
  const sheet = document.createElement('style')
  sheet.textContent = '@font-face{font-family:SnapdomClipPre;src:url("/__tests__/fixtures/fonts/inter-400.woff2")}'
  document.head.append(sheet)
  const root = document.createElement('div')
  root.style.cssText = 'position:absolute;left:0;top:0;width:300px;font:16px SnapdomClipPre'
  root.innerHTML = '<div style="height:40px">near</div><ul style="margin-top:5000px">' +
    Array.from({ length: 40 }, (_, i) => `<li><b>far</b> row ${i}</li>`).join('') + '</ul>'
  document.body.append(root)
  nodes.push(sheet, root)
  await document.fonts.load('16px SnapdomClipPre', 'near far row 0123456789')
  await document.fonts.ready
  const far = new Set(root.querySelectorAll('li, b'))
  const real = window.getComputedStyle
  let reads = 0
  window.getComputedStyle = function (el, pseudo) { if (far.has(el)) reads++; return real.call(this, el, pseudo) }
  let url
  try {
    url = await snapdom.toRaw(root, { clip: { x: 0, y: 0, width: 300, height: 200 }, embedFonts: true, cache: 'disabled' })
  } finally { window.getComputedStyle = real }
  expect(reads).toBe(0)
  expect(decodeURIComponent(url.split(',')[1])).toMatch(/url\(["']?data:font/)
})
