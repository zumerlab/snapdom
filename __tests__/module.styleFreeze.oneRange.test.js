import { describe, it, expect, afterEach, vi } from 'vitest'
import { snapdom } from '../src/index.js'

// textOnOneLine made a Range per element. Chromium and WebKit visit every Range of the document
// on each node removal until the Range is collected, so the ranges of one capture slowed every
// removal after them, the capture's own included (#576).

describe('one-line measurement', () => {
  let root
  afterEach(() => { root?.remove(); vi.restoreAllMocks() })

  it('measures every box of a capture with one Range', async () => {
    root = document.createElement('div')
    root.style.cssText = 'width:600px;font:14px/20px sans-serif'
    // Inline-blocks, not flex items: without Typed OM (Firefox) a flex item is also probed by
    // contentNarrowerThanBox (styles.js), with a Range of its own.
    root.innerHTML = Array.from({ length: 40 }, (_, i) =>
      `<p><span style="display:inline-block">Row ${i}</span> <b style="display:inline-block">two words</b></p>`).join('')
    document.body.appendChild(root)
    const spy = vi.spyOn(Document.prototype, 'createRange')
    const result = await snapdom(root, { embedFonts: false, cache: 'disabled' })
    // One call, not none: the boxes were measured, and their text is pinned to one line.
    expect(spy.mock.calls.length).toBe(1)
    expect(await result.toRaw()).toContain('nowrap')
  })
})
