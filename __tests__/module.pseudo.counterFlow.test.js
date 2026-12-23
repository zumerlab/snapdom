// A generated box counts like any other: its increments, resets and sets reach what follows it
// in the page's layout order. Each expectation is what the three engines paint live.
import { it, expect, afterEach, describe } from 'vitest'
import { mount, unmount, pseudoTexts } from './helpers/paint.js'

const texts = (css, html) => pseudoTexts(mount(`<style>${css}</style>${html}`))

describe('counters in layout order', () => {
  afterEach(unmount)

  it('start over in each section that resets them, across wrappers', async () => {
    expect(await texts('.r { counter-reset: n } b::before { counter-increment: n; content: counter(n) }',
      '<div class="r"><b></b><b></b></div><div class="r"><b></b></div><div class="r"><div><b></b></div><div><b></b></div></div>'))
      .toEqual(['1', '2', '1', '1', '2'])
  })

  it('stay in the pseudo that made them when nothing else holds them', async () => {
    expect(await texts('b::before { counter-increment: n; content: counter(n) }', '<b></b><b></b>')).toEqual(['1', '1'])
  })

  it('nest on the number the parent has reached in its own ::before', async () => {
    expect(await texts('ol { counter-reset: s } li::before { counter-increment: s; content: counters(s, ".") }',
      '<ol><li><ol><li></li><li></li></ol></li><li><ol><li></li></ol></li></ol>')).toEqual(['1', '1.1', '1.2', '2', '2.1'])
  })

  it('count what ::after adds after the content', async () => {
    expect(await texts('div { counter-reset: n } p::before { content: "<" counter(n) } p::after { counter-increment: n; content: counter(n) ">" }',
      '<div><p>a</p><p>b</p></div>')).toEqual(['&lt;0', '1&gt;', '&lt;1', '2&gt;'])
  })

  it('skip a box that is not displayed', async () => {
    expect(await texts('p { counter-increment: n } p::before { content: counter(n) }',
      '<p>a</p><p style="display:none">b</p><p>c</p>')).toEqual(['1', '2'])
  })

  it('apply a set after the increment', async () => {
    expect(await texts('div { counter-reset: n } p { counter-increment: n } p::before { content: counter(n) }',
      '<div><p>a</p><p style="counter-set:n 9">b</p><p>c</p></div>')).toEqual(['1', '9', '10'])
  })

  it('run through a shadow root', async () => {
    const host = mount('<div></div>')
    host.firstChild.attachShadow({ mode: 'open' }).innerHTML =
      '<style>p { counter-increment: n } p::before { content: counter(n) }</style><p>a</p><p>b</p>'
    expect(await pseudoTexts(host)).toEqual(['1', '2'])
  })

  it('print Greek letters, and digits where a style has no way to write the number', async () => {
    expect(await texts('p { counter-increment: n } p::before { content: counter(n, lower-greek) } p::after { content: counter(none, upper-roman) }',
      '<p>a</p>')).toEqual(['α', '0'])
  })
})
