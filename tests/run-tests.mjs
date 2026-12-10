import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Unit fixtures import local TS/TSX modules. Resolve them from their importer so a
// sandboxed Windows user does not need directory-list permissions above the checkout.
const localSources = {
  name: 'local-test-sources',
  setup(builder) {
    builder.onResolve({ filter: /.*/ }, ({ path: specifier, resolveDir }) => {
      if (!specifier.startsWith('.')) return { path: specifier, external: true };
      const base = path.resolve(resolveDir, specifier);
      const candidates = [base, base + '.ts', base + '.tsx', base + '.js', path.join(base, 'index.ts'), path.join(base, 'index.tsx')];
      const file = candidates.find(candidate => statSync(candidate, { throwIfNoEntry: false })?.isFile());
      if (!file) throw new Error(`Cannot resolve ${specifier} from ${resolveDir}`);
      return { path: file, namespace: 'test-source' };
    });
    builder.onLoad({ filter: /.*/, namespace: 'test-source' }, ({ path: file }) => ({
      contents: readFileSync(file, 'utf8'),
      loader: path.extname(file).slice(1),
      resolveDir: path.dirname(file),
    }));
  },
};

const bundles = [
  { entry: 'tests/core.test.ts', out: `.tmp-core-${process.pid}.mjs` },
  { entry: 'tests/ui.test.tsx', out: `.tmp-ui-${process.pid}.mjs` },
];

let failed = false;

try {
  for (const item of bundles) {
    const result = await build({
      stdin: { contents: `import './${item.entry}';`, sourcefile: 'test-entry', resolveDir: process.cwd() },
      bundle: true,
      platform: 'node',
      format: 'esm',
      plugins: [localSources],
      tsconfigRaw: { compilerOptions: { jsx: 'react-jsx' } },
      outfile: item.out,
      write: false,
    });
    writeFileSync(item.out, result.outputFiles.find(file => file.path.endsWith('.mjs')).contents);
  }

  const res = spawnSync(process.execPath, ['--test', ...bundles.map((b) => b.out)], {
    stdio: 'inherit',
  });
  if (res.status !== 0) failed = true;
} finally {
  for (const item of bundles) {
    rmSync(item.out, { force: true });
  }
}

if (failed) process.exit(1);
