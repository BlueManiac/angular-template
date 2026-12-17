import { resolve } from 'node:path';
import { ESLint } from 'eslint';
import { inputMatches, snapshotInputs, type InputDefinition } from '../core/input-revisions.ts';
import { projectPath } from '../core/paths.ts';
import type { WatchtowerPlugin } from '../core/types.ts';

function diagnostics(results: ESLint.LintResult[], severity: 1 | 2): string[] {
  return results.flatMap(result => result.messages.filter(message => message.severity === severity).map(message => {
    const location = message.line === undefined ? '' : `:${message.line}:${message.column ?? 1}`;
    const rule = message.ruleId ? ` ${message.ruleId}` : '';
    return `${projectPath(process.cwd(), result.filePath)}${location} ${severity === 2 ? 'error' : 'warning'}${rule}: ${message.message}`;
  }));
}

export function eslintPlugin({ inputs: definition }: { inputs: InputDefinition }): WatchtowerPlugin {
  let eslint: ESLint | undefined;
  let fileResults = new Map<string, ESLint.LintResult>();
  return {
    name: 'eslint',
    accepts: file => inputMatches(definition, file),
    snapshot: root => snapshotInputs(definition, root),
    async check({ root, inputs, changedFiles, initial }) {
      const full = initial || !eslint || changedFiles.some(file =>
        !definition.directories.some(directory => file.startsWith(`${directory}/`))
        || /(^|\/)(eslint\.config\.[^/]+|tsconfig[^/]*\.json|\.eslintignore)$/.test(file));
      if (full || !eslint) eslint = new ESLint({ cwd: root, warnIgnored: false });
      const files = changedFiles.filter(file => inputs.files.get(file) !== 'missing' && inputs.files.has(file));
      const checked = full ? await eslint.lintFiles(['.']) : files.length > 0 ? await eslint.lintFiles(files) : [];
      const next = full ? new Map<string, ESLint.LintResult>() : new Map(fileResults);
      for (const file of changedFiles) next.delete(resolve(root, file));
      for (const result of checked) next.set(result.filePath, result);
      fileResults = next;
      const results = [...next.values()];
      const warnings = diagnostics(results, 1);
      return {
        status: results.some(result => result.errorCount > 0) ? 'degraded' : 'ready',
        diagnostics: diagnostics(results, 2),
        warnings,
        summary: `${results.length} file${results.length === 1 ? '' : 's'}${warnings.length > 0 ? `, ${warnings.length} warning${warnings.length === 1 ? '' : 's'}` : ''}`,
      };
    },
  };
}