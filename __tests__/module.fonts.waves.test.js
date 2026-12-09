// #603: font files were asked for one after another. They now go in waves sized by how long
// the files before took, at most twice as wide each time; files that run out of time together
// are asked for again alone; and a source behind an embedded one is not read at all.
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

  // Calls that were in flight together, as lists of file names, in the order they started.
  const waves = () => {
    const out = []
    for (const call of calls) {
      const last = out.at(-1)
      if (last && call[1] < last.end) last.files.push(call[0].slice(CDN.length))
      else out.push({ end: call[2], files: [call[0].slice(CDN.length)] })
    }
    return out.map((w) => w.files)
  }

  it('asks for the first alone, then for twice as many each time, six at most', async () => {
    link(20)
    const many = Array.from({ length: 14 }, (_, i) => [`Wave${i}`, `url(${CDN}w${i}.woff2) format("woff2")`])
    const css = await embed(many)
    expect(calls.length).toBe(14)
    for (let i = 0; i < 14; i++) expect(css).toContain(data(`${CDN}w${i}.woff2`))
    expect(waves().map((w) => w.length)).toEqual([1, 2, 4, 6, 1])
    expect(peak).toBe(6)
  })

  // The second report of #603: a small file that comes fast, then large ones. On a link they
  // have to share, each runs out of snapFetch's time; one at a time, each arrives.
  it('asks again, one at a time, for the files that ran out of time together', async () => {
    snapFetch.mockImplementation(async (url, options) => {
      const call = [url, performance.now(), 0, options]
      calls.push(call)
      let shared = ++active > 1
      peak = Math.max(peak, active)
      const others = calls.length
      await new Promise((r) => setTimeout(r, 20))
      shared ||= calls.length > others
      active--
      call[2] = performance.now()
      return shared ? { ok: false, data: null, reason: 'timeout', fromCache: false } : { ok: true, data: data(url) }
    })
    const css = await embed(eight.slice(0, 5))
    for (let i = 0; i < 5; i++) expect(css).toContain(data(`${CDN}w${i}.woff2`))
    // One, then two that fail together, then those two and the rest by themselves.
    expect(waves()).toEqual([['w0.woff2'], ['w1.woff2', 'w2.woff2'], ['w1.woff2'], ['w2.woff2'], ['w3.woff2'], ['w4.woff2']])
    // The second request for a file must not be answered from snapFetch's error memo.
    expect(calls.map((c) => c[3].errorTTL)).toEqual([undefined, undefined, undefined, 0, 0, undefined, undefined])
    // Running out of time together is not a failure of the file: no backoff was started.
    expect([...cache.resource.keys()].filter((k) => k.startsWith('fonts-miss::'))).toEqual([])
  })

  it('keeps the answer of a file that fails for another reason in a shared wave', async () => {
    link(20, [`${CDN}w1.woff2`])
    const css = await embed(eight.slice(0, 4))
    expect(calls.filter((c) => c[0] === `${CDN}w1.woff2`).length).toBe(1)
    expect(waves().map((w) => w.length)).toEqual([1, 2, 1])
    expect(css).toContain(data(`${CDN}w3.woff2`))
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
