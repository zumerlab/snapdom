// Asks where a colour painted. The payload carries the class CSS, so a string in it proves
// nothing about what renders.
import { snapdom } from '../../src/index.js'

const mounted = []

/** A 400px wide block with `html` in it, removed by `unmount`. */
export function mount(html, style = '') {
  const host = document.createElement('div')
  host.style.cssText = `width:400px;${style}`
  host.innerHTML = html
  document.body.append(host)
  mounted.push(host)
  return host
}

export function unmount() {
  while (mounted.length) mounted.pop().remove()
}

/** The pixels of one capture at 1x, never served from the memo unless `options` asks. */
export async function paint(el, options) {
  const canvas = await snapdom.toCanvas(el, { dpr: 1, burst: false, ...options })
  const { data, width, height } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
  const at = (x, y) => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)]
  /** [left, top, right, bottom] of the pixels `test` takes, or null when none does. */
  const box = (test) => {
    let l = Infinity, t = Infinity, r = -1, b = -1
    for (let i = 0; i < data.length; i += 4) {
      if (!test(data[i], data[i + 1], data[i + 2], data[i + 3])) continue
      const x = (i / 4) % width, y = Math.floor(i / 4 / width)
      l = Math.min(l, x); t = Math.min(t, y); r = Math.max(r, x + 1); b = Math.max(b, y + 1)
    }
    return r < 0 ? null : [l, t, r, b]
  }
  return { width, height, at, box }
}

export const isRed = (r, g, b, a) => a > 200 && r > 200 && g < 60 && b < 60
export const RED = [255, 0, 0, 255]
export const BLUE = [0, 0, 255, 255]

/** The capture's SVG as text. */
export const svgText = async (el, options) =>
  decodeURIComponent((await snapdom(el, { dpr: 1, burst: false, ...options })).url)

/** What the capture wrote for each ::before and ::after, in order. */
export const pseudoTexts = async (el, options) =>
  [...(await svgText(el, options)).matchAll(/data-snapdom-pseudo[^>]*>([^<]*)</g)].map((m) => m[1])
