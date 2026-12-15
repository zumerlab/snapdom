// Native controls that no engine paints inside a foreignObject (imported from
// @frostin/snapdom, element-mirror). Measured on v3 before the change: a Firefox and a WebKit
// capture of a slider carried 0 pixels of its accent colour, a WebKit colour well painted its
// hex value as text, and a date field kept its machine value.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { deepClone } from '../src/core/clone.js'
import { createRangeReplacement, createCheckboxRadioReplacement } from '../src/utils/clone.helpers.js'
import { isFirefox, isSafari } from '../src/utils/browser.js'
import { snapdom } from '../src/index.js'

const session = () => ({
  styleMap: new Map(), styleCache: new WeakMap(), nodeMap: new Map(),
})

let mounted
afterEach(() => { mounted?.remove(); mounted = null })

function mount(html) {
  mounted = document.createElement('div')
  mounted.style.cssText = 'background:white;padding:8px;width:240px'
  mounted.innerHTML = html
  document.body.appendChild(mounted)
  return mounted.firstElementChild
}

/** The replacement's own SVG geometry, as numbers. */
function thumbOf(el) {
  const circle = el.querySelector('circle')
  return { cx: parseFloat(circle.getAttribute('cx')), fill: circle.getAttribute('fill') }
}

/** The fill of the run up to the value: the second rect, over the track. */
const runOf = (el) => el.querySelectorAll('rect')[1].getAttribute('fill')
const FIREFOX_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:160.0) Gecko/20100101 Firefox/160.0'
const SAFARI_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'

it.each(['checkbox', 'radio', 'range'])('restores the %s box without redrawing the glyph', type => {
  const input = mount(`<input type="${type}" checked style="width:120px;height:20px">`)
  const { el, applyVisual } = type === 'range' ? createRangeReplacement(input) : createCheckboxRadioReplacement(input)
  const glyph = el.querySelector('svg').firstElementChild
  const width = el.style.width
  el.style.width = '0px'
  applyVisual()
  expect(el.style.width).toBe(width)
  expect(el.style.getPropertyPriority('width')).toBe('important')
  expect(el.querySelector('svg').firstElementChild).toBe(glyph)
})

describe('createRangeReplacement', () => {
  it('places the thumb by value, between min and max', () => {
    const at = (value) => {
      const input = mount(`<input type="range" min="0" max="100" value="${value}" style="width:100px">`)
      const { el } = createRangeReplacement(input)
      const cx = thumbOf(el).cx
      mounted.remove(); mounted = null
      return cx
    }
    const low = at(0), mid = at(50), high = at(100)
    expect(low).toBeLessThan(mid)
    expect(mid).toBeLessThan(high)
    // The thumb stays inside the control at either extreme, as the native one does.
    expect(low).toBeGreaterThan(0)
    expect(high).toBeLessThan(100)
  })

  it('honours a non-zero min and a non-default max', () => {
    const input = mount('<input type="range" min="10" max="20" value="15" style="width:100px">')
    const { el } = createRangeReplacement(input)
    const { cx } = thumbOf(el)
    // Halfway: the thumb centre sits at the middle of its travel.
    expect(cx).toBeGreaterThan(40)
    expect(cx).toBeLessThan(60)
  })

  it('paints the authored accent colour, and never the `auto` keyword', () => {
    const input = mount('<input type="range" value="70" style="accent-color:rgb(255,0,102)">')
    const { el } = createRangeReplacement(input)
    expect(runOf(el)).toBe('rgb(255, 0, 102)')

    const plain = mount('<input type="range" value="70">')
    const { el: plainEl } = createRangeReplacement(plain)
    for (const fill of [runOf(plainEl), thumbOf(plainEl).fill]) {
      expect(fill).not.toBe('auto')
      expect(CSS.supports('color', fill)).toBe(true)
    }
  })

  // The two engines that take the drawn slider. Firefox's thumb is grey inside a white rim,
  // whatever the accent.
  it('draws the thumb grey in Firefox and in the accent in WebKit', () => {
    const input = mount('<input type="range" value="70" style="accent-color:rgb(255,0,102)">')
    const ua = vi.spyOn(navigator, 'userAgent', 'get')
    try {
      ua.mockReturnValue(FIREFOX_UA)
      const firefox = createRangeReplacement(input).el
      expect(runOf(firefox)).toBe('rgb(255, 0, 102)')
      expect(thumbOf(firefox).fill).toBe('#676774')
      expect(firefox.querySelector('circle').getAttribute('stroke')).toBe('white')

      ua.mockReturnValue(SAFARI_UA)
      const webkit = createRangeReplacement(input).el
      expect(thumbOf(webkit).fill).toBe('rgb(255, 0, 102)')
      expect(webkit.querySelector('circle').hasAttribute('stroke')).toBe(false)
    } finally {
      ua.mockRestore()
    }
  })

  // #560: the filled run of an `auto` slider takes the accent a checked box takes.
  const systemAccent = CSS.supports('color', 'AccentColor') && CSS.supports('color', 'AccentColorText')
  it.runIf(systemAccent)('fills the run of an `auto` slider with the system accent', () => {
    const input = mount('<input type="range" value="70">')
    const ua = vi.spyOn(navigator, 'userAgent', 'get')
    try {
      for (const engine of [FIREFOX_UA, SAFARI_UA]) {
        ua.mockReturnValue(engine)
        expect(runOf(createRangeReplacement(input).el)).toBe('AccentColor')
      }
    } finally {
      ua.mockRestore()
    }
  })

  it('dims a disabled slider and keeps the control box', () => {
    const input = mount('<input type="range" value="50" disabled style="width:120px;height:20px">')
    const { el } = createRangeReplacement(input)
    expect(el.querySelector('svg').getAttribute('opacity')).toBe('0.5')
    expect(el.style.getPropertyValue('width')).toBe('120px')
    expect(el.style.getPropertyPriority('width')).toBe('important')
  })
})

describe('control clones per engine', () => {
  const replacesRange = isFirefox() || isSafari()

  it('clones a range as a replacement only where the engine needs it', async () => {
    const input = mount('<input type="range" value="70">')
    const clone = await deepClone(input, session(), {})
    if (replacesRange) {
      expect(clone.getAttribute('data-snapdom-input-replacement')).toBe('range')
      expect(clone.querySelector('circle')).not.toBeNull()
    } else {
      expect(clone.tagName).toBe('INPUT')
      expect(clone.getAttribute('type')).toBe('range')
    }
  })

  it('clones a colour well as a swatch on WebKit, untouched elsewhere', async () => {
    const input = mount('<input type="color" value="#ff0066">')
    const clone = await deepClone(input, session(), {})
    if (isSafari()) {
      // WebKit normalizes the inline hex to rgb() when reading it back.
      expect(clone.style.getPropertyValue('background-color').replace(/\s/g, ''))
        .toMatch(/^(#ff0066|rgb\(255,0,102\))$/)
      expect(clone.style.getPropertyValue('-webkit-text-fill-color')).toBe('transparent')
      expect(clone.hasAttribute('value')).toBe(false)
    } else {
      expect(clone.getAttribute('value')).toBe('#ff0066')
    }
  })

  it('clones a date field as its formatted text where the engine paints none', async () => {
    const input = mount('<input type="date" value="2026-08-29">')
    const clone = await deepClone(input, session(), {})
    if (isFirefox() || isSafari()) {
      expect(clone.getAttribute('type')).toBe('text')
      // Locale-formatted, so no assertion on the separator order — but never the raw value.
      expect(clone.getAttribute('value')).not.toBe('2026-08-29')
      expect(clone.getAttribute('value')).toMatch(/2026/)
    } else {
      expect(clone.getAttribute('type')).toBe('date')
      expect(clone.getAttribute('value')).toBe('2026-08-29')
    }
  })

  it('carries a time field through the same path', async () => {
    const input = mount('<input type="time" value="14:30">')
    const clone = await deepClone(input, session(), {})
    if (isFirefox() || isSafari()) {
      expect(clone.getAttribute('type')).toBe('text')
      expect(clone.getAttribute('value')).toBe('14:30')
    } else {
      expect(clone.getAttribute('type')).toBe('time')
    }
  })
})

describe('the raster carries the control', () => {
  const accentHits = (canvas, [r, g, b]) => {
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
    let hits = 0
    for (let i = 0; i < data.length; i += 4) {
      if (Math.abs(data[i] - r) < 40 && Math.abs(data[i + 1] - g) < 40 && Math.abs(data[i + 2] - b) < 40) hits++
    }
    return hits
  }

  it('paints the slider accent on every engine', async () => {
    mount('<input type="range" min="0" max="100" value="70" style="accent-color:rgb(255,0,102);width:180px">')
    const canvas = await snapdom.toCanvas(mounted, { dpr: 1, embedFonts: false })
    expect(accentHits(canvas, [255, 0, 102])).toBeGreaterThan(100)
  })

  // Chromium clones the slider natively, so an author-styled thumb lives only in the
  // ::-webkit-slider-* rules the capture carries over (#502's mechanism). Measured before the
  // rules were collected: 0 thumb pixels. Firefox and WebKit paint the replacement above.
  it.skipIf(isFirefox() || isSafari())('paints an author-styled slider thumb', async () => {
    // In <head>, outside the capture: a <style> inside the subtree is cloned with it and would
    // pass this test on its own.
    const style = document.createElement('style')
    style.textContent = `
      .ns-r{appearance:none;-webkit-appearance:none;display:block;width:180px;height:20px;margin:0;background:rgb(59,130,246)}
      .ns-r::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:20px;height:20px;border:0;background:rgb(255,0,102)}`
    document.head.appendChild(style)
    try {
      mount('<input class="ns-r" type="range" min="0" max="100" value="50">')
      const canvas = await snapdom.toCanvas(mounted, { dpr: 1, embedFonts: false })
      expect(accentHits(canvas, [255, 0, 102])).toBeGreaterThan(200)
    } finally {
      style.remove()
    }
  })

  // #560: `accent-color: auto` is drawn with the AccentColor keyword, so the keyword has to
  // resolve inside the capture to what the page resolves it to. An indeterminate box takes the
  // drawn control on every engine, a checked one on Firefox only.
  const systemAccent = CSS.supports('color', 'AccentColor')
  // Probed inside the capture root: a system colour resolves in its element's colour scheme.
  const systemAccentRgb = () => {
    const probe = document.createElement('div')
    probe.style.color = 'AccentColor'
    mounted.appendChild(probe)
    const rgb = getComputedStyle(probe).color.match(/[\d.]+/g).slice(0, 3).map(Number)
    probe.remove()
    return rgb
  }

  it.runIf(systemAccent)('paints an indeterminate `auto` box in the system accent', async () => {
    const input = mount('<input type="checkbox" style="width:30px;height:30px;margin:0">')
    input.indeterminate = true
    const canvas = await snapdom.toCanvas(mounted, { dpr: 1, embedFonts: false, burst: false })
    expect(accentHits(canvas, systemAccentRgb())).toBeGreaterThan(100)
  })

  it.runIf(systemAccent && isFirefox())('fills a checked `auto` box with the system accent on a dark page', async () => {
    mount('<input type="checkbox" checked style="width:30px;height:30px;margin:0">')
    mounted.style.colorScheme = 'dark'
    mounted.style.background = '#22252b'
    const canvas = await snapdom.toCanvas(mounted, { dpr: 1, embedFonts: false, burst: false })
    expect(accentHits(canvas, systemAccentRgb())).toBeGreaterThan(300)
  })

  // Chromium's own accent on a dark page, which its AccentColor is not (Chrome and Edge 157).
  // The page's colour scheme has to reach the drawn box for it.
  it.runIf(!isFirefox() && !isSafari())('paints an indeterminate `auto` box in Chromium\'s lighter blue on a dark page', async () => {
    const input = mount('<input type="checkbox" style="width:30px;height:30px;margin:0">')
    input.indeterminate = true
    mounted.style.colorScheme = 'dark'
    mounted.style.background = '#22252b'
    const canvas = await snapdom.toCanvas(mounted, { dpr: 1, embedFonts: false, burst: false })
    expect(accentHits(canvas, [0x99, 0xc8, 0xff])).toBeGreaterThan(300)
  })

  it('paints the colour well on every engine', async () => {
    mount('<input type="color" value="#ff0066">')
    const canvas = await snapdom.toCanvas(mounted, { dpr: 1, embedFonts: false })
    expect(accentHits(canvas, [255, 0, 102])).toBeGreaterThan(100)
  })
})
