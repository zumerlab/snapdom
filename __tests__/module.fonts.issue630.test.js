// #630: after history.pushState a relative link.href resolves against the new page address,
// so the loaded stylesheet was not found and was fetched again where nothing is.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const B64 = 'data:font/woff2;base64,AA=='
vi.mock('../src/modules/snapFetch.js', () => ({
  snapFetch: vi.fn(async (url, opts = {}) => ({ ok: opts.as === 'dataURL', data: opts.as === 'dataURL' ? B64 : null, url })),
}))

import { embedCustomFonts, FONT_KEY_SEP } from '../src/modules/fonts.js'
import { cache } from '../src/core/cache.js'
import { snapFetch } from '../src/modules/snapFetch.js'

const SHEET = '__tests__/fixtures/relative-font.css'
const embed = () => embedCustomFonts({ required: new Set([['Moved', '400', 'normal', '100'].join(FONT_KEY_SEP)]), usedCodepoints: new Set([65]) })

describe('stylesheet addresses (#630)', () => {
  const page = location.href
  let nodes = []

  beforeEach(async () => {
    cache.resource?.clear?.()
    vi.clearAllMocks()
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.setAttribute('href', '../'.repeat(location.pathname.split('/').length - 2) + SHEET)
    nodes = [link]
    await new Promise((resolve, reject) => { link.onload = resolve; link.onerror = reject; document.head.appendChild(link) })
  })
  afterEach(() => {
    history.replaceState(history.state, '', page)
    nodes.forEach((n) => n.remove())
  })

  it('a loaded sheet is read, not fetched, after the page address moves', async () => {
    history.replaceState(history.state, '', '/deeper/in/the/site')
    expect(nodes[0].href).not.toBe(nodes[0].sheet.href)

    const css = await embed()

    expect(css).toContain(B64)
    expect(snapFetch.mock.calls.filter(([url]) => url.includes('/deeper/'))).toEqual([])
  })

  it('an @import address with a quote in it does not fail the capture', async () => {
    const style = document.createElement('style')
    style.textContent = '@import \'data:text/css,a"b\';'
    document.head.appendChild(style)
    nodes.push(style)

    expect(await embed()).toContain(B64)
  })
})
