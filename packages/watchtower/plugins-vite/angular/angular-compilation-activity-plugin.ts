import type { Plugin } from 'vite';
import { watchServiceChecks } from '../../core/input-revisions.ts';

type AngularCompilationRuntime = typeof globalThis & {
  __agentAngularCompilationActivity?: (pending: boolean) => void;
  __agentAngularRequestCompilation?: () => Promise<void>;
};

export function angularCompilationActivityPlugin(onActivity: (pending: boolean) => void, revision: () => string): Plugin {
  const agentRuntime = globalThis as AngularCompilationRuntime;
  const reportActivity = (pending: boolean): void => onActivity(pending);
  let closeChecks: (() => void) | undefined;
  let validatedRevision: string | undefined;
  let pendingRevision: string | undefined;
  let compilationPending = false;
  const trackActivity = (pending: boolean): void => {
    if (pending && !compilationPending) {
      pendingRevision = revision();
    } else if (!pending && compilationPending && pendingRevision) {
      validatedRevision = pendingRevision;
    }
    compilationPending = pending;
    reportActivity(pending);
  };

  return {
    name: 'agent-angular-compilation-activity',
    apply: 'serve',
    configResolved() {
      agentRuntime.__agentAngularCompilationActivity = trackActivity;
      onActivity(false);
    },
    async configureServer() {
      closeChecks = await watchServiceChecks('vite-server', async () => {
        if (validatedRevision !== revision()) {
          await agentRuntime.__agentAngularRequestCompilation?.();
        }
      });
    },
    closeBundle() {
      closeChecks?.();
      if (agentRuntime.__agentAngularCompilationActivity === trackActivity) {
        delete agentRuntime.__agentAngularCompilationActivity;
        onActivity(false);
      }
    },
  };
}