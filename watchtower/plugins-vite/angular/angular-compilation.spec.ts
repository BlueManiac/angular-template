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
  it('collects errors from unrequested source files without relying on emit', () => {
    const collect = findNode(node => ts.isFunctionDeclaration(node) && node.name?.text === 'collectProgramDiagnostics');
    const component = { fileName: 'src/features/new/new.page.ts', isDeclarationFile: false };
    const declarationFile = { fileName: 'node_modules/library/index.d.ts', isDeclarationFile: true };
    const typecheckShim = { fileName: 'src/features/new/new.page.ngtypecheck.ts', isDeclarationFile: false };
    const getDiagnosticsForSourceFile = vi.fn().mockReturnValue([
      { category: ts.DiagnosticCategory.Error, messageText: 'Argument of type number | undefined' },
      { category: ts.DiagnosticCategory.Warning, messageText: 'Non-blocking warning' },
    ]);
    const program = { getSourceFiles: () => [component, declarationFile, typecheckShim] };
    const compiler = {};
    const errors = runInNewContext(`${collect.getText(source).replace(/^export /, '')}; collectProgramDiagnostics(program, compiler, false);`, {
      ts, program, compiler, getDiagnosticsForSourceFile,
      formatDiagnosticWithLocation: (diagnostic: ts.Diagnostic) => diagnostic.messageText,
    });
    expect(errors).toEqual(['Argument of type number | undefined']);
    expect(getDiagnosticsForSourceFile).toHaveBeenCalledExactlyOnceWith(component, false, program, compiler);
  });

  it.each([true, false])('reports background program diagnostics independently of module transforms (type checking disabled: %s)', disabled => {
    const branch = findNode(node => ts.isIfStatement(node) && node.expression.getText(source) === 'watchMode && viteServer && !isTest'
      && node.getText(source).includes('collectProgramDiagnostics'));
    const collectProgramDiagnostics = vi.fn().mockReturnValue(['src/features/new/new.page.ts:1:1: Invalid template']);
    const reportCompilationError = vi.fn();
    const program = {};
    const compiler = {};
    runInNewContext(branch.getText(source), {
      watchMode: true, viteServer: {}, isTest: false, ids: undefined,
      emitBuilder: { getProgram: () => program }, angularCompiler: compiler,
      pluginOptions: { disableTypeChecking: disabled }, collectProgramDiagnostics, reportCompilationError,
    });
    expect(collectProgramDiagnostics).toHaveBeenCalledExactlyOnceWith(program, compiler, disabled);
    expect(reportCompilationError).toHaveBeenCalledOnce();
    expect(reportCompilationError.mock.calls[0][0].message).toContain('Invalid template');
  });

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