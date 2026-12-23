// The pieces of a computed `content` a browser leaves for the reader to resolve.
import { it, expect, afterEach, describe } from 'vitest'
import { mount, unmount, paint, pseudoTexts, svgText, isRed } from './helpers/paint.js'

describe('generated content', () => {
  afterEach(unmount)

  it('reads attr(), which Firefox leaves unresolved', async () => {
    const host = mount(`<style>
      .a::after { content: "(" attr(data-x) ")" attr(data-none) attr(data-q) }
      .b::after { content: "attr(data-x)" }
      .c::after { content: attr(data-none, "none") }
    </style><p class="a" data-x="val" data-q="q&quot;\\z">t</p><p class="b" data-x="val">t</p><p class="c">t</p>`)
    // An engine without the fallback syntax drops that rule.
    const fallback = CSS.supports('content', 'attr(x, "y")') ? ['none'] : []
    expect(await pseudoTexts(host)).toEqual(['(val)q"\\z', 'attr(data-x)', ...fallback])
  })

  it('keeps a slash that follows an escaped quote', async () => {
    const host = mount('<style>.s::before { content: "5\\" / 12cm" }</style><p class="s">a</p>')
    expect(await pseudoTexts(host)).toEqual(['5" / 12cm'])
  })

  // The PDF and Vector plugins read generated text from its <span>, so quotes left to the
  // browser are missing from both files.
  it('writes the quotes it can know into the span, at their level', async () => {
    const css = '<style>.b::before { content: open-quote } .b::after { content: close-quote } .n::before { content: no-open-quote } .n::after { content: no-close-quote }</style>'
    const texts = (quotes, body, lang = 'fr') => pseudoTexts(mount(`${css}<div lang="${lang}" style='quotes:${quotes}'>${body}</div>`))
    const nested = '<p class="b">a<i class="b">b<u class="b">c</u></i></p><p class="b">d</p>'
    expect(await texts('"«" "»" "<" ">"', nested)).toEqual(['«', '&lt;', '&lt;', '&gt;', '&gt;', '»', '«', '»'])
    expect(await texts('auto', nested, 'en-GB')).toEqual(['“', '‘', '‘', '’', '’', '”', '“', '”'])
    expect(await texts('"«" "»" "<" ">"', '<p class="n">a<i class="b">b</i></p>')).toEqual(['&lt;', '&gt;'])
    expect(await texts('none', '<p class="b">a</p>')).toEqual([])
  })

  it('leaves to the browser the pair of another language, and a quote that is never closed', async () => {
    const css = '<style>.b::before { content: open-quote } .b::after { content: close-quote } .o::before { content: open-quote }</style>'
    for (const body of ['<p class="b" lang="de">a</p>', '<p class="o" lang="en">a</p>']) {
      const svg = await svgText(mount(css + body))
      expect(svg).toMatch(/::before\{[^}]*content:open-quote/)
      expect(svg).not.toContain('data-snapdom-pseudo')
    }
  })

  it('does not take a string for a keyword', async () => {
    expect(await pseudoTexts(mount('<style>p::before { content: "a open-quote " }</style><p lang="de">a</p>'))).toEqual(['a open-quote '])
  })

  it('paints each level with its own pair', async () => {
    const quoted = (css, text) => mount(`<style>.q { font: 40px/50px Arial } .q::before { content: open-quote } .q::after { content: close-quote; color: red } ${css}</style>${text}`)
    const widthOf = async (host) => (await paint(host)).box((r, g, b, a) => a > 100)
    // The same text with the quotes typed in, so what paints is compared with what should.
    const a = await widthOf(quoted('q { quotes: \'"\' \'"\' "<" ">" }', '<q class="q">a<q class="q">b</q></q>'))
    const b = await widthOf(mount('<div style="font:40px/50px Arial">"a&lt;b&gt;"</div>'))
    expect(a).toEqual(b)
    expect((await paint(quoted('', '<q class="q">a</q>'))).box(isRed)).not.toBeNull()
  })

  it('paints one quote for `auto`, nothing for no-*-quote, and never the keyword', async () => {
    const ink = async (css, x = mount(`<style>${css}</style><div style="display:inline-block;font:40px/50px Arial">hola</div>`)) =>
      (await paint(x.lastChild)).box((r, g, b, a) => a > 100)
    const [bare, , end] = await ink('')
    const [left, , right] = await ink('div::before { content: open-quote } div::after { content: no-close-quote }')
    expect(right - left).toBeGreaterThan(end - bare + 8)
    expect(right - left).toBeLessThan(end - bare + 40)
  })

  it('numbers a quoted item', async () => {
    const host = mount('<style>p { counter-increment: n } p::before { content: counter(n) ". " open-quote }</style><p>a</p>')
    expect(await svgText(host)).toMatch(/::before\{[^}]*content:"1" "\. " open-quote\}/)
  })
})
