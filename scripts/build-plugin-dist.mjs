/**
 * Builds the file a page with no bundler and no import map loads: one minified ES module,
 * `packages/stream/dist/snapdom-stream.mjs`. `@zumer/snapdom-pdf` builds its own the same way,
 * in its repository.
 *
 * The published entry is `index.js` over `src/`, and one file there imports the core by
 * its bare name. A browser resolves a bare name only through an import map, and an inline
 * import map is a script a `script-src 'self'` policy blocks, so MediQuoBrasil/orcamento
 * (2026-11) had to rewrite that import by hand in its copy of the pdf package. Here the
 * import becomes `./snapdom.mjs`: the page copies this file next to the core's
 * `dist/snapdom.mjs` and imports both from there. The core is not bundled in, because the
 * plugin and the page must share one module instance (one plugin registry, one set of caches).
 *
 * `dist/` is gitignored, like the core's: each package's `prepack` runs this.
 * Pinned by `scripts/check-pack.mjs` (the file is in the tarball and imports nothing else).
 *
 *   node scripts/build-plugin-dist.mjs stream
 *
 * @module
 */
import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

/** The specifier the built file imports the core through. */
export const CORE_SIBLING = './snapdom.mjs'

/**
 * Build the standalone file of one plugin package.
 * @param {'stream'} dir - folder under packages/
 * @returns {Promise<string>} the file written
 */
export async function buildPluginDist(dir) {
  const here = path.join(ROOT, 'packages', dir)
  const pkg = JSON.parse(readFileSync(path.join(here, 'package.json'), 'utf8'))
  const outfile = path.join(here, 'dist', `snapdom-${dir}.mjs`)
  await build({
    entryPoints: [path.join(here, 'index.js')],
    outfile,
    bundle: true,
    format: 'esm',
    minify: true,
    legalComments: 'none',
    banner: { js: `/*\n* ${pkg.name}\n* v${pkg.version}\n* License: MIT\n* Serve next to @zumer/snapdom's dist/snapdom.mjs\n*/` },
    plugins: [{
      name: 'core-sibling',
      setup(b) {
        b.onResolve({ filter: /^@zumer\/snapdom$/ }, () => ({ path: CORE_SIBLING, external: true }))
      },
    }],
  })
  return outfile
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2]
  if (dir !== 'stream') throw new Error('usage: node scripts/build-plugin-dist.mjs stream')
  console.log(path.relative(ROOT, await buildPluginDist(dir)))
}
