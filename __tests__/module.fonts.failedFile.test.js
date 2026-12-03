import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { embedCustomFonts, FONT_KEY_SEP } from '../src/modules/fonts.js'
import { cache } from '../src/core/cache.js'
import { snapFetch } from '../src/modules/snapFetch.js'

vi.mock('../src/modules/snapFetch.js', () => ({ snapFetch: vi.fn() }))

// A font file that fails to load is not part of what is remembered: the recipe names the file,
// and every capture asks for it. The embed result used to be cached as text, so the same text
// kept the missing font for as long as the entry lived (#598).

const FILE = 'https://cdn.example.com/failed-file.woff2'
const B64 = 'data:font/woff2;base64,QUFBQQ=='
const OK = { ok: true, data: B64 }
const FAILED = { ok: false, data: null, fromCache: false }

const required = (family) => new Set([[family, '400', 'normal', 100].join(FONT_KEY_SEP)])
const usedCodepoints = new Set(Array.from('Hello', (ch) => ch.codePointAt(0)))
const fetches = () => snapFetch.mock.calls.filter(([u]) => u === FILE).length

let now = 0

beforeEach(() => {
  cache.resource.clear()
  snapFetch.mockReset()
  now = 1_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
})

afterEach(() => {
  vi.restoreAllMocks()
  document.querySelectorAll('[data-failed-file-test]').forEach((el) => el.remove())
})

function stylesheetFace(family) {
  const style = document.createElement('style')
  style.setAttribute('data-failed-file-test', '')
  style.textContent = `@font-face { font-family: "${family}"; font-weight: 400; src: url("${FILE}") format("woff2"); }`
  document.head.appendChild(style)
  return { required: required(family), usedCodepoints }
}

describe('a font file that failed is asked for again by the next capture', () => {
  it('stylesheet face: the same text embeds the file once it loads', async () => {
    const args = stylesheetFace('FailedThenLoaded')
    snapFetch.mockResolvedValueOnce(FAILED).mockResolvedValue(OK)

    const first = await embedCustomFonts(args)
    const second = await embedCustomFonts(args)

    // The face stays, with its url() as written.
    expect(first).toContain('FailedThenLoaded')
    expect(first).toContain(FILE)
    expect(first).not.toContain(B64)
    expect(second).toContain(B64)
    expect(second).not.toContain(FILE)
  })

  it('localFonts face: left out while the file fails, embedded once it loads', async () => {
    const args = {
      required: required('FailedLocal'),
      usedCodepoints,
      localFonts: [{ family: 'FailedLocal', src: FILE, weight: '400', style: 'normal' }],
    }
    snapFetch.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(OK)

    expect(await embedCustomFonts(args)).toBe('')
    expect(await embedCustomFonts(args)).toBe(`@font-face{font-family:'FailedLocal';src:url(${B64});font-style:normal;font-weight:400;font-stretch:100%;}`)
  })
})

describe('a font file that keeps failing is left alone for a while', () => {
  it('waits 16 s, 32 s, then 60 s between attempts', async () => {
    const args = stylesheetFace('FailedForGood')
    snapFetch.mockResolvedValue(FAILED)
    const capture = async (afterSeconds) => { now += afterSeconds * 1000; await embedCustomFonts(args) }

    await capture(0)
    expect(fetches()).toBe(1)
    // One failure: asked again at once (the real snapFetch holds its own error for 8 s).
    await capture(0)
    expect(fetches()).toBe(2)

    await capture(15)
    expect(fetches()).toBe(2)
    await capture(2)
    expect(fetches()).toBe(3)

    await capture(31)
    expect(fetches()).toBe(3)
    await capture(2)
    expect(fetches()).toBe(4)

    await capture(59)
    expect(fetches()).toBe(4)
    await capture(2)
    expect(fetches()).toBe(5)

    await capture(59)
    expect(fetches()).toBe(5)
    await capture(2)
    expect(fetches()).toBe(6)
  })

  it('does not count an answer from the error memo of snapFetch as an attempt', async () => {
    const args = stylesheetFace('FailedFromMemo')
    snapFetch.mockResolvedValueOnce(FAILED).mockResolvedValue({ ...FAILED, fromCache: true })

    for (let i = 0; i < 6; i++) await embedCustomFonts(args)

    expect(fetches()).toBe(6)
  })

  it('starts over after the file loads', async () => {
    const args = stylesheetFace('FailedAndBack')
    snapFetch.mockResolvedValueOnce(FAILED).mockResolvedValueOnce(FAILED).mockResolvedValueOnce(OK)
    await embedCustomFonts(args)
    await embedCustomFonts(args)
    now += 17_000
    expect(await embedCustomFonts(args)).toContain(B64)

    // The file is evicted and fails once more: that is a first failure again.
    cache.resource.delete(FILE)
    snapFetch.mockResolvedValue(FAILED)
    await embedCustomFonts(args)
    await embedCustomFonts(args)

    expect(fetches()).toBe(5)
  })
})
