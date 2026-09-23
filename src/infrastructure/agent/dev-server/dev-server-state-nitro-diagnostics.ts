import type { ServerDiagnostics } from './dev-server-state-plugin';

type RecordValue = Record<string, unknown>;

function isRecord(value: unknown): value is RecordValue {
  return Boolean(value) && typeof value === 'object';
}

function recordNitroDiagnostic(cause: unknown, diagnostics: ServerDiagnostics): void {
  if (!isRecord(cause)) {
    return;
  }

  const nestedErrors = Array.isArray(cause.errors) ? cause.errors : [];
  const errors = nestedErrors.length > 0 ? [...nestedErrors, cause] : [cause];
  for (const error of errors) {
    if (!isRecord(error)) {
      continue;
    }

    const location = isRecord(error.loc) ? error.loc : isRecord(error.location) ? error.location : undefined;
    const message = typeof error.text === 'string' ? error.text : typeof error.message === 'string' ? error.message : String(error);
    const messageLocation = message.match(/(?:^|\n)([^\n]+):(\d+):(\d+): ERROR: (.*)/);
    const file = typeof error.path === 'string'
      ? error.path
      : typeof error.id === 'string'
        ? error.id
        : typeof cause.id === 'string'
          ? cause.id
          : typeof location?.file === 'string'
            ? location.file
            : messageLocation?.[1];
    if (!file) {
      continue;
    }

    diagnostics.recordServerDiagnostic({
      source: typeof error.plugin === 'string' ? error.plugin : typeof error.pluginName === 'string' ? error.pluginName : 'nitro',
      file,
      ...(typeof location?.line === 'number' ? { line: location.line } : messageLocation?.[2] ? { line: Number(messageLocation[2]) } : {}),
      ...(typeof location?.column === 'number' ? { column: location.column } : messageLocation?.[3] ? { column: Number(messageLocation[3]) } : {}),
      message: messageLocation?.[4] ?? message,
      diagnosticCount: nestedErrors.length || 1,
    });
  }
}

export function agentDevServerNitroDiagnostics(diagnostics: ServerDiagnostics) {
  return {
    modules: [
      (nitro: unknown) => {
        if (!isRecord(nitro) || !isRecord(nitro.hooks) || typeof nitro.hooks.hook !== 'function') {
          return;
        }

        const hook = nitro.hooks.hook as (name: string, handler: (cause?: unknown) => void) => void;
        hook('dev:error', (cause) => recordNitroDiagnostic(cause, diagnostics));
        hook('compiled', diagnostics.clearServerDiagnostics);
      },
    ],
  };
}