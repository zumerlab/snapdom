// A chart or a QR code served at a fixed address: the page shows the file it holds now, and a
// capture that asks for a fresh one with `invalidate: true` must not answer with the copy an
// earlier capture fetched. Without the option the copy stands: that is what keeps a recapture
// from fetching every image of the page again.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount, unmount, paint, RED, BLUE } from './helpers/paint.js'

afterEach(() => { vi.restoreAllMocks(); unmount() })

async function png(color) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 40
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = color
  ctx.fillRect(0, 0, 40, 40)
  return new Promise((resolve) => canvas.toBlob(resolve))
}

describe('invalidate: true reads the files of the page again', () => {
  it.each([
    ['an <img>', (url) => `<img src="${url}" style="display:block;width:40px;height:40px">`],
    ['a background', (url) => `<div style="width:40px;height:40px;background:url(${url})"></div>`],
  ])('%s whose file was replaced', async (kind, html) => {
    let file = await png('rgb(255,0,0)')
    const real = window.fetch
    vi.spyOn(window, 'fetch').mockImplementation(async (url, init) => String(url?.url || url).includes('/chart-') ? new Response(file) : real(url, init))
    const host = mount(html(`/chart-${kind.length}.png`))
    expect((await paint(host)).at(20, 20)).toEqual(RED)
    file = await png('rgb(0,0,255)')
    expect((await paint(host)).at(20, 20)).toEqual(RED)
    expect((await paint(host, { invalidate: true })).at(20, 20)).toEqual(BLUE)
  })
})
