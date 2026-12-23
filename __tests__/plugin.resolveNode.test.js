import { describe, it, expect, afterEach, vi } from 'vitest'
import { snapdom } from '../src/index'
import { clearPlugins } from '../src/core/plugins.js'

describe('resolveNode per-node plugin hook', () => {
  let el
  afterEach(() => {
    vi.restoreAllMocks()
    el?.remove()
    clearPlugins()
  })

  it('replaces matched nodes with the returned clone', async () => {
    el = document.createElement('div')
    el.innerHTML = '<span data-secret>hidden-payload</span><span>visible-text</span>'
    document.body.appendChild(el)
    const plugin = {
      name: 'redact',
      resolveNode(node) {
        if (node.nodeType === 1 && node.hasAttribute?.('data-secret')) {
          const s = document.createElement('span')
          s.textContent = 'REDACTED'
          return s
        }
      },
    }
    const result = await snapdom(el, { plugins: [plugin] })
    const svg = decodeURIComponent(result.url)
    expect(svg).toContain('REDACTED')
    expect(svg).not.toContain('hidden-payload')
    expect(svg).toContain('visible-text')
  })

  it.each(['root', 'child'])('rejects a failed redaction on the %s before exporting any content', async where => {
    el = document.createElement('div')
    el.innerHTML = '<section><span>private</span></section>'
    document.body.appendChild(el)
    const target = where === 'root' ? el : el.querySelector('span')
    const failure = new Error('Mask unavailable')
    const plugin = {
      name: 'redact',
      async resolveNode(node) { if (node === target) throw failure },
      afterClone: vi.fn()
    }
    await expect(snapdom(el, { plugins: [plugin] })).rejects.toBe(failure)
    expect(plugin.afterClone).not.toHaveBeenCalled()
    expect(el.textContent).toBe('private')
    expect(await snapdom(el)).toBeTruthy()
  })

  function mountPrunedHosts() {
    el = document.createElement('div')
    el.style.cssText = 'width:200px;height:100px'
    el.innerHTML = '<div hidden><b>hidden</b></div>' +
      '<div style="position:absolute;left:-5000px;width:10px;height:10px"><b>outside</b></div>'
    document.body.appendChild(el)
    return [...el.children]
  }

  it('lets a pure plugin replace hidden and clipped hosts before even a shallow clone (#629)', async () => {
    const hosts = mountPrunedHosts()
    for (const host of hosts) {
      // cloneNode(false) can copy this inaccessible tree and replay its image handlers.
      host.attachShadow({ mode: 'closed', clonable: true }).innerHTML = '<img>'
      vi.spyOn(host, 'cloneNode')
    }
    const plugin = {
      name: 'replace-hosts',
      pure: true,
      resolveNode(node) {
        if (hosts.includes(node)) return document.createElement('aside')
      },
    }
    const options = { plugins: [plugin], clip: 'viewport' }
    const result = await snapdom(el, options)
    for (const host of hosts) expect(host.cloneNode).not.toHaveBeenCalled()
    expect(decodeURIComponent(result.url).match(/<aside\b/g)).toHaveLength(2)
    expect(await snapdom(el, options)).toBe(result)
  })

  it('still prunes descendants when the hook passes through hidden and clipped elements', async () => {
    const hosts = mountPrunedHosts()
    const resolveNode = vi.fn(async () => undefined)
    await snapdom(el, { plugins: [{ name: 'observe', resolveNode }], clip: 'viewport' })
    expect(resolveNode.mock.calls.map(([node]) => node)).toEqual([el, ...hosts])
  })

  it('skips nodes when the hook returns null', async () => {
    el = document.createElement('div')
    el.innerHTML = '<span class="drop">drop-me</span><span>keep-me</span>'
    document.body.appendChild(el)
    const plugin = {
      name: 'dropper',
      resolveNode: (node) =>
        node.nodeType === 1 && node.classList?.contains('drop') ? null : undefined,
    }
    const result = await snapdom(el, { plugins: [plugin] })
    const svg = decodeURIComponent(result.url)
    expect(svg).not.toContain('drop-me')
    expect(svg).toContain('keep-me')
  })

  it('undefined falls through to the normal pipeline', async () => {
    el = document.createElement('div')
    el.textContent = 'plain-content'
    document.body.appendChild(el)
    const plugin = { name: 'noop-hook', resolveNode: () => undefined }
    const result = await snapdom(el, { plugins: [plugin] })
    expect(decodeURIComponent(result.url)).toContain('plain-content')
  })
})
