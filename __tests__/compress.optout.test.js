// `compress: false` is a public option (#599): a capture drawn back over the live page has to
// show the image's own pixels, and a copy redrawn at the displayed size and re-encoded does not.
import { afterEach, describe, expect, it } from 'vitest'
import { snapdom } from '../src/index.js'

const OPTS = { dpr: 1, scale: 1, embedFonts: false, cache: 'disabled' }
let host
const urls = []

afterEach(() => { host?.remove(); for (const u of urls.splice(0)) URL.revokeObjectURL(u) })

/** A 1280x720 JPEG of noise, shown in a 432x513 box with object-fit: cover, as in the issue. */
async function mount() {
  const c = document.createElement('canvas')
  c.width = 1280; c.height = 720
  const x = c.getContext('2d')
  const noise = x.createImageData(1280, 720)
  let seed = 7
  for (let i = 0; i < noise.data.length; i++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; noise.data[i] = i % 4 === 3 ? 255 : seed >> 16 & 255 }
  x.putImageData(noise, 0, 0)
  const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', 0.9))
  const url = URL.createObjectURL(blob)
  urls.push(url)
  host = document.createElement('div')
  host.style.cssText = 'position:absolute;left:0;top:0;width:432px;height:513px'
  host.innerHTML = `<img src="${url}" style="display:block;width:432px;height:513px;object-fit:cover">`
  document.body.appendChild(host)
  await host.firstChild.decode()
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

const embedded = async (options) => {
  const raw = decodeURIComponent(await (await snapdom(host, { ...OPTS, ...options })).toRaw())
  return raw.match(/data:image\/jpeg;base64,([A-Za-z0-9+/=]+)/)?.[1]
}

describe('compress: false', () => {
  it('embeds the source bytes of an oversized image', async () => {
    const source = await mount()
    expect(await embedded({ compress: false })).toBe(source)
  })

  it('is not served the resized copy of an earlier default capture', async () => {
    const source = await mount()
    const resized = await embedded({})
    expect(resized).toBeTruthy()
    expect(resized).not.toBe(source)
    expect(resized.length).toBeLessThan(source.length)
    expect(await embedded({ compress: false })).toBe(source)
  })
})
