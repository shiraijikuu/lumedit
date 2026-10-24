import fs from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import { parse, compileScript } from '@vue/compiler-sfc';
await build({ entryPoints: ['test/smoke/raw-workflow-ui.ts'], bundle: true, format: 'esm',
  outfile: 'test/smoke/raw-workflow-ui.browser.js',
  alias: { '@': path.resolve('src'), '@/core/render/lut/lutManager': path.resolve('test/smoke/lutManager.stub.ts') },
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [{ name: 'workflow-vue', setup(builder) {
    builder.onLoad({ filter: /\.vue$/ }, async args => {
      const { descriptor } = parse(await fs.readFile(args.path, 'utf8'));
      return { contents: compileScript(descriptor, { id: 'raw-workflow-ui', inlineTemplate: true }).content,
        loader: 'ts', resolveDir: path.dirname(args.path) };
    });
  } }],
});
