import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { inputMatches, snapshotInputs, type InputDefinition } from '../core/input-revisions.ts';
import { projectPath, slashPath } from '../core/paths.ts';
import type { WatchtowerPlugin } from '../core/types.ts';

function diagnosticText(diagnostic: ts.Diagnostic): string {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
  if (!diagnostic.file || diagnostic.start === undefined) return `TS${diagnostic.code}: ${message}`;
  const position = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
  return `${diagnostic.file.fileName}:${position.line + 1}:${position.character + 1} TS${diagnostic.code}: ${message}`;
}

export function typecheckPlugin(options: { inputs: InputDefinition; tsconfig: string | readonly string[] }): WatchtowerPlugin {
  const tsconfigs = options.tsconfig;
  if (tsconfigs !== undefined && typeof tsconfigs !== 'string') {
    if (tsconfigs.length === 0) throw new Error('Typecheck needs at least one TypeScript configuration');
    const projects = tsconfigs.map(tsconfig => typecheckPlugin({ ...options, tsconfig }));
    const inputs = options.inputs;
    return {
      name: 'typecheck',
      accepts: file => inputMatches(inputs, file),
      snapshot: root => snapshotInputs(inputs, root),
      async check(context) {
        const results = await Promise.all(projects.map(project => project.check(context)));
        return {
          diagnostics: results.flatMap(result => result.diagnostics),
          summary: `${projects.length} project${projects.length === 1 ? '' : 's'}`,
        };
      },
    };
  }
  const tsconfig = tsconfigs;
  const inputs = options.inputs;
  let builder: ts.SemanticDiagnosticsBuilderProgram | undefined;
  const sources = new Map<string, { signature: string; source: ts.SourceFile }>();
  return {
    name: 'typecheck',
    accepts: file => inputMatches(inputs, file),
    snapshot: root => snapshotInputs(inputs, root),
    check({ root, initial, changedFiles, inputs: snapshot }) {
      if (initial || changedFiles.some(file => file === tsconfig || /(^|\/)tsconfig[^/]*\.json$/.test(file))) {
        builder = undefined;
        sources.clear();
      }
      const configuration = slashPath(resolve(root, tsconfig));
      const loaded = ts.readConfigFile(configuration, ts.sys.readFile);
      if (loaded.error) return { status: 'degraded', diagnostics: [diagnosticText(loaded.error)] };
      const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, resolve(configuration, '..'), { noEmit: true }, configuration);
      if (parsed.errors.length > 0) return { status: 'degraded', diagnostics: parsed.errors.map(diagnosticText) };
      const host = ts.createIncrementalCompilerHost(parsed.options);
      const readSource = host.getSourceFile.bind(host);
      host.getSourceFile = (file, languageVersion, onError, shouldCreateNewSourceFile) => {
        let signature = process.platform === 'win32' ? snapshot.files.get(projectPath(root, file)) : undefined;
        if (signature === undefined || signature === 'missing') {
          try {
            const stat = statSync(file, { bigint: true });
            signature = `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
          } catch {
            sources.delete(file);
            return undefined;
          }
        }
        const cached = sources.get(file);
        if (!shouldCreateNewSourceFile && cached?.signature === signature) return cached.source;
        const source = readSource(file, languageVersion, onError, shouldCreateNewSourceFile);
        if (source) sources.set(file, { signature, source });
        return source;
      };
      builder = ts.createSemanticDiagnosticsBuilderProgram(parsed.fileNames, parsed.options, host, builder);
      return {
        summary: '1 project',
        diagnostics: [
          ...builder.getConfigFileParsingDiagnostics(),
          ...builder.getOptionsDiagnostics(),
          ...builder.getGlobalDiagnostics(),
          ...builder.getSyntacticDiagnostics(),
          ...builder.getSemanticDiagnostics(),
        ].map(diagnosticText),
      };
    },
  };
}