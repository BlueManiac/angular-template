import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

const source = ts.createSourceFile('ngtsc-compile-plugin.js', await readFile(new URL('./lib/ngtsc-compile-plugin.js', import.meta.resolve('@analogjs/vite-plugin-angular')), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);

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
      require: () => ts,
    });
    expect(errors).toEqual(['Argument of type number | undefined']);
    expect(getDiagnosticsForSourceFile).toHaveBeenCalledExactlyOnceWith(component, false, program, compiler);
  });

  it.each([true, false])('reports background program diagnostics independently of module transforms (type checking disabled: %s)', disabled => {
    const branch = findNode(node => ts.isIfStatement(node) && node.expression.getText(source) === 'ctx.watchMode && viteServer && !isTest'
      && node.getText(source).includes('collectProgramDiagnostics'));
    const collectProgramDiagnostics = vi.fn().mockReturnValue(['src/features/new/new.page.ts:1:1: Invalid template']);
    const reportCompilationError = vi.fn();
    const program = {};
    const compiler = {};
    runInNewContext(branch.getText(source), {
      ctx: { watchMode: true, options: { disableTypeChecking: disabled } }, viteServer: {}, isTest: false, ids: undefined,
      builder: { getProgram: () => program }, angularCompiler: compiler,
      collectProgramDiagnostics, reportCompilationError,
    });
    expect(collectProgramDiagnostics).toHaveBeenCalledExactlyOnceWith(program, compiler, disabled);
    expect(reportCompilationError).toHaveBeenCalledOnce();
    expect(reportCompilationError.mock.calls[0]?.[0].message).toContain('Invalid template');
  });

  it('invalidates cached config and recompiles after a watched file change', async () => {
    const invalidator = findNode(node => ts.isFunctionDeclaration(node) && node.name?.text === 'createFsWatcherCacheInvalidator');
    const invalidateFsCaches = vi.fn();
    const invalidateTsconfigCaches = vi.fn();
    const performCompilation = vi.fn().mockResolvedValue(undefined);
    const callback = runInNewContext(`${invalidator.getText(source).replace(/^export /, '')}; createFsWatcherCacheInvalidator(invalidateFsCaches, invalidateTsconfigCaches, performCompilation);`, {
      Promise,
      invalidateFsCaches, invalidateTsconfigCaches, performCompilation,
    }) as () => Promise<void>;
    await callback();
    expect(invalidateFsCaches).toHaveBeenCalledOnce();
    expect(invalidateTsconfigCaches).toHaveBeenCalledOnce();
    expect(performCompilation).toHaveBeenCalledOnce();
  });

  it('refreshes the test program when a new Angular component has no cached emit', () => {
    const refreshBranch = findNode(node => ts.isIfStatement(node) && node.expression.getText(source) === 'ctx.testWatchMode && !fileEmitter(id) && code.includes("@Component")');
    const performCompilation = vi.fn().mockResolvedValue(undefined);
    const invalidateFsCaches = vi.fn();
    const invalidateTsconfigCaches = vi.fn();
    runInNewContext(refreshBranch.getText(source), {
      ctx: { testWatchMode: true, resolvedConfig: {} },
      fileEmitter: () => undefined,
      code: '@Component({}) class NewPage {}',
      id: resolve('src/features/new/new.page.ts'),
      performCompilation,
      invalidateFsCaches,
      invalidateTsconfigCaches,
      pendingCompilation: undefined,
      environment: { config: {} },
    });
    expect(invalidateFsCaches).toHaveBeenCalledOnce();
    expect(invalidateTsconfigCaches).toHaveBeenCalledOnce();
    expect(performCompilation).toHaveBeenCalledWith({});
  });
});