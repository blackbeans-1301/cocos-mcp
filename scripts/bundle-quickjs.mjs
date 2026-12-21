// Creator imports dist without node_modules. Keep the WASM module lazy and self-contained.
import { build } from 'esbuild'
import { copyFileSync } from 'node:fs'

await build({
  stdin: {
    contents: `import variant from '@jitl/quickjs-singlefile-cjs-release-sync'
      import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'
      module.exports = () => newQuickJSWASMModuleFromVariant(variant)`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  target: 'node14.16',
  platform: 'node',
  format: 'cjs',
  outfile: 'dist/vendor/quickjs.cjs',
  minify: true,
})
copyFileSync('node_modules/@jitl/quickjs-singlefile-cjs-release-sync/LICENSE', 'dist/vendor/quickjs.LICENSE.txt')
