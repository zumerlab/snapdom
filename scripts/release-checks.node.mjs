import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import requireVisual from './require-visual.mjs'
import { distNeedsBuild } from './ensure-fresh-dist.mjs'
import { assertVisualBaselineMode, settleDemo } from './visual-policy.mjs'
import { loadEnv } from 'vite'
import { createServer } from 'node:http'
import { createNetworkGate } from '../vitest.network.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'snapdom-release-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const put = (path, time = 10) => {
    const file = join(root, path)
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, '')
    utimesSync(file, time, time)
  }
  return { root, put }
}

test('release requires a baseline for every eligible demo in each selected engine', t => {
  const { root, put } = fixture(t)
  put('demos/d-one.html')
  put('demos/d-two.html')
  put('demos/demo.html') // intentionally animated, shared exclusion
  const env = { REQUIRE_VISUAL: '1', BROWSER: 'all' }
  put('__snapshots__/visual/d-one.png')
  assert.throws(() => requireVisual(root, env), /visual is missing 1 baselines: d-two/)
  for (const engine of ['visual', 'visual-firefox', 'visual-webkit']) {
    for (const name of ['d-one', 'd-two']) put(`__snapshots__/${engine}/${name}.png`)
  }
  assert.doesNotThrow(() => requireVisual(root, env))
  assert.throws(() => requireVisual(root, { ...env, VITE_UPDATE_VISUAL: '1' }), /baseline updates are enabled/)
  rmSync(join(root, '__snapshots__/visual-webkit/d-two.png'))
  assert.throws(() => requireVisual(root, env), /visual-webkit is missing 1 baselines: d-two/)
  assert.doesNotThrow(() => requireVisual(root, { ...env, BROWSER: 'chromium' }))
})

test('ordinary contributor runs do not require local visual baselines', t => {
  const { root } = fixture(t)
  assert.doesNotThrow(() => requireVisual(root, {}))
  assert.throws(() => requireVisual(root, { REQUIRE_VISUAL: '1' }), /no demos/)
})

test('browser gate rejects baseline-update flags resolved from Vite env files', t => {
  const { root } = fixture(t)
  writeFileSync(join(root, '.env.test.local'), 'VITE_UPDATE_VISUAL=1\n')
  const resolved = loadEnv('test', root)
  const update = ['1', 'true', 'yes'].includes(String(resolved.VITE_UPDATE_VISUAL).toLowerCase())
  assert.equal(update, true)
  assert.throws(() => assertVisualBaselineMode(true, update), /cannot update visual baselines/)
  assert.doesNotThrow(() => assertVisualBaselineMode(false, update))
  assert.doesNotThrow(() => assertVisualBaselineMode(true, false))
})

test('freshness checks both bundles, source, build config and package version', t => {
  const { root, put } = fixture(t)
  put('src/index.js')
  put('esbuild.config.mjs')
  put('package.json')
  put('dist/snapdom.mjs', 20)
  assert.equal(distNeedsBuild(root), true, 'missing browser bundle')
  put('dist/snapdom.js', 5)
  assert.equal(distNeedsBuild(root), true, 'stale browser bundle')
  put('dist/snapdom.js', 20)
  assert.equal(distNeedsBuild(root), false)
  for (const input of ['src/index.js', 'esbuild.config.mjs', 'package.json']) {
    put(input, 30)
    assert.equal(distNeedsBuild(root), true, input)
    put(input, 10)
  }
})

test('visual readiness waits for an inline import and the font it declares', async () => {
  const style = { textContent: '@import "/late.css"', sheet: null }
  const doc = {
    styleSheets: [], fonts: [], images: [], documentElement: {}, getAnimations: () => [],
    querySelectorAll: selector => selector === 'style' ? [style] : [],
  }
  // Firefox hides the sheet. WebKit exposes it before listing it in styleSheets.
  // Once listed, it starts a font download without changing page geometry.
  const steps = [
    () => { style.sheet = { cssRules: [] } },
    () => { doc.styleSheets.push(style.sheet); doc.fonts.push({ status: 'loading' }) },
    () => { doc.fonts[0].status = 'loaded' },
  ]
  await settleDemo({ budget: 8000 }, {
    document: doc,
    setTimeout(resolve, ms) {
      if (ms <= 50) steps.shift()()
      resolve()
    },
    requestAnimationFrame(resolve) {
      assert.equal(doc.fonts[0]?.status, 'loaded')
      resolve()
    },
  })
})

// Keep real HTTP and body reads. Charge the local server's simulated transfer time
// to the probe without making CI load (or a developer's NETWORK_GATE) part of the test.
async function networkFixture(t, options = {}) {
  const env = process.env
  const local = { ...env }
  for (const key of Object.keys(local)) if (key.startsWith('NETWORK_GATE')) delete local[key]
  process.env = local
  t.after(() => { process.env = env })
  let now = 0, delay = 0, code = 200
  t.mock.method(performance, 'now', () => now)
  t.mock.method(Date, 'now', () => now)
  const body = Buffer.alloc(100 * 1024)
  const server = createServer((_req, res) => {
    now += delay
    res.writeHead(code)
    res.end(body)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const url = `http://127.0.0.1:${server.address().port}/`
  const gate = createNetworkGate({ payload: [url], warmup: url, workers: 3, ttlMs: 1, laneMs: 2000, ...options })
  async function read(ms, status = 200) {
    now++
    delay = ms
    code = status
    return (await gate.status()).mode
  }
  return { gate, read, advance: ms => { now += ms } }
}

test('network gate tightens on a confirmed mid-run slowdown, not on one slow reading', async t => {
  const { read } = await networkFixture(t)
  assert.equal(await read(0), 'parallel')
  assert.equal(await read(400), 'parallel')   // 250KB/s, above 120 under load but below 360 idle
  assert.equal(await read(1200), 'parallel')  // 83KB/s once could be a CPU spike
  assert.equal(await read(1200), 'serial')
  assert.equal(await read(0), 'serial')       // never relaxed inside the run
})

test('network gate refuses queued and new workers once the serial budget is spent', async t => {
  const { gate, read, advance } = await networkFixture(t, { laneBudgetMs: 1000 })
  assert.equal(await read(400), 'serial')
  const first = await gate.enter()
  const second = gate.enter()
  advance(500)
  assert.equal(gate.leave(first.token), true)
  const next = await second
  assert.ok(next.granted && next.token !== first.token)
  const waiting = [gate.enter(), gate.enter()]
  advance(500)
  assert.equal(gate.leave(next.token), true)
  for (const lease of await Promise.all(waiting)) {
    assert.equal(lease.granted, false)
    assert.equal(lease.token, null)
  }
  assert.equal((await gate.status()).mode, 'skip')
  assert.equal((await gate.enter()).granted, false)
})

test('network gate ignores fast error bodies and stops the queue on confirmed outage', async t => {
  const { gate, read } = await networkFixture(t)
  assert.equal(await read(400), 'serial')
  const first = await gate.enter()
  const queued = gate.enter()
  try {
    assert.equal(await read(1, 503), 'serial')
    assert.equal(await read(1, 503), 'skip')
    assert.equal((await queued).granted, false)
  } finally { gate.leave(first.token) }
})
