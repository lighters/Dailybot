import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const directory = dirname(fileURLToPath(import.meta.url));
const root = resolve(directory, '../../..');
const requireFromProject = createRequire(join(root, 'package.json'));
const requireFromVite = createRequire(requireFromProject.resolve('vite'));
const { build } = requireFromVite('esbuild');
const run = promisify(execFile);
const cache = join(tmpdir(), 'dailybot-workbench-sdk-cache');
await mkdir(cache, { recursive: true });

const source = await readFile(join(directory, 'workbench-next.source.html'), 'utf8');
const match = source.match(/<script type="module">([\s\S]*?)<\/script>/);
if (!match) throw new Error('Prototype application script is missing');
const components = ['button', 'textarea', 'input', 'field', 'dialog', 'tabs'];
const entry = components.map(name => `import 'https://ui-sdk.dev/web/${name}.js';`).join('\n')
  + '\n(async () => {\n' + match[1] + '\n})();';
const pending = new Map();
const result = await build({
  stdin: { contents: entry, sourcefile: 'workbench-next.js', loader: 'js' },
  bundle: true,
  write: false,
  minify: true,
  format: 'iife',
  target: 'es2022',
  legalComments: 'inline',
  plugins: [{
    name: 'ui-sdk-cdn',
    setup(builder) {
      builder.onResolve({ filter: /^https:\/\// }, args => ({ path: args.path, namespace: 'https-url' }));
      builder.onResolve({ filter: /.*/, namespace: 'https-url' }, args => ({
        path: new URL(args.path, args.importer).href,
        namespace: 'https-url'
      }));
      builder.onLoad({ filter: /.*/, namespace: 'https-url' }, async args => {
        if (!pending.has(args.path)) {
          pending.set(args.path, (async () => {
            const name = createHash('sha256').update(args.path).digest('hex');
            const file = join(cache, `${name}.js`);
            let contents;
            try {
              contents = await readFile(file, 'utf8');
            } catch (error) {
              if (error.code !== 'ENOENT') throw error;
              const result = await run('curl', ['-fLsS', '--max-time', '30', args.path], { maxBuffer: 8000000 });
              contents = result.stdout;
              await writeFile(file, contents);
            }
            return { contents, loader: 'js' };
          })());
        }
        return pending.get(args.path);
      });
    }
  }]
});
const bundle = result.outputFiles[0].text.replaceAll('</script', '<\\/script');
const license = await readFile(join(root, 'node_modules/@ui-sdk/core/LICENSE'), 'utf8');
const notice = `<!-- ui-sdk web components: https://ui-sdk.dev/
Bundled for this prototype; application source is adjacent.
${license}
-->`;
const html = source.replace('<script type="module" src="https://ui-sdk.dev/web.js"></script>\n', '')
  .replace(match[0], () => `${notice}\n<script>\n${bundle}\n</script>`);
await writeFile(join(directory, 'workbench-next.html'), html);
console.log(JSON.stringify({ bytes: Buffer.byteLength(html), modules: pending.size }));
