import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createFilter, normalizePath } from 'vite';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';

const source = ts.createSourceFile('angular-vite-plugin.js', await readFile(resolve('node_modules/@analogjs/vite-plugin-angular/src/lib/angular-vite-plugin.js'), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);

function findNode(predicate: (node: ts.Node) => boolean): ts.Node {
  let found: ts.Node | undefined;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (predicate(node)) found = node;
    else ts.forEachChild(node, visit);
  };
  visit(source);
  if (!found) throw new Error('Angular patch regression target is missing');
  return found;
}

function declaration(name: string): string {
  const node = findNode(node => ts.isVariableDeclaration(node) && node.name.getText(source) === name);
  return `const ${node.getText(source)};`;
}

afterEach(() => vi.useRealTimers());

describe('Angular compilation patch', () => {
  it.each(['src/**/*.ts', '/src/**/*.ts'])('normalizes %s for both discovery and add/remove matching', include => {
    const globSync = vi.fn().mockReturnValue([]);
    const findIncludes = findNode(node => ts.isFunctionDeclaration(node) && node.name?.text === 'findIncludes');
    const matches = runInNewContext(`${declaration('includeGlobs')} ${declaration('includeFilter')} ${findIncludes.getText(source)}; findIncludes(); includeFilter(file);`, {
      pluginOptions: { workspaceRoot: process.cwd(), include: [include] },
      normalizePath, resolve, createFilter, globSync,
      file: resolve('src/features/new/new.page.ts'),
    });
    expect(matches).toBe(true);
    expect(globSync).toHaveBeenCalledWith([normalizePath(resolve('src/**/*.ts'))], { dot: true, absolute: true });
  });

  it('invalidates root discovery immediately when an included file is added', async () => {
    vi.useFakeTimers();
    const invalidator = findNode(node => ts.isFunctionDeclaration(node) && node.name?.text === 'createFsWatcherCacheInvalidator');
    const invalidateFsCaches = vi.fn();
    const invalidateTsconfigCaches = vi.fn();
    const performCompilation = vi.fn().mockResolvedValue(undefined);
    const onCompilationScheduled = vi.fn();
    const callback = runInNewContext(`${invalidator.getText(source).replace(/^export /, '')}; createFsWatcherCacheInvalidator(invalidateFsCaches, invalidateTsconfigCaches, performCompilation, [include], 100, onCompilationScheduled);`, {
      createFilter, setTimeout, clearTimeout, Promise, console,
      TS_EXT_REGEX: /\.[cm]?ts$/,
      EXCLUDED_TS_EXT_REGEX: /\.d\.[cm]?ts$/,
      COMPONENT_RESOURCE_EXT_REGEX: /\.(html|css)$/,
      invalidateFsCaches, invalidateTsconfigCaches, performCompilation, onCompilationScheduled,
      include: normalizePath(resolve('src/**/*.ts')),
    }) as (file: string) => void;
    callback(resolve('src/features/new/new.page.ts'));
    expect(invalidateFsCaches).toHaveBeenCalledOnce();
    expect(invalidateTsconfigCaches).toHaveBeenCalledOnce();
    expect(onCompilationScheduled).toHaveBeenCalledWith(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(performCompilation).toHaveBeenCalledOnce();
    expect(onCompilationScheduled).toHaveBeenLastCalledWith(false);
  });

  it.each([true, false])('refreshes missing emit before collecting a new file (include match: %s)', included => {
    const handler = findNode(node => ts.isMethodDeclaration(node) && node.name.getText(source) === 'handler' && node.getText(source).includes('fileTransformMap.set')) as ts.MethodDeclaration;
    const testBranch = handler.body?.statements.find(statement => ts.isIfStatement(statement) && statement.expression.getText(source) === 'isTest');
    if (!testBranch) throw new Error('Angular test transform branch is missing');
    const performCompilation = vi.fn().mockResolvedValue(undefined);
    const getModuleById = vi.fn();
    runInNewContext(testBranch.getText(source), {
      isTest: true, isVitestVscode: false, testWatchMode: true,
      fileEmitter: () => undefined,
      includeFilter: () => included,
      ANGULAR_DECORATOR_CALL_RE: /@Component/,
      code: '@Component({}) class NewPage {}', id: resolve('src/features/new/new.page.ts'),
      resolvedConfig: {}, performCompilation, viteServer: { moduleGraph: { getModuleById } },
    });
    expect(performCompilation).toHaveBeenCalledWith({}, undefined, true);
    expect(getModuleById).not.toHaveBeenCalled();
  });
});