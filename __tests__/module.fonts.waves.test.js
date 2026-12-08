// #603: font files were asked for one after another. They now go in waves sized by how long
// the files before took, and a source behind an embedded one is not read at all.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { embedCustomFonts, FONT_KEY_SEP } from '../src/modules/fonts.js'
import { cache } from '../src/core/cache.js'
import { snapFetch } from '../src/modules/snapFetch.js'

vi.mock('../src/modules/snapFetch.js', () => ({ snapFetch: vi.fn() }))

const CDN = 'https://cdn.example.com/waves/'
const data = (name) => `data:font/woff2;base64,${btoa(name)}`
let style
let calls // [url, start, end] in the order asked
let active
let peak

/** Answer every file after `ms`, except the URLs in `fail`. */
function link(ms, fail = []) {
  snapFetch.mockImplementation(async (url) => {
    const call = [url, performance.now(), 0]
    calls.push(call)
    peak = Math.max(peak, ++active)
    await new Promise((r) => setTimeout(r, ms))
    active--
    call[2] = performance.now()
    return fail.includes(url) ? { ok: false, data: null, reason: 'http_error' } : { ok: true, data: data(url) }
  })
}

function embed(faces) {
  style = document.createElement('style')
  style.textContent = faces.map(([family, src]) => `@font-face{font-family:"${family}";src:${src}}`).join('\n')
  document.head.appendChild(style)
  return embedCustomFonts({
    required: new Set(faces.map(([family]) => [family, '400', 'normal', 100].join(FONT_KEY_SEP))),
    usedCodepoints: new Set([65]),
  })
}

beforeEach(() => {
  cache.resource.clear()
  snapFetch.mockReset()
  calls = []
  active = peak = 0
})
afterEach(() => { style?.remove(); style = null })

describe('font files are fetched in waves (#603)', () => {
  const eight = Array.from({ length: 8 }, (_, i) => [`Wave${i}`, `url(${CDN}w${i}.woff2) format("woff2")`])

  it('asks for the first alone, then for the rest together, six at most', async () => {
    link(20)
    const css = await embed(eight)
    expect(calls.length).toBe(8)
    for (let i = 0; i < 8; i++) expect(css).toContain(data(`${CDN}w${i}.woff2`))
    expect(calls[1][1]).toBeGreaterThanOrEqual(calls[0][2])
    expect(peak).toBe(6)
    // The six of the second wave start before any of them ends.
    expect(Math.max(...calls.slice(1, 7).map((c) => c[1]))).toBeLessThan(Math.min(...calls.slice(1, 7).map((c) => c[2])))
  })

  it('stays at one file while each takes most of a second', async () => {
    link(600)
    const css = await embed(eight.slice(0, 3))
    expect(calls.length).toBe(3)
    expect(peak).toBe(1)
    expect(css).toContain(data(`${CDN}w2.woff2`))
  })
})

describe('a source behind an embedded one is not read (#603)', () => {
  const woff2 = `${CDN}a.woff2`, woff = `${CDN}a.woff`

  it('leaves the woff behind a woff2 as written', async () => {
    link(5)
    const css = await embed([['Alt0', `url(${woff2}) format("woff2"), url(${woff}) format("woff")`]])
    expect(calls.map((c) => c[0])).toEqual([woff2])
    expect(css).toContain(data(woff2))
    // Written back as the engine serializes it, quoted or not.
    expect(css).toMatch(/format\("woff2"\), url\("?https:\/\/cdn\.example\.com\/waves\/a\.woff"?\) format\("woff"\)/)
  })

  it('reads the next source when the first does not load', async () => {
    link(5, [woff2])
    const css = await embed([['Alt1', `url(${woff2}) format("woff2"), url(${woff}) format("woff")`]])
    expect(calls.map((c) => c[0])).toEqual([woff2, woff])
    expect(css).toContain(`url(${data(woff)}) format("woff")`)
  })

  for (const [name, first] of [
    ['a format the browser may turn down', `url(${CDN}a.eot) format("embedded-opentype")`],
    ['a source with tech()', `url(${woff2}) format("woff2") tech(color-COLRv1)`],
    ['a source with no format', `url(${woff2})`],
  ]) {
    it(`reads the source after ${name}`, async () => {
      link(5)
      const css = await embed([['Alt2', `${first}, url(${woff}) format("woff")`]])
      // Chromium drops a source in a format it does not take from the rule it hands back.
      expect(calls.map((c) => c[0])).toContain(woff)
      expect(css).toContain(`url(${data(woff)}) format("woff")`)
    })
  }
})
