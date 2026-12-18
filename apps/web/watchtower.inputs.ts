import { snapshotInputs, type InputDefinition } from '@angular-template/watchtower';

export const viteInputs: InputDefinition = {
  directories: ['src', 'public'],
  files: [
    'index.html',
    'package.json',
    'tsconfig.json',
    'tsconfig.app.json',
    'vite.config.ts',
    'watchtower.inputs.ts',
  ],
  accepts: file => file.startsWith('public/') || (
    !file.endsWith('.spec.ts') && (file.startsWith('src/') || file.endsWith('.ts'))
  ),
};

export const viteInputSnapshot = (root = process.cwd()) => snapshotInputs(viteInputs, root);

export const vitestInputs: InputDefinition = {
  directories: ['src'],
  files: [
    'package.json',
    'eslint.config.mjs',
    'stylelint.config.json',
    'tsconfig.json',
    'tsconfig.app.json',
    'tsconfig.spec.json',
    'tsconfig.watchtower.json',
    'vite.config.ts',
    'vitest.config.ts',
    'vitest.browser.config.ts',
    'drizzle.config.ts',
    'watchtower.config.ts',
    'watchtower.inputs.ts',
  ],
  accepts: file => file.startsWith('src/')
    ? !file.endsWith('.browser.spec.ts')
    : /\.(?:[cm]?[jt]sx?|json)$/.test(file),
};

export const testInputSnapshot = (root = process.cwd()) => snapshotInputs(vitestInputs, root);

export const browserTestInputs: InputDefinition = {
  directories: ['src'],
  files: ['package.json', 'tsconfig.json', 'tsconfig.app.json', 'vitest.browser.config.ts', 'watchtower.inputs.ts'],
  accepts: file => !file.endsWith('.spec.ts') || file.endsWith('.browser.spec.ts'),
};

export const browserTestInputSnapshot = (root = process.cwd()) => snapshotInputs(browserTestInputs, root);
