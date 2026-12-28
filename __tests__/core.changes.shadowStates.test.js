// States inside an open shadow root that nothing outside it hears about: focus moving between
// two of its controls and a checkbox's `change` stop at the boundary, and the rules of its
// sheets are not in the document scan. The recapture kept the colours from before (found
// beside #633; stale since at least 3.11.0). Each capture is asked with the memo and without it.
import { describe, it, expect, afterEach, beforeAll } from 'vitest'
import { userEvent } from 'vitest/browser'
import { noteCaptured } from '../src/core/changes.js'
import { mount, unmount, paint, RED, BLUE } from './helpers/paint.js'

// A document is scanned once its captures can pay for it, and an unscanned one drops every
// snapshot on every change.
beforeAll(() => noteCaptured(document, 1e6))
afterEach(unmount)

const RED_BG = '{background:rgb(255,0,0)}'
const HINT = '<section><div class="hint"></div></section>'
/** `<div><x-a></x-a></div>` with `css` and `html` in the open root of x-a. `.hint` is blue at 20,20. */
function scene(css, html, light = '') {
  const host = mount(`<div><x-a>${light}</x-a></div>`)
  const root = host.querySelector('x-a').attachShadow({ mode: 'open' })
  root.innerHTML = `<style>button,input{display:block}.hint{width:40px;height:40px;background:rgb(0,0,255)}${css}</style>${html}`
  return { host, el: host.firstElementChild, root, $: (sel) => root.querySelector(sel) }
}

describe.each([['memo', undefined], ['no memo', false]])('a state inside a shadow root (%s)', (_, burst) => {
  const at = async (el) => (await paint(el, { burst })).at(20, 20)
  /** Two captures first: the page's snapshots and the memo have to be warm. */
  const warm = async (el) => { await at(el); expect(await at(el)).toEqual(BLUE) }

  it('focus that arrives in another branch, and leaves', async () => {
    const { el, $ } = scene(`.fw:focus-within .hint${RED_BG}`, `<div class="fw">${HINT}<p><button>go</button></p></div>`)
    await warm(el)
    $('button').focus()
    expect(await at(el)).toEqual(RED)
    $('button').blur()
    expect(await at(el)).toEqual(BLUE)
  })

  it('focus that was there at the first capture of the root', async () => {
    const { el, $ } = scene(`.fw:focus-within .hint${RED_BG}`, `<div class="fw">${HINT}<p><button>go</button></p></div>`)
    $('button').focus()
    expect(await at(el)).toEqual(RED)
    $('button').blur()
    expect(await at(el)).toEqual(BLUE)
  })

  it('focus that moves between two controls of the root', async () => {
    const { el, $ } = scene(`.hint{outline:none}.hint:focus${RED_BG}`, '<div class="hint" tabindex="0"></div><p><button>go</button></p>')
    $('button').focus()
    await warm(el)
    $('.hint').focus()
    expect(await at(el)).toEqual(RED)
    $('button').focus()
    expect(await at(el)).toEqual(BLUE)
  })

  it('focus on a light control the root slots, and on one in a nested root', async () => {
    const { el, $, host } = scene(`.fw:focus-within .hint${RED_BG}`, `<div class="fw">${HINT}<p><slot></slot><x-b></x-b></p></div>`, '<button>light</button>')
    const nested = $('x-b').attachShadow({ mode: 'open' })
    nested.innerHTML = '<button>nested</button>'
    await warm(el)
    host.querySelector('button').focus()
    expect(await at(el)).toEqual(RED)
    host.querySelector('button').blur()
    expect(await at(el)).toEqual(BLUE)
    nested.querySelector('button').focus()
    expect(await at(el)).toEqual(RED)
  })

  it('focus that restyles what the root slots', async () => {
    const { el, $ } = scene(`::slotted(i){display:block;width:40px;height:40px;background:rgb(0,0,255)}.fw:focus-within ::slotted(i)${RED_BG}`,
      '<div class="fw"><slot></slot><p><button>go</button></p></div>', '<i></i>')
    await warm(el)
    $('button').focus()
    expect(await at(el)).toEqual(RED)
  })

  it('focus, with the capture rooted inside the shadow tree', async () => {
    const { $ } = scene(`.fw:focus-within .hint${RED_BG}`, `<div class="fw">${HINT}<p><button>go</button></p></div>`)
    await warm($('section'))
    $('button').focus()
    expect(await at($('section'))).toEqual(RED)
  })

  it('focus, for each of two captures that hold the root', async () => {
    const { host, el, $ } = scene(`.fw:focus-within .hint${RED_BG}`, `<div class="fw">${HINT}<p><button class="a">a</button></p></div><button class="b">b</button>`)
    $('.b').focus()
    await warm(el)
    await warm(host)
    $('.a').focus()
    expect(await at(el)).toEqual(RED)
    expect(await at(host)).toEqual(RED)
  })

  // A sibling rule: WebKit does not repaint `:has(:checked)` in a shadow root on the live page.
  it('a checkbox, clicked and written by script', async () => {
    const { el, $ } = scene(`.row{position:relative;height:40px}.hint{position:absolute;top:0;left:0}input:checked + .hint${RED_BG}`,
      '<div class="row"><input type="checkbox"><div class="hint"></div></div>')
    await warm(el)
    $('input').click()
    expect(await at(el)).toEqual(RED)
    $('input').checked = false
    expect(await at(el)).toEqual(BLUE)
  })
})

// Last in the file: the pointer stays where these leave it, and a root that mounts under it
// changes state on its own, which hid a missing first sample from the tests above.
describe.each([['memo', undefined], ['no memo', false]])('the pointer inside a shadow root (%s)', (_, burst) => {
  const at = async (el) => (await paint(el, { burst })).at(20, 20)

  it('moving between two of its elements', async () => {
    const { el, $ } = scene(`.one:hover .hint${RED_BG}`, `<div class="one">${HINT}<button class="a">a</button></div><button class="b">b</button>`)
    await userEvent.hover($('.b'))
    await at(el)
    expect(await at(el)).toEqual(BLUE)
    await userEvent.hover($('.a'))
    expect($('.one').matches(':hover')).toBe(true) // precondition: the real pointer moved
    expect(await at(el)).toEqual(RED)
  })

  it('over a control that takes the focus', async () => {
    const { el, $ } = scene(`.fw:focus-within .hint${RED_BG}`, `<div class="fw">${HINT}<p><button>go</button></p></div>`)
    await userEvent.hover($('button'))
    await at(el)
    expect(await at(el)).toEqual(BLUE)
    $('button').focus()
    expect(await at(el)).toEqual(RED)
  })

  // The pointer is already there and a span takes no focus, so the press changes `:active` alone.
  it('pressed during the capture', async () => {
    const { el, $ } = scene(`span{display:block}.fw:active .hint${RED_BG}`, `<div class="fw">${HINT}<p><span>press</span></p></div>`)
    await userEvent.hover($('span'))
    await at(el)
    expect(await at(el)).toEqual(BLUE)
    let held
    $('span').addEventListener('pointerdown', () => {
      held = new Promise((done) => setTimeout(async () => done([$('.fw').matches(':active'), await at(el)])))
    }, { once: true })
    await userEvent.click($('span'), { delay: 400 })
    const [active, pixel] = await held
    expect(active).toBe(true) // precondition: still down
    expect(pixel).toEqual(RED)
    expect(await at(el)).toEqual(BLUE)
  })
})
