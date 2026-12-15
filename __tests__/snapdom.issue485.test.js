// #485 — the ellipsis / line-clamp measurement must not replace the live text nodes.
//
// snapdom bakes CSS truncation (`text-overflow: ellipsis`, `-webkit-line-clamp`) by measuring the
// LIVE element: it writes a candidate string, reads scrollWidth/scrollHeight, and binary-searches
// the cut. Doing that through `el.textContent = …` drops every child text node and inserts a new
// one, so a virtual-DOM framework holding the original node (React fiber, Vue vnode) later throws
//   NotFoundError: Failed to execute 'removeChild' on 'Node'
// on its next reconciliation — long after the capture returned. The measurement now writes
// `textNode.data` instead, which mutates in place and keeps node identity.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { snapdom } from '../src/index'

const ELLIPSIS = 'display:block;width:60px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap'
const CLAMP = 'display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;width:80px'

function svgOf(raw) {
  return decodeURIComponent(raw.replace(/^data:image\/svg\+xml;charset=utf-8,/, ''))
}

describe('#485 truncation measurement keeps live text nodes alive', () => {
  let host
  beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host) })
  afterEach(() => host.remove())

  it('keeps text visible below the ellipsis in grid cells stretched by a taller neighbour', async () => {
    host.style.cssText = 'display:grid;grid-template-columns:160px 160px;font:14px/18px Arial'
    const long = 'A short description of the item that appears in the catalog below the photo. '.repeat(2)
    const style = document.createElement('style')
    style.textContent = '.mixed-clamp{display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden}'
    host.appendChild(style)
    const cell = (n, text) => `<div class="mixed-clamp" style="-webkit-line-clamp:${n}">${text}</div>`
    host.insertAdjacentHTML('beforeend', cell(1, 'Short') + cell(2, long) + cell(1, long) + cell(2, long))
    const original = host.innerHTML
    const svg = svgOf(await snapdom.toRaw(host))
    expect(svg).toContain('>Short<')
    expect(svg).toContain(long)
    expect(svg).toMatch(/display:\s*-webkit-box/)
    expect(host.innerHTML).toBe(original)
  })

  it('keeps the same text node instance across an ellipsis capture', async () => {
    host.innerHTML = `<span style="${ELLIPSIS}">Alpha Beta Gamma Delta</span>`
    const span = host.querySelector('span')
    const node = span.firstChild
    expect(node.nodeType).toBe(Node.TEXT_NODE)

    await snapdom.toRaw(host)

    expect(span.firstChild).toBe(node)          // identity survived
    expect(span.childNodes.length).toBe(1)
    expect(node.data).toBe('Alpha Beta Gamma Delta') // value restored
  })

  it('keeps the same text node instance across a line-clamp capture', async () => {
    host.innerHTML = `<div style="${CLAMP}">Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota</div>`
    const box = host.querySelector('div')
    const node = box.firstChild

    await snapdom.toRaw(host)

    expect(box.firstChild).toBe(node)
    expect(node.data).toBe('Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota')
  })

  it('restores the original text after both line-clamp and horizontal ellipsis', async () => {
    host.style.cssText = CLAMP + ';white-space:pre;text-overflow:ellipsis;font:16px/20px monospace'
    const original = Array(3).fill('ABCDEFGHIJKLMNOPQRSTUVWXYZ').join('\n')
    host.textContent = original
    const node = host.firstChild
    await snapdom(host)
    expect(host.firstChild).toBe(node)
    expect(node.data).toBe(original)
  })

  it('keeps every node when the text is split across several text nodes', async () => {
    host.innerHTML = `<span style="${ELLIPSIS}"></span>`
    const span = host.querySelector('span')
    const a = document.createTextNode('1234')
    const b = document.createTextNode(' unidades por caja')
    span.append(a, b)

    await snapdom.toRaw(host)

    expect(span.childNodes.length).toBe(2)
    expect(span.firstChild).toBe(a)
    expect(span.lastChild).toBe(b)
    expect(a.data).toBe('1234')
    expect(b.data).toBe(' unidades por caja')
  })

  it('lets the framework remove the node it still holds (the React removeChild crash)', async () => {
    host.innerHTML = `<span style="${ELLIPSIS}">Alpha Beta Gamma Delta</span>`
    const span = host.querySelector('span')
    const fiberNode = span.firstChild // what React's fiber points at

    await snapdom.toRaw(host)

    // Before the fix this threw NotFoundError: the node was no longer a child of span.
    expect(() => span.removeChild(fiberNode)).not.toThrow()
    expect(span.childNodes.length).toBe(0)
  })

  it('still bakes the ellipsis into the captured markup', async () => {
    host.innerHTML = `<span style="${ELLIPSIS}">Alpha Beta Gamma Delta</span>`
    const svg = svgOf(await snapdom.toRaw(host))
    const text = (svg.match(/<span[^>]*>([^<]*)<\/span>/) || [])[1] || ''
    expect(text).toMatch(/…$/)
    expect(text.length).toBeLessThan('Alpha Beta Gamma Delta'.length)
  })

  it('still bakes the line clamp into the captured markup', async () => {
    host.innerHTML = `<div style="${CLAMP}">Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota</div>`
    const svg = svgOf(await snapdom.toRaw(host))
    expect(svg).toMatch(/…/)
  })
})
