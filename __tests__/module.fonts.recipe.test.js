import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { embedCustomFonts, FONT_KEY_SEP } from '../src/modules/fonts.js'
import { cache } from '../src/core/cache.js'
import { snapFetch } from '../src/modules/snapFetch.js'

vi.mock('../src/modules/snapFetch.js', () => ({ snapFetch: vi.fn() }))

// #598: the embed result was cached as text, one copy per set of characters shown, and that
// text holds every font file. What is cached now is the recipe (which faces), and the CSS is
// put together per capture from the files cached by URL.

const FILE_A = 'https://cdn.example.com/recipe-a.woff2'
const FILE_B = 'https://cdn.example.com/recipe-b.woff2'
const DATA = { [FILE_A]: 'data:font/woff2;base64,QUFBQQ==', [FILE_B]: 'data:font/woff2;base64,QkJCQg==' }

const required = (family, weight = '400') => new Set([[family, weight, 'normal', 100].join(FONT_KEY_SEP)])
const codepoints = (text) => new Set(Array.from(text, (ch) => ch.codePointAt(0)))
/** A different set of characters for every `i`. */
const text = (i) => 'Hello ' + String.fromCodePoint(0x100 + i)

function addStyle(css) {
  const style = document.createElement('style')
  style.setAttribute('data-recipe-test', '')
  style.textContent = css
  document.head.appendChild(style)
  return style
}

const recipes = () => Array.from(cache.resource.values()).filter(Array.isArray)
const cachedText = () => Array.from(cache.resource.values()).filter((v) => typeof v === 'string')
const fileFetches = (url) => snapFetch.mock.calls.filter(([u]) => u === url).length

beforeEach(() => {
  cache.resource.clear()
  snapFetch.mockReset()
  snapFetch.mockImplementation(async (url) => (DATA[url] ? { ok: true, data: DATA[url] } : { ok: false, data: null }))
})

afterEach(() => {
  document.querySelectorAll('[data-recipe-test]').forEach((el) => el.remove())
})

describe('captures of changing text keep one copy of each font file (#598)', () => {
  it('caches no @font-face text, however many sets of characters are captured', async () => {
    addStyle(`@font-face { font-family: "RecipeGrow"; font-weight: 400; src: url("${FILE_A}") format("woff2"); }`)

    for (let i = 0; i < 20; i++) {
      const css = await embedCustomFonts({ required: required('RecipeGrow'), usedCodepoints: codepoints(text(i)) })
      expect(css).toContain(DATA[FILE_A])
    }

    expect(cachedText().filter((v) => v.includes('@font-face'))).toEqual([])
    expect(cachedText()).toEqual([DATA[FILE_A]])
    expect(fileFetches(FILE_A)).toBe(1)
  })

  it('emits the same CSS from a remembered recipe as from the stylesheets', async () => {
    addStyle(`@font-face { font-family: "RecipeSame"; font-weight: 400; font-style: normal; src: url("${FILE_A}") format("woff2"); unicode-range: U+0000-00FF; }`)
    const args = { required: required('RecipeSame'), usedCodepoints: codepoints('Hello') }

    const first = await embedCustomFonts(args)
    const second = await embedCustomFonts(args)

    // WebKit serializes the range in lower case (U+0-ff).
    expect(first.replace(/U\+0-ff/i, 'U+0-FF')).toBe(`@font-face{font-family:"RecipeSame";src:url(${DATA[FILE_A]}) format("woff2");font-style:normal;font-weight:400;unicode-range:U+0-FF;}`)
    expect(second).toBe(first)
    expect(recipes()).toHaveLength(1)
  })

  it('shares one face between the recipes of different texts, inlined fonts included', async () => {
    // A stylesheet with its font inlined: every scan reads the block out as a new string.
    const inlined = 'data:font/woff2;base64,' + 'QUJD'.repeat(4000)
    addStyle(`@font-face { font-family: "RecipeInline"; font-weight: 400; src: url("${inlined}") format("woff2"); }`)

    for (let i = 0; i < 6; i++) {
      const css = await embedCustomFonts({ required: required('RecipeInline'), usedCodepoints: codepoints(text(i)) })
      expect(css).toContain(`url(${inlined})`)
    }

    const all = recipes()
    expect(all).toHaveLength(6)
    for (const recipe of all) expect(recipe[0]).toBe(all[0][0])
    // An inlined file is used as written: it is not fetched, nor stored under itself.
    expect(snapFetch).not.toHaveBeenCalled()
    expect(cachedText()).toEqual([])
  })

  it('keeps a bounded number of recipes, and never evicts the font file for them', async () => {
    addStyle(`@font-face { font-family: "RecipeCap"; font-weight: 400; src: url("${FILE_A}") format("woff2"); }`)

    // More texts than cache.resource has room for (150).
    for (let i = 0; i < 200; i++) {
      await embedCustomFonts({ required: required('RecipeCap'), usedCodepoints: codepoints(text(i)) })
    }

    expect(recipes().length).toBe(32)
    expect(cache.resource.get(FILE_A)).toBe(DATA[FILE_A])
    expect(fileFetches(FILE_A)).toBe(1)
  })

  it('drops the recipes of an older style environment', async () => {
    addStyle(`@font-face { font-family: "RecipeEpoch"; font-weight: 400; src: url("${FILE_A}") format("woff2"); }`)
    for (let i = 0; i < 5; i++) {
      await embedCustomFonts({ required: required('RecipeEpoch'), usedCodepoints: codepoints(text(i)) })
    }
    expect(recipes()).toHaveLength(5)

    // A <head> mutation moves the environment epoch, which is in every key.
    addStyle(`@font-face { font-family: "RecipeEpoch"; font-weight: 700; src: url("${FILE_B}") format("woff2"); }`)
    const css = await embedCustomFonts({ required: required('RecipeEpoch'), usedCodepoints: codepoints(text(0)) })

    expect(css).toContain(DATA[FILE_A])
    expect(recipes()).toHaveLength(1)
  })

  it('reads the stylesheets again once cache.resource is cleared or replaced', async () => {
    const style = addStyle(`@font-face { font-family: "RecipeReset"; font-weight: 400; src: url("${FILE_A}") format("woff2"); }`)
    const args = { required: required('RecipeReset'), usedCodepoints: codepoints('Hello') }
    expect(await embedCustomFonts(args)).toContain(DATA[FILE_A])

    // insertRule and a rule edit move no epoch: only the cache reset can show them.
    style.sheet.deleteRule(0)
    style.sheet.insertRule(`@font-face { font-family: "RecipeReset"; font-weight: 400; src: url("${FILE_B}") format("woff2"); }`)
    expect(await embedCustomFonts(args)).toContain(DATA[FILE_A])

    cache.resource.clear()
    expect(await embedCustomFonts(args)).toContain(DATA[FILE_B])

    style.sheet.deleteRule(0)
    style.sheet.insertRule(`@font-face { font-family: "RecipeReset"; font-weight: 400; src: url("${FILE_A}") format("woff2"); }`)
    const previous = cache.resource
    cache.resource = new Map()
    try {
      expect(await embedCustomFonts(args)).toContain(DATA[FILE_A])
    } finally {
      cache.resource = previous
    }
  })
})

describe('a face is emitted once, and two faces that differ only in their file both stay', () => {
  const count = (css, needle) => css.split(needle).length - 1

  it('one face for two rules with the same descriptors and the same file', async () => {
    const rule = `@font-face { font-family: "RecipeTwice"; font-weight: 400; src: url("${FILE_A}") format("woff2"); }`
    addStyle(rule)
    addStyle(rule)

    const css = await embedCustomFonts({ required: required('RecipeTwice'), usedCodepoints: codepoints('Hello') })

    expect(count(css, '@font-face')).toBe(1)
  })

  it('both faces for two rules with the same descriptors and different files', async () => {
    // The page draws with the later rule. Comparing the inlined text kept only the first:
    // the `;` of `data:font/woff2;base64` ended the src value before the file began.
    addStyle(`@font-face { font-family: "RecipeBoth"; font-weight: 400; src: url("${FILE_A}") format("woff2"); }`)
    addStyle(`@font-face { font-family: "RecipeBoth"; font-weight: 400; src: url("${FILE_B}") format("woff2"); }`)

    const css = await embedCustomFonts({ required: required('RecipeBoth'), usedCodepoints: codepoints('Hello') })

    expect(count(css, '@font-face')).toBe(2)
    expect(css.indexOf(DATA[FILE_A])).toBeGreaterThan(-1)
    expect(css.indexOf(DATA[FILE_B])).toBeGreaterThan(css.indexOf(DATA[FILE_A]))
  })

  it('both faces for two inlined files of the same length', async () => {
    const one = 'data:font/woff2;base64,' + 'QUJD'.repeat(1000)
    const two = 'data:font/woff2;base64,' + 'QUJE'.repeat(1000)
    addStyle(`@font-face { font-family: "RecipeData"; font-weight: 400; src: url("${one}"); }`)
    addStyle(`@font-face { font-family: "RecipeData"; font-weight: 400; src: url("${two}"); }`)
    addStyle(`@font-face { font-family: "RecipeData"; font-weight: 400; src: url("${one}"); }`)

    const css = await embedCustomFonts({ required: required('RecipeData'), usedCodepoints: codepoints('Hello') })

    expect(count(css, '@font-face')).toBe(2)
    expect(css).toContain(`url(${one})`)
    expect(css).toContain(`url(${two})`)
  })
})
