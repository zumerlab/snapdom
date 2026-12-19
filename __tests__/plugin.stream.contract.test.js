import { afterEach, beforeEach, expect, it } from 'vitest'
import { snapdom } from '../src/index.js'
import { stream, streamExport, scoreboard } from '../packages/stream/index.js'
import { redactInputs } from '../packages/plugins/redact-inputs.js'

let root, card, live, sheet
const options = { dpr: 1, embedFonts: false }
const white = [255, 255, 255, 255]
const blue = [0, 0, 255, 255]

beforeEach(() => {
  root = document.createElement('div')
  root.style.cssText = 'pointer-events:none;width:200px;height:100px;background:white'
  root.innerHTML = '<div class="outer"><div class="card" style="background:red;height:30px;width:40px">A</div></div>'
  document.body.append(root)
  card = root.querySelector('.card')
})

afterEach(() => {
  live?.stop()
  root.remove()
  sheet?.remove()
})

function pixel() {
  return Array.from(live.canvas.getContext('2d').getImageData(28, 10, 1, 1).data)
}

async function start(config = {}) {
  let resolve
  const next = new Promise(done => { resolve = done })
  live = stream(root, { ...options, ...config, onFrame(frame) {
    if (frame.reason !== 'start' && frame.reason !== 'resize') resolve(frame)
  } })
  await live.ready
  return { next }
}

for (const patches of [true, false]) {
  for (const policy of ['exclude', 'data-capture', 'filter', 'redactInputs']) {
    it(`keeps a child hidden when its parent is omitted by ${policy}, patches=${patches}`, async () => {
      const config = { ...options, patches }
      if (policy === 'data-capture') card.parentElement.dataset.capture = 'exclude'
      if (policy === 'exclude') config.exclude = '.outer'
      if (policy === 'filter') config.filter = el => !el.matches('.outer')
      if (policy === 'redactInputs') config.plugins = [redactInputs({ blocks: '.outer' })]
      const { next } = await start(config)
      expect(pixel()).toEqual(white)
      card.textContent = 'B'
      await next
      expect(pixel()).toEqual(white)
    })
  }
}

it('repaints a one-for-one child replacement before the periodic keyframe', async () => {
  const { next } = await start()
  const replacement = card.cloneNode(true)
  replacement.style.background = 'blue'
  card.replaceWith(replacement)
  expect((await next).reason).not.toBe('keyframe')
  expect(pixel()).toEqual(blue)
})

it.each(['keyframe', 'refresh'])('heals a CSSOM edit on %s', async reason => {
  sheet = document.createElement('style')
  sheet.textContent = '.card { background: lime !important }'
  document.head.append(sheet)
  let done
  const next = new Promise(resolve => { done = resolve })
  live = stream(root, { ...options, onFrame: frame => { if (frame.reason === reason) done() } })
  await live.ready
  expect(pixel()).toEqual([0, 255, 0, 255])
  sheet.sheet.cssRules[0].style.setProperty('background', 'blue', 'important')
  if (reason === 'refresh') {
    live.refresh()
    live.refresh()
  }
  await next
  expect(pixel()).toEqual(blue)
}, 15000)

it('honors capture width at DPR 1', async () => {
  live = stream(root, { ...options, width: 400 })
  await live.ready
  expect(live.canvas.width).toBe(400)
})

it('does not emit a frame after stopping before ready', async () => {
  let callbacks = 0
  live = stream(root, { ...options, onFrame: () => callbacks++ })
  live.stop()
  await live.ready
  expect(callbacks).toBe(0)
})

it('scales patches with the full output and keeps a caller canvas as the live target', async () => {
  const canvas = document.createElement('canvas')
  const { next } = await start({ height: 100, scale: 3, dpr: 2, canvas })
  expect(live.canvas).toBe(canvas)
  expect([canvas.width, canvas.height]).toEqual([400, 200])
  card.style.background = 'blue'
  const frame = await next
  expect(frame.full).toBe(false)
  expect(frame.rects[0]).toMatchObject({ x: 0, y: 0, width: 80, height: 60 })
  expect(pixel()).toEqual(blue)
  expect([...canvas.getContext('2d').getImageData(81, 10, 1, 1).data]).toEqual(white)
})

it('preserves stretched dimensions after a mutation', async () => {
  const { next } = await start({ width: 320, height: 150, scale: 4 })
  card.style.background = 'blue'
  expect((await next).full).toBe(true)
  expect([live.canvas.width, live.canvas.height]).toEqual([320, 150])
  expect(pixel()).toEqual(blue)
})

it('keeps exclusion predicates and beforeExport overrides in toStream', async () => {
  const result = await snapdom(root, { ...options, exclude: el => el.matches('.outer'), plugins: [
    streamExport({ scale: 3 }),
    { name: 'resize-stream', beforeExport(_ctx, event) {
      if (event.format === 'stream') event.options.scale = 2
    } },
  ] })
  let done
  const next = new Promise(resolve => { done = resolve })
  live = await result.toStream({ scale: 1, onFrame: frame => { if (frame.reason !== 'start') done() } })
  await live.ready
  expect(live.canvas.width).toBe(400)
  card.textContent = 'B'
  await next
  expect(pixel()).toEqual(white)
})

it('stops cleanly when an in-flight full capture finishes after stop', async () => {
  let finished
  const pending = new Promise(resolve => { finished = resolve })
  let calls = 0
  live = stream(root, { ...options, patches: false, onFrame: () => calls++, plugins: [{
    name: 'stop-on-second-frame', afterRender() {
      if (calls) { live.stop(); finished() }
    },
  }] })
  await live.ready
  card.style.background = 'blue'
  await pending
  await new Promise(resolve => requestAnimationFrame(resolve))
  expect(live.stats.full).toBe(1)
  expect(calls).toBe(1)
  expect(pixel()).toEqual([255, 0, 0, 255])
})

it('rejects startup errors and reports later failures exactly once', async () => {
  const failure = new Error('capture failed')
  let fail = true
  const plugins = [{ name: 'reject-frame', beforeClone() { if (fail) throw failure } }]
  live = stream(root, { ...options, plugins })
  await expect(live.ready).rejects.toBe(failure)
  fail = false
  let report
  const reported = new Promise(resolve => { report = resolve })
  live = stream(root, { ...options, plugins, onError: report })
  await live.ready
  fail = true
  card.textContent = 'failed update'
  expect(await reported).toBe(failure)
  fail = false
  live.refresh()
  await new Promise(resolve => requestAnimationFrame(resolve))
  expect(live.stats.full).toBe(1)
})

it('rounds the scoreboard time before splitting minutes and seconds', () => {
  const score = scoreboard()
  score.clock.reset(59.99)
  expect(score.el.querySelector('.sdo-clock').textContent).toBe('01:00.0')
})

it.each(['fps', 'width', 'height', 'dpr', 'scale'])('rejects invalid %s before observing', key => {
  expect(() => stream(root, { [key]: 0 })).toThrow(key)
  expect(() => stream(root, { [key]: Infinity })).toThrow(key)
})
