import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import stylelint from 'stylelint';
import { inputMatches, snapshotInputs, type InputDefinition } from '../core/input-revisions.ts';
import { projectPath } from '../core/paths.ts';
import type { WatchtowerPlugin } from '../core/types.ts';

function diagnostics(results: stylelint.LintResult[], severity: 'error' | 'warning'): string[] {
  return results.flatMap(result => [
    ...result.warnings.filter(warning => warning.severity === severity).map(warning =>
      `${projectPath(process.cwd(), result.source ?? '')}:${warning.line ?? 1}:${warning.column ?? 1} ${severity} ${warning.rule}: ${warning.text}`),
    ...(severity === 'error' ? result.invalidOptionWarnings.map(warning => warning.text) : []),
  ]);
}

export function stylelintPlugin(options: { inputs: InputDefinition; configFile: string; files: string | string[] }): WatchtowerPlugin {
  let fileResults = new Map<string, stylelint.LintResult>();
  return {
    name: 'stylelint',
    accepts: file => inputMatches(options.inputs, file),
    snapshot: root => snapshotInputs(options.inputs, root),
    async check({ root, inputs, changedFiles, initial }) {
      const full = initial || changedFiles.some(file => !file.endsWith('.css'));
      const configuration = JSON.parse(await readFile(resolve(root, options.configFile), 'utf8')) as stylelint.Config;
      const files = full ? options.files : changedFiles.filter(file => inputs.files.has(file)).map(file => resolve(root, file));
      const checked = files.length > 0 ? await stylelint.lint({ files, allowEmptyInput: true, config: configuration, configBasedir: root }) : undefined;
      const next = full ? new Map<string, stylelint.LintResult>() : new Map(fileResults);
      for (const file of changedFiles) next.delete(resolve(root, file));
      for (const result of checked?.results ?? []) {
        if (result.source) next.set(resolve(result.source), result);
      }
      fileResults = next;
      const results = [...next.values()];
      const warnings = diagnostics(results, 'warning');
      return {
        status: results.some(result => result.errored) ? 'degraded' : 'ready',
        diagnostics: diagnostics(results, 'error'),
        warnings,
        summary: `${results.length} file${results.length === 1 ? '' : 's'}${warnings.length > 0 ? `, ${warnings.length} warning${warnings.length === 1 ? '' : 's'}` : ''}`,
      };
    },
  };
}