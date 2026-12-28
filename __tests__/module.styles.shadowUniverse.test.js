// Shadow-root content used to read every computed property of every node: its sheets were
// outside the document scan, so universeFor answered null. #503 (an ArcGIS table built from
// Calcite components, 281 shadow roots) spent most of its cold capture there. The capture now
// unions the sheets of the roots a node's style can come from, and each case below is one way
// a rule reaches a node from a root that is not its own.
import { describe, it, expect, afterEach } from 'vitest'
import { commands } from 'vitest/browser'
import { universeFor } from '../src/modules/authorStyles.js'
import { scanAuthorStyles, scanSheetProps } from '../src/modules/styleScan.js'
import { noteCaptured } from '../src/core/changes.js'
import { mount, unmount, paint, BLUE } from './helpers/paint.js'

// These tests ask the scan without capturing: pay for it up front (scanFor's budget).
noteCaptured(document, 1e6)

const mounted = []
afterEach(() => { while (mounted.length) mounted.pop().remove() })

/**
 * document > outer host > root A (adopted sheet) > inner host > root B (<style>, a part, a slot)
 * plus a light child of the inner host that root B's slot takes. Every property below is outside
 * ALWAYS_PROPS and declared in exactly one root, so each assertion needs one specific join.
 */
function scene() {
  const outer = document.createElement('div')
  document.body.appendChild(outer)
  mounted.push(outer)
  const a = outer.attachShadow({ mode: 'open' })
  const sheetA = new CSSStyleSheet()
  sheetA.replaceSync('.frame{border-image:linear-gradient(red,red) 1}.inner::part(bar){column-rule-color:red}')
  a.adoptedStyleSheets = [sheetA]
  a.innerHTML = '<div class="frame"></div><div class="inner"><div class="s"></div></div>'
  const inner = a.querySelector('.inner')
  const b = inner.attachShadow({ mode: 'open' })
  b.innerHTML = '<style>:host{background-blend-mode:multiply}::slotted(.s){mask-image:linear-gradient(red,red)}</style><div part="bar"></div><slot></slot>'
  const bar = b.querySelector('[part="bar"]')
  const anim = bar.animate([{ columnWidth: '10px' }, { columnWidth: '20px' }], { duration: 100000 })
  anim.pause()
  return { a, b, inner, bar, slotted: inner.querySelector('.s') }
}

describe('universeFor on shadow-root content', () => {
  it('unions its own root, the roots above it and its root\'s WAAPI keyframes', () => {
    const { bar } = scene()
    const u = universeFor(bar, {})
    expect(u.has('mask-image')).toBe(true) // root B's own <style>
    expect(u.has('border-image-source')).toBe(true) // root A, above
    expect(u.has('column-rule-color')).toBe(true) // ::part, root A
    expect(u.has('column-width')).toBe(true) // bar.animate(), invisible to document.getAnimations()
    // No sheet names it, so it stays pruned: the point of the whole exercise.
    expect(u.has('shape-margin')).toBe(false)
  })

  it('joins a host\'s own shadow root for :host, read before anything inside it', () => {
    const { inner } = scene()
    expect(universeFor(inner, {}).has('background-blend-mode')).toBe(true)
  })

  it('joins the root of the slot a node is assigned to for ::slotted, read first', () => {
    const { slotted } = scene()
    expect(universeFor(slotted, {}).has('mask-image')).toBe(true)
  })

  it('keeps full reads without a capture session', () => {
    const { bar } = scene()
    expect(universeFor(bar)).toBe(null)
  })

  it('falls back to full reads for the rest of the capture when a root sheet is unreadable', async () => {
    const { b, bar, slotted } = scene()
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    const href = await commands.serveCrossOriginCss('.x{color:red}')
    await new Promise((resolve, reject) => { link.onload = resolve; link.onerror = reject; link.href = href; b.appendChild(link) })
    const session = {}
    expect(universeFor(bar, session)).toBe(null)
    expect(universeFor(slotted, session)).toBe(null)
  })
})

// #633: 3.11.1 taught the document scan about these states, the shadow scan ran the same code
// without the field it writes to, and the throw left the root's content out of the capture. One
// rule of each kind the document scan tells apart, each naming a property of its own.
const KINDS = [
  ...['b:active', 'b:focus-within', '.a:focus-within .b', ':is(.a:active *)', 'b:hover', 'b:has(i)', 'b + i', 'b ~ i',
    'li:nth-child(2 of .x)', 'b::before', 'b::after', 'b::first-letter', 'b::first-line', 'li::marker', ':host', ':host(:active)',
    '::slotted(b:active)', 'x-b::part(p)', 'input::placeholder', 'a, b:active, i'].map((sel) => (decl) => `${sel}{${decl}}`),
  (decl) => `@media all{b:active{${decl}}}`, (decl) => `@media print{b{${decl}}}`, (decl) => `@supports (color:red){b{${decl}}}`,
  (decl) => `@layer l{b{${decl}}}`, (decl) => `@container (width > 1px){b{${decl}}}`, (decl) => `@scope (b){i{${decl}}}`,
  (decl) => `@keyframes k{to{${decl}}}`, (decl) => `b{&:active{${decl}}}`, (decl) => `b{i &{${decl}}}`,
  // Declarations with a branch of their own.
  ...['content:counter(c)', 'counter-reset:c', 'container-type:inline-size', 'margin:auto', 'padding:1%', 'overflow:auto',
    'border:1px solid red', 'background:none', 'transform:none', 'cx:1px', 'color:red!important',
    'opacity:calc(sibling-index() / 3)', 'all:initial'].map((own) => (decl) => `q{${own};${decl}}`),
]
const CSS_OF_ALL_KINDS = KINDS.map((rule, i) => rule(`--kind-${i}:1`)).join('\n')

describe('a shadow sheet with every kind of rule the document scan tells apart', () => {
  afterEach(unmount)

  it('is read whole, and lists what the document scan would', () => {
    const style = document.createElement('style')
    style.textContent = CSS_OF_ALL_KINDS
    document.head.append(style)
    mounted.push(style)
    const props = scanSheetProps(style.sheet)
    const universe = scanAuthorStyles(document).universe
    expect(universe).not.toBe(null)
    const kinds = (set) => KINDS.map((rule, i) => set.has(`--kind-${i}`) ? '' : rule('')).filter(Boolean)
    // A rule the engine does not parse is missing from both.
    expect(kinds(props)).toEqual(kinds(universe))
    expect(kinds(props).length).toBeLessThan(4)
    expect([...props].filter((p) => !universe.has(p))).toEqual([])
  })

  it.each([['b:active', 'b:active{color:red}'], ['b:focus-within', 'b:focus-within{color:red}'], ['all of them', CSS_OF_ALL_KINDS]])('%s: the content of the root paints', async (_, css) => {
    const host = mount('<div style="width:80px;height:80px;background:rgb(0,128,0)"><x-a></x-a></div>')
    const root = host.querySelector('x-a').attachShadow({ mode: 'open' })
    root.innerHTML = `<style>${css}</style>
      <svg width="40" height="40" style="display:block"><rect width="40" height="40" fill="rgb(0,0,255)"/></svg>`
    expect((await paint(host.firstElementChild)).at(20, 20)).toEqual(BLUE)
  })
})
