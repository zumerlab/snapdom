/**
 * What actually ships: pack the package the way npm would, then use the tarball the way a
 * consumer would.
 *
 * The browser suite cannot see any of this. It imports `src/` directly, so it is blind to
 * two whole classes of release bug that both shipped undetected:
 *
 *   1. `dist/` is gitignored (correctly — it is a build output). Nothing rebuilt it during
 *      pack, so a publish from a clean checkout produced a tarball with a package.json
 *      pointing at four files that were not in it. It only ever worked because a stale
 *      dist/ happened to sit in the release machine's working tree.
 *   2. The subpaths had no `types` condition and the root .d.ts declared them with
 *      `declare module`, which is an augmentation of an unresolvable specifier. Consumers
 *      got TS2665/TS7016 the moment they turned `skipLibCheck` off. The repo's own type
 *      test missed it by importing the relative path with skipLibCheck on.
 *
 * So this checks the artifact, not the source: delete dist, pack (prepack must rebuild it),
 * assert every entrypoint is inside the tarball, then install it into throwaway consumer
 * projects and typecheck with `skipLibCheck: false` under both module resolution modes,
 * plus a real import smoke test. The tarball must also carry NOTHING beyond the listed
 * files: `files: ["dist/"]` ships whatever sits in dist/, stale stubs included.
 *
 * Run: node scripts/check-pack.mjs
 */

import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync, cpSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { CORE_SIBLING } from './build-plugin-dist.mjs'

const ROOT = resolve(import.meta.dirname, '..')
const args = process.argv.slice(2)
if (args.length && (args.length !== 2 || args[0] !== '--keep-artifacts' || !args[1])) {
  throw new Error('Usage: node scripts/check-pack.mjs [--keep-artifacts NEW_DIRECTORY]')
}
const keepArtifacts = args.length ? resolve(args[1]) : null
if (keepArtifacts) {
  try {
    readdirSync(keepArtifacts)
    throw new Error(`Artifact directory already exists: ${keepArtifacts}`)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}
const work = mkdtempSync(join(tmpdir(), 'snapdom-pack-'))
// Exports of the plugin packages that are not plugin factories (see the runtime probe).
const HELPERS = ['stream', 'streamTexture', 'recordCanvas', 'overlayStage', 'scoreboard', 'lowerThird', 'ticker', 'liveBadge', 'asciiFromCanvas']
// The plugin packages under packages/, with what each tarball ships beyond its manifest, README,
// LICENSE, CHANGELOG and every export with its declarations. `files` ships whatever sits in a
// listed folder, so the listing must be exactly this and nothing else.
const sources = (dir, sub) => readdirSync(join(ROOT, 'packages', dir, sub), { recursive: true })
  .filter((p) => p.endsWith('.js')).map((p) => `package/${sub}/${p}`)
const PACKAGES = {
  plugins: ['package/capture-frames.js', 'package/privacy-policy.js', 'package/redact-clone.js'],
  pdf: ['package/src/mega/README.md', 'package/dist/snapdom-pdf.mjs', ...sources('pdf', 'src')],
  vector: ['package/CONTRACT.md', 'package/index.js'],
  stream: ['package/dist/snapdom-stream.mjs', ...sources('stream', 'src')],
}
let failures = 0

const log = (...a) => console.log(...a)
const fail = (msg) => { failures++; console.error(`  ✗ ${msg}`) }
const pass = (msg) => log(`  ✓ ${msg}`)
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', stdio: 'pipe', ...opts })

// Every path package.json promises. If one of these is missing from the tarball, the
// published package is broken for whoever takes that entrypoint.
const REQUIRED = [
  'package/package.json',
  'package/README.md',
  'package/LICENSE',
  'package/dist/snapdom.js',
  'package/dist/snapdom.mjs',
  'package/types/snapdom.d.ts',
  // The agent skill, named file by file: `files: ["skills/"]` ships whatever sits in the folder.
  'package/skills/snapdom/SKILL.md',
  'package/skills/snapdom/references/options.md',
  'package/skills/snapdom/references/plugins.md',
]

try {
  log('\n1. pack from a tree with no dist/ (prepack must rebuild it)')
  rmSync(join(ROOT, 'dist'), { recursive: true, force: true })
  const packOut = run('npm', ['pack', '--pack-destination', work, '--silent'], { cwd: ROOT })
  const tgz = join(work, packOut.trim().split('\n').pop().trim())
  const listed = run('tar', ['-tzf', tgz]).split('\n').map((s) => s.trim()).filter(Boolean)

  for (const f of REQUIRED) {
    if (listed.includes(f)) pass(f)
    else fail(`MISSING from tarball: ${f}`)
  }
  const extra = listed.filter((f) => !REQUIRED.includes(f))
  if (extra.length) fail(`EXTRA files in tarball: ${extra.join(', ')}`)
  else pass('nothing in the tarball beyond those')

  log('\n2. install the tarball into a consumer project')
  const consumer = join(work, 'consumer')
  mkdirSync(join(consumer, 'node_modules', '@zumer'), { recursive: true })
  run('tar', ['-xzf', tgz, '-C', work])
  const packedPkg = JSON.parse(readFileSync(join(work, 'package', 'package.json'), 'utf8'))
  if (Object.hasOwn(packedPkg.exports || {}, './preCache')) fail('removed /preCache subpath is still exported')
  else pass('removed /preCache subpath is not exported')
  cpSync(join(work, 'package'), join(consumer, 'node_modules', '@zumer', 'snapdom'), { recursive: true })
  // The official plugins ship as four packages. Source aliases in vitest/tsconfig cannot prove
  // that their published entrypoints resolve against the packed v3 core, so each is packed too.
  const packed = await Promise.all(Object.entries(PACKAGES).map(async ([dir, shipped]) => {
    const packDir = join(work, dir)
    mkdirSync(packDir)
    const out = run('npm', ['pack', '--pack-destination', packDir, '--silent'], { cwd: join(ROOT, 'packages', dir) })
    const tgz = join(packDir, out.trim().split('\n').pop().trim())
    run('tar', ['-xzf', tgz, '-C', packDir])
    const pkg = JSON.parse(readFileSync(join(packDir, 'package', 'package.json'), 'utf8'))
    // Vector exports one built file through conditions, and its own manifest.
    const entries = Object.entries(pkg.exports).filter(([key]) => key !== './package.json')
    const required = [
      'package/package.json', 'package/README.md', 'package/LICENSE', 'package/CHANGELOG.md',
      ...entries.flatMap(([, path]) => (typeof path === 'string' ? [path, path.replace(/\.js$/, '.d.ts')] : [path.import, path.types])
        .map((p) => 'package/' + p.slice(2))),
      ...shipped,
    ]
    const listed = run('tar', ['-tzf', tgz]).split('\n').map((s) => s.trim()).filter(Boolean)
    const missing = required.filter((f) => !listed.includes(f))
    const extra = listed.filter((f) => !required.includes(f))
    if (missing.length) fail(`MISSING from ${pkg.name} tarball: ${missing.join(', ')}`)
    if (extra.length) fail(`EXTRA files in ${pkg.name} tarball: ${extra.join(', ')}`)
    if (!missing.length && !extra.length) pass(`${pkg.name}@${pkg.version}: ${listed.length} files, exactly the exports, declarations and listed sources`)
    // The file a page without a bundler or an import map loads (scripts/build-plugin-dist.mjs):
    // a bare specifier left in it does not resolve in a browser.
    const standalone = `dist/snapdom-${dir}.mjs`
    if (shipped.includes('package/' + standalone) && !missing.length) {
      const imports = []
      await build({
        entryPoints: [join(packDir, 'package', standalone)], bundle: true, write: false, logLevel: 'silent',
        plugins: [{ name: 'imports', setup: (b) => b.onResolve({ filter: /.*/ }, (a) => a.kind === 'entry-point' ? null : (imports.push(a.path), { path: a.path, external: true })) }],
      })
      if (imports.join() === CORE_SIBLING) pass(`${pkg.name}: ${standalone} imports ${CORE_SIBLING} and nothing else`)
      else fail(`${pkg.name}: ${standalone} imports ${imports.join(', ') || 'nothing'}, expected only ${CORE_SIBLING}`)
    }
    return { tgz, pkg, entries }
  }))
  // Install the actual tarballs offline: this also catches incompatible peer dependencies.
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({ name: 'consumer', version: '1.0.0', type: 'module', private: true }))
  run('npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', tgz, ...packed.map((p) => p.tgz)], { cwd: consumer })
  pass('the four plugin packages install with the packed v3 core')
  // A copied template must install outside the workspace. Relative dev dependencies
  // can pass every monorepo check while pointing at an unrelated consumer directory.
  const template = join(work, 'independent-template')
  cpSync(join(ROOT, 'packages', 'plugin-template'), template, {
    recursive: true,
    filter: (path) => !path.split(/[\\/]/).includes('node_modules'),
  })
  run('npm', ['install', '--save-dev', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', tgz], { cwd: template })
  run(process.execPath, ['--input-type=module', '-e', `
    import { snapdom } from '@zumer/snapdom'
    import { myPlugin } from './index.js'
    if (snapdom.version !== ${JSON.stringify(packedPkg.version)}) throw new Error('wrong template core')
    if (typeof myPlugin().afterClone !== 'function') throw new Error('template hook missing')
  `], { cwd: template })
  pass('standalone plugin template installs and imports with the packed v3 core')
  // The repo's own tsc, run in place — TypeScript 7 ships its compiler as a platform-specific
  // binary package, so copying node_modules/typescript alone gets you a launcher with nothing
  // to launch. Where tsc lives is irrelevant; resolution follows the consumer's tsconfig.
  const TSC = join(ROOT, 'node_modules', '.bin', 'tsc')

  const imports = packed.flatMap(({ pkg, entries }) => entries.map(([subpath], i) => ({
    id: pkg.name.slice(pkg.name.indexOf('/') + 1).replace(/\W/g, '_') + i,
    specifier: pkg.name + subpath.slice(1),
  })))
  writeFileSync(join(consumer, 'index.ts'), `
import { snapdom } from '@zumer/snapdom'
import { registerPlugins, clearPlugins, STAGES } from '@zumer/snapdom/plugins'
${imports.map(({ id, specifier }) => `import * as ${id} from '${specifier}'`).join('\n')}
${imports.map(({ id }) => `export const use_${id} = ${id}`).join('\n')}

export async function use(el: HTMLElement) {
  const res = await snapdom(el, { scale: 2, embedFonts: true })
  const img: HTMLImageElement = await res.toPng()
  snapdom.preCapture()
  registerPlugins()
  clearPlugins()
  const stages: readonly string[] = STAGES
  return { img, stages }
}
`)

  // Both resolvers, because they disagree about exactly the constructs that were broken:
  // "bundler" reads the exports map loosely, "node16" enforces it.
  const typecheck = (label) => {
    for (const moduleMode of ['node16', 'bundler']) {
      writeFileSync(join(consumer, 'package.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(consumer, 'package.json'), 'utf8')), type: 'module' }))
      writeFileSync(join(consumer, 'tsconfig.json'), JSON.stringify({
        compilerOptions: {
          target: 'ES2020',
          module: moduleMode === 'node16' ? 'node16' : 'esnext',
          moduleResolution: moduleMode,
          lib: ['ES2020', 'DOM'],
          strict: true,
          noEmit: true,
          // The whole point: the repo's own tsconfig hid TS2665 behind this being true.
          skipLibCheck: false,
          types: [],
        },
        include: ['index.ts'],
      }))
      try {
        run(TSC, ['-p', join(consumer, 'tsconfig.json')], { cwd: consumer })
        pass(`${label}: tsc moduleResolution=${moduleMode}, skipLibCheck=false`)
      } catch (e) {
        fail(`${label}: tsc moduleResolution=${moduleMode}:\n${e.stdout || e.message}`)
      }
    }
  }
  typecheck('without optional jpegxl peer')

  run(process.execPath, ['--input-type=module', '-e', `
    const plugins = await import('@zumer/snapdom-plugins')
    if ('jxl' in plugins) throw new Error('jxl must stay out of the package root')
  `], { cwd: consumer })
  pass('plugin root imports without the optional jpegxl peer')

  const jpegxlPack = run('npm', ['pack', '--pack-destination', work, '--silent'], { cwd: join(ROOT, 'node_modules', 'jpegxl') })
  const jpegxlTarball = join(work, jpegxlPack.trim().split('\n').pop().trim())
  run('npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', jpegxlTarball], { cwd: consumer })
  writeFileSync(join(consumer, 'index.ts'), readFileSync(join(consumer, 'index.ts'), 'utf8') + `
import { jxl } from '@zumer/snapdom-plugins/jxl'
import * as complete from 'jpegxl/capture-complete'
import * as exact from 'jpegxl/capture'
import * as upload from 'jpegxl/upload'
jxl()
jxl({ codec: complete, effort: 9, webgpu: false })
jxl({ module: 'jpegxl/capture', codec: exact, effort: 5 })
jxl({ module: 'jpegxl/upload', codec: upload, effort: 3 })
export async function callbacks(el: HTMLElement) {
  const result = await snapdom(el, { plugins: [jxl()] })
  const progress: number[] = []
  return result.toBlob({ format: 'jxl', onProgress: n => progress.push(n), onEncoded: async record => { if (record.exact) await Promise.resolve() } })
}
// @ts-expect-error alternate modules require their codec
jxl({ module: 'jpegxl/capture' })
// Later modules and efforts pass through
jxl({ module: 'jpegxl/capture-later', codec: complete, effort: 10, webgpu: false })
// @ts-expect-error helper workers are configured on the encoder module
jxl({ helpers: true })
`)
  typecheck('with jpegxl capture modules')

  log('\n3. resolve the entrypoints at runtime')
  const pkgDir = join(consumer, 'node_modules', '@zumer', 'snapdom')
  const checks = [
    ['import root', `import('@zumer/snapdom').then(m => { if (typeof m.snapdom !== 'function') throw new Error('snapdom missing') })`],
    ['import /plugins', `import('@zumer/snapdom/plugins').then(m => { if (typeof m.registerPlugins !== 'function') throw new Error('registerPlugins missing') })`],
    // Every subpath export must be its package barrel's own object, and every plugin factory
    // must register. The helpers (a stream, its WebGL texture and recorder, the overlay
    // templates, the ASCII converter) are not factories: they take an element or a canvas and
    // need a DOM, so they are only checked for identity. pdf and vector also export default.
    // jxl is the one subpath the barrel must NOT re-export: it imports jpegxl, an optional
    // peer, and a bundler resolves a barrel's imports whether or not the app uses them.
    ['official plugins', `(async () => {
      const HELPERS = new Set(${JSON.stringify(HELPERS)})
      const SUBPATH_ONLY = new Set(['@zumer/snapdom-plugins/jxl'])
      const { registerPlugins, clearPlugins, getGlobalPlugins } = await import('@zumer/snapdom')
      for (const [name, subpaths] of ${JSON.stringify(packed.map(({ pkg, entries }) => [pkg.name, entries.map(([key]) => key.slice(1))]))}) {
        const all = await import(name)
        const factories = new Set(Object.entries(all).filter(([key]) => !HELPERS.has(key) && key !== 'default').map(([, value]) => value))
        const registered = new Set()
        for (const subpath of subpaths) {
          const mod = await import(name + subpath)
          for (const [key, value] of Object.entries(mod)) {
            if (SUBPATH_ONLY.has(name + subpath)) {
              if (key in all) throw new Error(key + ' must stay out of the barrel of ' + name)
              if (key !== 'default') factories.add(value)
            } else if (!Object.values(all).includes(value)) throw new Error('different export for ' + key + ' in ' + name + subpath)
            if (!factories.has(value) || registered.has(value)) continue
            registered.add(value)
            const plugin = value()
            if (!plugin.name) throw new Error('unnamed official plugin ' + key)
            registerPlugins(plugin)
          }
        }
        if (getGlobalPlugins().length !== factories.size) throw new Error('plugin registration mismatch in ' + name)
        clearPlugins()
      }
    })()`],
    ['root omits removed APIs', `import('@zumer/snapdom').then(m => {
      if ('preCache' in m || 'prepare' in m) throw new Error('removed named export present')
      if ('preCache' in m.snapdom || 'prepare' in m.snapdom) throw new Error('removed snapdom method present')
    })`],
    ['reject removed /preCache', `import('@zumer/snapdom/preCache').then(
      () => { throw new Error('removed /preCache subpath resolved') },
      e => { if (!e || e.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw e }
    )`],
  ]
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({ name: 'consumer', version: '1.0.0', private: true }))
  for (const [name, src] of checks) {
    const file = join(consumer, `probe-${name.replace(/\W+/g, '-')}.cjs`)
    writeFileSync(file, src)
    try {
      run(process.execPath, [file], { cwd: consumer })
      pass(name)
    } catch (e) {
      fail(`${name}: ${(e.stderr || e.message).split('\n').find((l) => l.includes('Error')) || e.message}`)
    }
  }

  log('\n4. the browser bundle must not leak globals')
  const probe = join(consumer, 'globals.cjs')
  writeFileSync(probe, `
const vm = require('node:vm'), fs = require('node:fs')
const code = fs.readFileSync(${JSON.stringify(join(pkgDir, 'dist', 'snapdom.js'))}, 'utf8')
const win = {}
const ctx = { window: win, document: {}, navigator: {} }
ctx.self = ctx; ctx.globalThis = ctx
vm.createContext(ctx)
const before = new Set(Object.keys(ctx))
vm.runInContext(code, ctx)
const leaked = Object.keys(ctx).filter((k) => !before.has(k))
if (leaked.length) throw new Error('leaked ' + leaked.length + ' globals: ' + leaked.slice(0, 8).join(', '))
if (typeof win.snapdom !== 'function') throw new Error('window.snapdom not assigned')
if ('preCache' in win.snapdom || 'prepare' in win.snapdom) throw new Error('removed browser API present')
`)
  try {
    run(process.execPath, [probe], { cwd: consumer })
    pass('dist/snapdom.js is isolated and assigns window.snapdom')
  } catch (e) {
    fail((e.stderr || e.message).split('\n').filter((l) => l.includes('Error')).join(' '))
  }

  log(`\ntarball: ${tgz.split('/').pop()} (${listed.length} entries)`)
  // Keep the very bytes consumed above, rather than packing a second candidate afterward.
  if (!failures && keepArtifacts) {
    mkdirSync(keepArtifacts)
    for (const file of [tgz, ...packed.map((p) => p.tgz)]) cpSync(file, join(keepArtifacts, file.split('/').pop()))
    log(`validated core and plugin tarballs retained: ${keepArtifacts}`)
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}

if (failures) {
  console.error(`\n${failures} packaging check(s) failed\n`)
  process.exit(1)
}
console.log('\nAll packaging checks passed\n')
