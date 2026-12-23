// The capture cuts text only where the page cuts it.
import { describe, it, expect, afterEach } from 'vitest'
import { mount, unmount, svgText } from './helpers/paint.js'

const WORDS = 'one two three four five six seven eight'
const BOX = 'margin:0;width:60px;overflow:hidden;font:16px/20px Arial,sans-serif'

describe('text the page leaves whole', () => {
  afterEach(unmount)

  it.each([
    ['on a block', '-webkit-line-clamp:2'],
    ['on a horizontal box', '-webkit-line-clamp:2;display:-webkit-box'],
    ['on a flex box', '-webkit-line-clamp:2;display:flex;-webkit-box-orient:vertical'],
  ])('ignores -webkit-line-clamp %s', async (_, css) => {
    const el = mount(`<p style="${BOX};${css}">${WORDS}</p>`).firstChild
    expect(el.offsetHeight).toBeGreaterThan(60)
    expect(await svgText(el)).toContain(WORDS)
  })

  it('clamps a vertical -webkit-box', async () => {
    const el = mount(`<p style="${BOX};-webkit-line-clamp:2;display:-webkit-box;-webkit-box-orient:vertical">${WORDS}</p>`).firstChild
    expect(el.offsetHeight).toBe(40)
    const svg = await svgText(el)
    expect(svg).not.toContain('seven')
    expect(svg).toContain('…')
  })

  it('keeps every line of a preformatted box with an ellipsis', async () => {
    const el = mount(`<pre style="${BOX};text-overflow:ellipsis">a first long line\na second one\nlast</pre>`).firstChild
    expect(await svgText(el)).toContain('a first long line\na second one\nlast')
  })
})
