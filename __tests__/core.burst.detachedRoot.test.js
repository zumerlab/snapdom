// A memo whose root has left the page is disposed at the next touchMemo (the next capture
// of any element), not only once 64 newer memos push it out of the LRU (#584). It held the
// root, its retained clone, its observers and its listeners.
//
// disposeState is the only code that removes the root's capture-phase listeners, so a spy on
// the root's removeEventListener is the witness. A memo hit reads no computed style, so the
// getComputedStyle spy tells a served memo from a fresh capture (core.burst.firstCapture).
// Proven to fail: without the isConnected pass in touchMemo every test but the "re-attached
// before any capture" one and the "off the page" one turns red; those guard what the pass
// must not break. Without its `el !== element` guard the "off the page" one turns red.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { snapdom } from '../src/index.js'

const mounted = []
afterEach(() => { while (mounted.length) mounted.pop().remove(); vi.restoreAllMocks() })

function card(text, parent = document.body) {
  const el = document.createElement('div')
  el.style.cssText = 'width:160px;padding:8px;border:1px solid #ccc;font:13px Arial'
  el.innerHTML = `<b>${text}</b><p style="margin:4px 0 0">text</p>`
  parent.appendChild(el)
  mounted.push(el)
  return el
}

function disposed(spy) {
  return spy.mock.calls.some(([type]) => type === 'scroll')
}

const svgText = (res) => decodeURIComponent(res.url.split(',')[1])

describe('a memo whose root left the page', () => {
  it('is disposed by the next capture of another element', async () => {
    const panels = [card('a'), card('b'), card('c')]
    const kept = card('kept')
    const spies = []
    for (const panel of panels) {
      await snapdom(panel)
      spies.push(vi.spyOn(panel, 'removeEventListener'))
    }
    await snapdom(kept)
    const keptSpy = vi.spyOn(kept, 'removeEventListener')
    for (const panel of panels) panel.remove()
    await snapdom(kept)
    for (const spy of spies) expect(disposed(spy)).toBe(true)
    expect(disposed(keptSpy)).toBe(false)
  }, 30_000)

  it('a root captured while off the page is served its own memo', async () => {
    // Never attached. Its own touch must skip it: disposing it there cleared state.last and
    // the memo hit returned null.
    const el = document.createElement('div')
    el.innerHTML = '<b>off the page</b>'
    const first = await snapdom(el)
    const second = await snapdom(el)
    expect(first?.url).toMatch(/^data:image\/svg\+xml/)
    expect(second?.url).toBe(first.url)
  }, 30_000)

  it('a root inside a shadow root keeps its memo while the host is on the page', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    mounted.push(host)
    const shadow = host.attachShadow({ mode: 'open' })
    const inner = card('in shadow', shadow)
    const other = card('other')
    await snapdom(inner)
    const spy = vi.spyOn(inner, 'removeEventListener')
    await snapdom(other)
    expect(inner.isConnected).toBe(true)
    expect(disposed(spy)).toBe(false)
    const reads = vi.spyOn(window, 'getComputedStyle')
    await snapdom(inner)
    expect(reads).not.toHaveBeenCalled()

    host.remove()
    expect(inner.isConnected).toBe(false)
    await snapdom(other)
    expect(disposed(spy)).toBe(true)
  }, 30_000)

  it('a root re-attached before any capture is not served a stale frame', async () => {
    const red = document.createElement('div')
    red.style.color = 'rgb(200, 0, 0)'
    document.body.appendChild(red)
    mounted.push(red)
    const panel = card('moving')
    await snapdom(panel)
    panel.remove()
    red.appendChild(panel)
    const res = await snapdom(panel)
    expect(svgText(res)).toContain('rgb(200, 0, 0)')
  }, 30_000)

  it('a root re-attached after its memo was disposed captures fresh, then memoizes again', async () => {
    const red = document.createElement('div')
    red.style.color = 'rgb(200, 0, 0)'
    document.body.appendChild(red)
    mounted.push(red)
    const panel = card('moving')
    const other = card('other')
    await snapdom(panel)
    const spy = vi.spyOn(panel, 'removeEventListener')
    panel.remove()
    await snapdom(other)
    expect(disposed(spy)).toBe(true)

    red.appendChild(panel)
    const reads = vi.spyOn(window, 'getComputedStyle')
    const res = await snapdom(panel)
    expect(reads).toHaveBeenCalled()
    expect(svgText(res)).toContain('rgb(200, 0, 0)')
    reads.mockClear()
    const again = await snapdom(panel)
    expect(reads).not.toHaveBeenCalled()
    expect(again.url).toBe(res.url)
  }, 30_000)

  it('captures of a root whose memo is disposed meanwhile resolve and leave no ghost state', async () => {
    const target = card('racing')
    const img = document.createElement('img')
    Object.defineProperty(img, 'complete', { configurable: true, get: () => false })
    target.appendChild(img)
    const other = card('other')
    let block = false
    let enteredResolve
    let release
    const entered = new Promise((resolve) => { enteredResolve = resolve })
    const gate = new Promise((resolve) => { release = resolve })
    const plugin = {
      name: 'detach-race-gate',
      pure: true,
      beforeRender: async () => {
        if (!block) return
        block = false
        enteredResolve()
        await gate
      },
    }
    const options = { burst: true, plugins: [plugin] }
    await snapdom(target, options)
    target.querySelector('p').textContent = 'dirty'
    block = true
    const inflight = snapdom(target, options) // running, held in beforeRender
    const queued = snapdom(target, options) // waits behind it on the same state
    await entered

    // The root leaves the page and comes back while its capture runs; another element's
    // capture disposes the memo in between.
    const spy = vi.spyOn(target, 'removeEventListener')
    const parent = target.parentNode
    target.remove()
    await snapdom(other)
    expect(disposed(spy)).toBe(true)
    parent.appendChild(target)
    const add = vi.spyOn(img, 'addEventListener')

    release()
    const [a, b] = await Promise.all([inflight, queued])
    expect(svgText(a)).toContain('dirty')
    expect(svgText(b)).toContain('dirty')
    // The disposed state re-arms nothing on its way out.
    expect(add.mock.calls.some(([type]) => type === 'load' || type === 'error')).toBe(false)

    const reads = vi.spyOn(window, 'getComputedStyle')
    await snapdom(target)
    expect(reads).toHaveBeenCalled()
    reads.mockClear()
    await snapdom(target)
    expect(reads).not.toHaveBeenCalled()
  }, 30_000)
})
