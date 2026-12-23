import { describe, it, expect, afterEach } from 'vitest'
import { snapdom } from '../src/index.js'
import { redactInputs } from '../packages/plugins/redact-inputs.js'

/**
 * Core is fidelity-first: it captures what the browser PAINTS. An email/tel field shows its
 * value in the clear on screen, so the capture shows it too. Core used to mask those, which
 * silently made the image disagree with the page.
 *
 * Password controls and text masked by CSS already paint obscured, so the clone can
 * replace the text and keep the secret out of the serialized SVG string.
 *
 * Everything else is opt-in through the redactInputs plugin.
 */

const mounted = []

function mount(html) {
  const host = document.createElement('div')
  host.innerHTML = html
  document.body.appendChild(host)
  mounted.push(host)
  return host.firstElementChild
}

/** The serialized SVG is the thing that leaks: it is a string callers log, upload and cache. */
function payload(res) {
  return decodeURIComponent(res.url.replace(/^data:image\/svg\+xml;charset=utf-8,/, ''))
}

afterEach(() => {
  while (mounted.length) mounted.pop().remove()
})

describe('core input handling is fidelity-first', () => {
  it('captures email and tel values verbatim', async () => {
    const el = mount(`<div>
      <input type="email" value="ada@example.com">
      <input type="tel" value="+54 11 5555 1234">
    </div>`)
    const out = payload(await snapdom(el))
    expect(out).toContain('ada@example.com')
    expect(out).toContain('+54 11 5555 1234')
  })

  it('captures cc-* and one-time-code values verbatim', async () => {
    const el = mount(`<div>
      <input autocomplete="cc-number" value="4111111111111111">
      <input autocomplete="one-time-code" value="123456">
    </div>`)
    const out = payload(await snapdom(el))
    expect(out).toContain('4111111111111111')
    expect(out).toContain('123456')
  })

  it('still masks type=password, same length, secret absent', async () => {
    const el = mount('<div><input type="password" value="hunter2"></div>')
    const out = payload(await snapdom(el))
    expect(out).not.toContain('hunter2')
    expect(out).toContain('•'.repeat('hunter2'.length))
  })

  it('masks a password even when it IS the capture root', async () => {
    const el = mount('<input type="password" value="s3cret">')
    const out = payload(await snapdom(el))
    expect(out).not.toContain('s3cret')
  })

  it.each([
    ['hidden', 'style="display:none"'],
    ['placeholder', 'data-capture="placeholder"'],
    ['outside the clip', 'style="display:block;margin-top:2000px"'],
  ])('clears both password values on a shallow copy (%s)', async (_, attrs) => {
    const el = mount(`<div>header<input type="password" value="server-secret" ${attrs}></div>`)
    const input = el.querySelector('input')
    input.value = 'typed-secret'
    const r = el.getBoundingClientRect()
    let copy
    const out = payload(await snapdom(el, {
      clip: { x: r.left + scrollX, y: r.top + scrollY, width: 120, height: 60 },
      plugins: [{ name: 'inspect', afterClone({ clone }) { copy = clone.querySelector('input') } }],
    }))
    expect(copy.value).toBe('')
    expect(copy.hasAttribute('value')).toBe(false)
    expect(out).not.toContain('secret')
    expect(input.value).toBe('typed-secret')
    expect(input.defaultValue).toBe('server-secret')
  })

  it.runIf(CSS.supports('-webkit-text-security', 'square'))('paints the same mask from a class and an inline declaration', async () => {
    const el = mount(`<section><style>.masked-code {-webkit-text-security:square}</style>
      <div class="masked-code" style="width:200px;font-size:24px">secret-code</div></section>`).lastElementChild
    const result = await snapdom(el)
    expect(payload(result)).toContain('-webkit-text-security:square')
    expect(payload(result)).not.toContain('secret-code')
    const actual = (await result.toCanvas()).toDataURL()
    el.className = ''
    el.style.setProperty('-webkit-text-security', 'square')
    expect(actual).toBe((await snapdom.toCanvas(el)).toDataURL())
    expect(el.textContent).toBe('secret-code')
  })

  it.runIf(CSS.supports('-webkit-text-security', 'disc'))('masks direct text and fields while honoring a visible child', async () => {
    const el = mount(`<section><style>.private-code {-webkit-text-security:disc}</style>
      <div><span class="private-code">secret-code<b style="-webkit-text-security:none">public</b></span>
      <input class="private-code" value="secret-input"><textarea class="private-code">secret-note</textarea></div></section>`).lastElementChild
    const out = payload(await snapdom(el))
    expect(out).not.toContain('secret-')
    expect(out).toContain('public')
    expect(out).toContain('•'.repeat('secret-code'.length))
  })

  // Ink, not the payload: without the property in the scan the PNG painted the clear text.
  it.runIf(CSS.supports('-webkit-text-security', 'disc')).each([
    ['an inline style above the root', '<div style="-webkit-text-security:disc"><p>secret-code</p></div>'],
    ['a rule, on generated text', '<style>.m{-webkit-text-security:disc}.m::after{content:"secret-code"}</style><div><p class="m"></p></div>'],
  ])('paints the mask set by %s', async (_, html) => {
    const ink = async (el) => {
      el.style.cssText = 'margin:0;width:200px;font:20px Arial'
      const canvas = await snapdom.toCanvas(el, { dpr: 1, burst: false })
      return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.filter((v, i) => i % 4 === 3).join()
    }
    const el = mount(html).parentElement.querySelector('p')
    expect(payload(await snapdom(el, { burst: false }))).not.toContain('secret-code')
    const masked = await ink(el)
    const bullets = mount('<div style="-webkit-text-security:disc"><p>aaaaaaaaaaa</p></div>').querySelector('p')
    expect(masked).toBe(await ink(bullets))
    const clear = mount('<div><p>secret-code</p></div>').querySelector('p')
    expect(masked).not.toBe(await ink(clear))
  })

  it.runIf(CSS.supports('-webkit-text-security', 'disc'))('keeps a masked number out of the markup and its length in the field', async () => {
    const el = mount('<div><input type="number" style="-webkit-text-security:disc" value="4242.5"></div>')
    const out = payload(await snapdom(el))
    expect(out).not.toContain('4242')
    expect(out).toContain('value="0000.0"')
    expect(el.querySelector('input').value).toBe('4242.5')
  })
})

describe('redactInputs plugin', () => {
  it('redacts email and tel by default, preserving length', async () => {
    const el = mount(`<div>
      <input type="email" value="ada@example.com">
      <input type="tel" value="5551234">
    </div>`)
    const out = payload(await snapdom(el, { plugins: [redactInputs()] }))
    expect(out).not.toContain('ada@example.com')
    expect(out).not.toContain('5551234')
    expect(out).toContain('•'.repeat('ada@example.com'.length))
  })

  it('redacts cc-* and one-time-code by autocomplete token', async () => {
    const el = mount(`<div>
      <input autocomplete="cc-number" value="4111111111111111">
      <input autocomplete="shipping one-time-code" value="123456">
    </div>`)
    const out = payload(await snapdom(el, { plugins: [redactInputs()] }))
    expect(out).not.toContain('4111111111111111')
    expect(out).not.toContain('123456')
  })

  it('reads the type ATTRIBUTE, so an unimplemented type is still matched', async () => {
    // el.type reflects an unknown type as 'text'; the attribute is the authoring intent.
    const el = mount('<div><input type="EMAIL" value="ada@example.com"></div>')
    const out = payload(await snapdom(el, { plugins: [redactInputs()] }))
    expect(out).not.toContain('ada@example.com')
  })

  it('redacts the capture root itself', async () => {
    const el = mount('<input type="email" value="ada@example.com">')
    const out = payload(await snapdom(el, { plugins: [redactInputs()] }))
    expect(out).not.toContain('ada@example.com')
  })

  it('redacts a textarea through selector, keeping its length', async () => {
    const el = mount('<div><textarea data-secret>line one</textarea></div>')
    const out = payload(await snapdom(el, { plugins: [redactInputs({ selector: '[data-secret]' })] }))
    expect(out).not.toContain('line one')
    expect(out).toContain('•'.repeat('line one'.length))
  })

  it('all:true redacts every field, including ones no list names', async () => {
    const el = mount('<div><input type="text" value="ordinary"><textarea>notes</textarea></div>')
    const out = payload(await snapdom(el, { plugins: [redactInputs({ all: true })] }))
    expect(out).not.toContain('ordinary')
    expect(out).not.toContain('notes')
  })

  it('honours a custom mask, including blanking outright', async () => {
    const el = mount('<div><input type="email" value="ada@example.com"></div>')
    const out = payload(await snapdom(el, { plugins: [redactInputs({ mask: () => '' })] }))
    expect(out).not.toContain('ada@example.com')
    expect(out).not.toContain('•')
  })

  it('leaves fields it was not asked to touch alone', async () => {
    const el = mount(`<div>
      <input type="email" value="ada@example.com">
      <input type="text" value="keep-me">
    </div>`)
    const out = payload(await snapdom(el, { plugins: [redactInputs()] }))
    expect(out).not.toContain('ada@example.com')
    expect(out).toContain('keep-me')
  })
})
