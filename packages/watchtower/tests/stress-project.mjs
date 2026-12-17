import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export async function createStressProject(root, packageRoot) {
  const source = file => JSON.stringify(pathToFileURL(resolve(packageRoot, file)).href);
  const executablePath = file => JSON.stringify(resolve(packageRoot, file));
  const files = {
    'package.json': JSON.stringify({ name: 'watchtower-stress-fixture', private: true, type: 'module' }),
    'tsconfig.json': JSON.stringify({
      compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', strict: true, noEmit: true, types: [], skipLibCheck: true },
      include: ['src/**/*.ts'], exclude: ['src/**/*.spec.ts'],
    }),
    'src/counter.ts': 'export const count: number = 0;\n',
    'src/consumer.ts': 'import { count } from "./counter";\nexport const next = (value = count) => value + 1;\n',
    'src/counter.spec.ts': 'import { expect, it } from "vitest";\nimport { next } from "./consumer";\nit("increments", () => { expect(next(0)).toBe(1); });\n',
    'src/unrelated.spec.ts': 'import { expect, it } from "vitest";\nit("is independent", () => { expect(2 + 2).toBe(4); });\n',
    'src/style.css': 'body { color: #fff; }\n',
    'eslint.config.mjs': `import tseslint from 'typescript-eslint';
export default [{ ignores: ['.watchtower/**', 'watchtower.config.ts', 'vitest.config.ts'] }, {
  files: ['src/**/*.ts'], languageOptions: { parser: tseslint.parser },
  rules: { 'no-debugger': 'error' },
}];
`,
    'stylelint.config.json': JSON.stringify({ rules: { 'color-no-invalid-hex': true } }),
    'inputs.ts': `import { snapshotInputs } from ${source('index.ts')};
export const inputs = { directories: ['src'], files: ['tsconfig.json'], accepts: (file: string) => /\\.(ts|css)$/.test(file) };
export const snapshot = (root = process.cwd()) => snapshotInputs(inputs, root);
`,
    'watchtower.config.ts': `import { defineConfig } from ${source('index.ts')};
import { typecheckPlugin } from ${source('plugins/typecheck.ts')};
import { eslintPlugin } from ${source('plugins/eslint.ts')};
import { stylelintPlugin } from ${source('plugins/stylelint.ts')};
import { inputs, snapshot } from './inputs.ts';
export default defineConfig({
  plugins: [
    typecheckPlugin({ tsconfig: 'tsconfig.json', inputs }),
    eslintPlugin({ inputs }),
    stylelintPlugin({ configFile: 'stylelint.config.json', files: 'src/**/*.css', inputs }),
  ],
  externalServices: [
    { name: 'vite', command: [${JSON.stringify(process.execPath)}, ${executablePath('tests/stress-vite.mjs')}], snapshot },
    { name: 'vitest', command: [${JSON.stringify(process.execPath)}, ${executablePath('node_modules/vitest/vitest.mjs')}, '--watch'], snapshot },
  ],
  debounceMs: 50,
});
`,
    'vitest.config.ts': `import { defineConfig } from 'vitest/config';
import Reporter from ${source('plugins-vitest/reporter.ts')};
import { snapshot } from './inputs.ts';
export default defineConfig({
  test: {
    environment: 'node', include: ['src/**/*.spec.ts'],
    reporters: ['default', new Reporter({ snapshot, tsconfigs: ['tsconfig.json'], incrementalFile: file => file.endsWith('.ts') })],
  },
});
`,
  };
  await mkdir(resolve(root, 'src'));
  await symlink(resolve(packageRoot, 'node_modules'), resolve(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  await Promise.all(Object.entries(files).map(([file, content]) => writeFile(resolve(root, file), content)));
}
