// A capture embedded without a font file that failed to load must not be burst's answer for
// good: nothing on the page changes when the file becomes reachable. The memo ends when the
// file can be asked for again (session.fontsRetryAt), and the next capture embeds it.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { snapdom } from '../src/index.js'
import { cache } from '../src/core/cache.js'

const FONT_URL = `${location.origin}/__burst-failed-font-${Date.now()}.woff2`
const FONT_BYTES = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1, 2, 3, 4])
const OPTS = { dpr: 1, scale: 1, embedFonts: true }

let now = 0
let reachable = false
let requests = 0
const mounted = []

beforeEach(() => {
  cache.resource.clear()
  now = Date.now()
  reachable = false
  requests = 0
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const realFetch = window.fetch.bind(window)
  vi.spyOn(window, 'fetch').mockImplementation((input, init) => {
    if (String(input?.url || input) !== FONT_URL) return realFetch(input, init)
    requests++
    return Promise.resolve(reachable
      ? new Response(FONT_BYTES, { status: 200, headers: { 'content-type': 'font/woff2' } })
      : new Response('', { status: 404 }))
  })
})

afterEach(() => {
  while (mounted.length) mounted.pop().remove()
  vi.restoreAllMocks()
})

async function scene(family) {
  const style = document.createElement('style')
  style.textContent = `@font-face { font-family: "${family}"; src: url("${FONT_URL}") format("woff2"); }`
  document.head.appendChild(style)
  const el = document.createElement('div')
  el.style.cssText = `font-family: "${family}", sans-serif; width: 200px; padding: 8px;`
  el.textContent = 'Failed font'
  document.body.appendChild(el)
  mounted.push(style, el)
  // The page's own load of the file fails over the real network. Let it settle first: a font
  // load event moves the environment epoch, and would end the memo by itself.
  await document.fonts.load(`16px "${family}"`, el.textContent).catch(() => {})
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  return el
}

const embedded = (result) => decodeURIComponent(result.toRaw()).includes('data:font/woff2;base64,')

describe('burst and a font file that failed to load', () => {
  it('serves the memo while the file cannot be retried, then captures again and embeds it', async () => {
    const el = await scene('BurstFailedFont')

    const first = await snapdom(el, OPTS)
    expect(embedded(first)).toBe(false)
    expect(requests).toBe(1)

    // The file is back, but a retry is not due: the unchanged element is served from the memo.
    reachable = true
    now += 2000
    const served = await snapdom(el, OPTS)
    expect(served).toBe(first)
    expect(requests).toBe(1)

    now += 7000
    const retried = await snapdom(el, OPTS)
    expect(retried).not.toBe(first)
    expect(embedded(retried)).toBe(true)
    expect(requests).toBe(2)

    // Nothing is missing any more: the memo is kept as usual.
    now += 120000
    expect(await snapdom(el, OPTS)).toBe(retried)
    expect(requests).toBe(2)
  })

  it('captures again at most once per wait while the file keeps failing', async () => {
    const el = await scene('BurstDeadFont')

    const first = await snapdom(el, OPTS)
    now += 9000
    const second = await snapdom(el, OPTS)
    expect(second).not.toBe(first)
    expect(requests).toBe(2)

    // Two failures in a row: the next attempt waits 16 s, and so does the memo.
    now += 15000
    expect(await snapdom(el, OPTS)).toBe(second)
    now += 2000
    const third = await snapdom(el, OPTS)
    expect(third).not.toBe(second)
    expect(requests).toBe(3)
    expect(embedded(third)).toBe(false)
  })
})
