// A transient fetch failure of a background-image URL must not outlive snapFetch's own error
// memo (errorTTL, 8 s): the layer paints again once the URL recovers.
//
// fetch is stubbed by wrapping globalThis.fetch at runtime. snapFetch reads the global `fetch`
// per call, so the static import of snapdom does not latch the real one.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { snapdom } from '../src/index.js'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function redPng() {
  const c = document.createElement('canvas')
  c.width = 40; c.height = 40
  const g = c.getContext('2d')
  g.fillStyle = 'rgb(255,0,0)'
  g.fillRect(0, 0, 40, 40)
  return await new Promise((r) => c.toBlob(r, 'image/png'))
}

async function countRed(res) {
  const canvas = await res.toCanvas({ dpr: 1, scale: 1 })
  const d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
  let n = 0
  for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] < 60 && d[i + 2] < 60) n++
  return n
}

// Advance just the error memo clock. The browser still loads, decodes and paints normally.
describe('recovery after a failed image fetch', () => {
  it.each([
    ['background', 'soft'],
    ['background', 'disabled'],
    ['img', 'soft'],
  ])('%s retries at errorTTL with cache %s', async (kind, cache) => {
    const start = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
    const marker = `__repro_${Math.random().toString(36).slice(2)}.png`
    const blob = await redPng()
    const original = globalThis.fetch
    let fail = false, calls = 0
    vi.stubGlobal('fetch', async (input, init) => {
      if (!String(input?.url ?? input).includes(marker)) return original(input, init)
      calls++
      if (fail) throw new TypeError('Failed to fetch (repro)')
      return new Response(blob)
    })

    const el = document.createElement('div')
    el.style.cssText = 'width:40px;height:40px;background:#fff'
    if (kind === 'img') el.innerHTML = `<img src="/${marker}" width="40" height="40" style="display:block" alt="">`
    document.body.appendChild(el)
    const capture = async (opts) => countRed(await snapdom(el, { burst: false, placeholders: false, ...opts }))
    try {
      if (cache === 'disabled') {
        // Positive control with a separate URL that has never failed.
        el.style.backgroundImage = `url("/ok_${marker}")`
        expect(await capture()).toBeGreaterThan(1500)
        calls = 0
      }
      if (kind !== 'img') el.style.backgroundImage = `url("/${marker}")`
      fail = true
      expect(await capture()).toBe(0)
      expect(calls).toBe(1)

      fail = false
      clock.mockReturnValue(start + 7999)
      expect(await capture()).toBe(0)
      expect(calls).toBe(1)

      clock.mockReturnValue(start + 8000)
      expect(await capture({ cache })).toBeGreaterThan(1500)
      expect(calls).toBe(2)
    } finally { el.remove() }
  })
})
