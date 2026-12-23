// What the captured element inherits from a `style` attribute above it is in no rule, so the
// style read, which asks only for what the page's rules can set, never saw it. The colour
// scheme is the case people meet: theme switchers write it on <html>, a page can declare it in
// a <meta>, and a native field came out light under the white text of the dark page.
import { describe, it, expect, afterEach } from 'vitest'
import { mount, unmount, paint, isRed } from './helpers/paint.js'

afterEach(() => {
  unmount()
  document.documentElement.style.removeProperty('color-scheme')
  document.querySelector('meta[name="color-scheme"]')?.remove()
})

describe('what the root inherits from above', () => {
  it('a text fill colour and an alignment set in a style attribute', async () => {
    const host = mount(`<div style="-webkit-text-fill-color:rgb(255,0,0);text-align-last:right;color:rgb(0,0,255)">
      <p style="font:900 40px/40px Arial;margin:0;width:300px">MM</p></div>`)
    const { box } = await paint(host.querySelector('p'))
    expect(box(isRed)[2]).toBeGreaterThan(290)
    expect(box((r, g, b, a) => a > 200 && b > 200 && r < 60)).toBeNull()
  })

  it.each([
    ['the style of <html>', () => { document.documentElement.style.colorScheme = 'dark' }],
    ['a <meta>', () => { document.head.insertAdjacentHTML('beforeend', '<meta name="color-scheme" content="dark">') }],
  ])('a dark colour scheme from %s', async (_, darken) => {
    const host = mount('<input style="width:100px;height:30px">')
    expect((await paint(host.firstElementChild)).at(50, 15)[0]).toBeGreaterThan(200)
    darken()
    expect((await paint(host.firstElementChild)).at(50, 15)[0]).toBeLessThan(100)
  })
})
