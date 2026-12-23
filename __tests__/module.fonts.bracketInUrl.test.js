// __tests__/module.fonts.bracketInUrl.test.js
// A font whose address has a closing bracket in it was never embedded. The patterns that
// read url(...) stopped at the first `)`, which here is inside the quotes, so they matched
// nothing: the face kept its url(), which is inert inside a foreignObject, and the capture
// fell back to another font. SvelteKit's dev server has such addresses, as a route's folder
// may be named `(group)` or `[slug]`.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const FILE = 'archivo-latin.woff2'
const face = (src) => `@font-face{font-family:'Archivo';font-style:normal;font-weight:400;src:url("${src}") format('woff2');}`
const B64 = 'data:font/woff2;base64,AA=='

/** What the mocked fetch answers with for each stylesheet, set by each test. */
let sheets = {}

vi.mock('../src/modules/snapFetch.js', () => ({
  snapFetch: vi.fn(async (url, opts = {}) => {
    if (opts.as === 'text') return { ok: true, data: sheets[url] ?? '', status: 200, url, fromCache: false }
    return { ok: true, data: B64, status: 200, url, fromCache: false, mime: 'font/woff2' }
  }),
}))

import { embedCustomFonts, FONT_KEY_SEP } from '../src/modules/fonts.js'
import { cache } from '../src/core/cache.js'
import { snapFetch } from '../src/modules/snapFetch.js'

const key = (k) => k.replaceAll('__', FONT_KEY_SEP)
const at = (path) => new URL(path, location.href).href
const wanted = () => ({
  required: new Set([key('Archivo__400__normal__100')]),
  usedCodepoints: new Set([...'12345'].map((c) => c.codePointAt(0))),
})
/** The paths asked for as font files, as written before the browser encoded them. */
const fetched = () => snapFetch.mock.calls.filter(([, opts]) => opts?.as === 'dataURL').map(([url]) => decodeURI(new URL(url, location.href).pathname))

beforeEach(() => {
  cache.font?.clear?.()
  cache.resource?.clear?.()
  vi.clearAllMocks()
  document.querySelectorAll('style,link[rel="stylesheet"]').forEach((n) => n.remove())
})

describe('font URLs in fetched CSS (#630)', () => {
  const sheet = at('/styles/main.css')
  let doc

  beforeEach(() => {
    // A detached link leaves the raw CSS for SnapDOM to read, without CSSOM normalization.
    doc = document.implementation.createHTMLDocument()
    doc.head.innerHTML = `<link rel="stylesheet" href="${sheet}">`
    sheets = {}
  })

  it.each([
    ['URL("https://cdn.example/a.woff2")', '/a.woff2'],
    ['url( "https://cdn.example/b.woff2" )', '/b.woff2'],
    ['url("a\\\nb.woff2")', '/styles/ab.woff2'],
    [String.raw`url("a\"b.woff2")`, '/styles/a"b.woff2'],
    [String.raw`url('a\'b.woff2')`, "/styles/a'b.woff2"],
    [String.raw`url( a\(b\).woff2 )`, '/styles/a(b).woff2'],
  ])('embeds %s', async (src, path) => {
    sheets[sheet] = `@font-face{font-family:Archivo;src:${src}}`
    expect(await embedCustomFonts({ ...wanted(), doc })).toContain(B64)
    expect(fetched()).toEqual([path])
  })

  it('resolves a nested import against its sheet and honors excluded hosts', async () => {
    const child = at('/styles/nested/faces.css')
    sheets[sheet] = `@IMPORT URL( "./nested/faces.css" ) screen;
      @import URL( "https://skip.example/other.css" );
      @font-face{font-family:Archivo;src:URL( "https://skip.example/a.woff2" )}`
    sheets[child] = face(FILE)
    const css = await embedCustomFonts({ ...wanted(), doc, exclude: { domains: ['skip.example'] } })
    expect(css).toContain(B64)
    expect(css).not.toContain('skip.example')
    expect(snapFetch.mock.calls.map(([url]) => url)).toEqual([sheet, child, at('/styles/nested/' + FILE)])
  })

  it('does not consume a later rule to finish an incomplete import or URL', async () => {
    sheets[sheet] = `@import url("unfinished.css")
      /* url(   url(incomplete url(unclosed */
      @font-face{font-family:Archivo;src:url(${FILE})}`
    expect(await embedCustomFonts({ ...wanted(), doc })).toContain(B64)
    expect(snapFetch.mock.calls.map(([url]) => url)).toEqual([sheet, at('/styles/' + FILE)])
  })

  it('skips long unfinished URLs and imports without fetching them', async () => {
    const imports = '@import url("missing.css") '.repeat(2000)
    doc.head.appendChild(doc.createElement('style')).textContent = imports
    sheets[sheet] = face(FILE) + 'url(a'.repeat(4000) + imports + 'url(' + ' '.repeat(2000)
    const start = performance.now()
    expect(await embedCustomFonts({ ...wanted(), doc })).toContain(B64)
    expect(performance.now() - start).toBeLessThan(1000)
    expect(snapFetch.mock.calls.map(([url]) => url)).toEqual([sheet, at('/styles/' + FILE)])
  })
})

describe.each([
  ['no bracket', 'docs'],
  ['(', 'a(b'],
  [')', 'a)b'],
  ['(group)', '(docs)'],
  ['[', 'a[b'],
  [']', 'a]b'],
  ['[slug]', '[slug]'],
  ['{', 'a{b'],
  ['}', 'a}b'],
  ['{x}', '{x}'],
])('a font whose address has %s in it', (_, folder) => {
  const path = `/src/routes/${folder}/fonts/${FILE}`

  it('is embedded from a same-document @font-face rule', async () => {
    const style = document.createElement('style')
    style.textContent = face(path)
    document.head.appendChild(style)

    const css = await embedCustomFonts(wanted())

    expect(fetched()).toEqual([path])
    expect(css).toContain(B64)
    expect(css).not.toContain(FILE)
  })

  it('is embedded from a <link>, whose own address has it', async () => {
    const sheet = at(`/src/routes/${folder}/look.css`)
    sheets = { [sheet]: face(`./fonts/${FILE}`) }
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = sheet
    document.head.appendChild(link)

    const css = await embedCustomFonts(wanted())

    expect(fetched()).toEqual([path])
    expect(css).toContain(B64)
    expect(css).not.toContain(FILE)
  })

  it('is embedded from a <link> that the page cannot read, and that names it from the root', async () => {
    const sheet = at('/look.css')
    sheets = { [sheet]: face(path) }
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = sheet
    document.head.appendChild(link)

    const css = await embedCustomFonts(wanted())

    expect(fetched()).toEqual([path])
    expect(css).toContain(B64)
    expect(css).not.toContain(FILE)
  })

  it.each([
    ['url("…")', (address) => `@import url("${address}");`],
    ["url('…')", (address) => `@import url('${address}');`],
    ['"…"', (address) => `@import "${address}";`],
  ])('is embedded through an @import %s of a stylesheet whose address has it', async (_, rule) => {
    const sheet = at('/look.css')
    sheets = { [sheet]: rule(`/src/routes/${folder}/faces.css`), [at(`/src/routes/${folder}/faces.css`)]: face(`./fonts/${FILE}`) }
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = sheet
    document.head.appendChild(link)

    const css = await embedCustomFonts(wanted())

    expect(fetched()).toEqual([path])
    expect(css).toContain(B64)
    expect(css).not.toContain(FILE)
  })
})
