import type { Plugin } from 'vite';
import { serviceInputRevision, watchServiceChecks } from '../../service-inputs';

type AngularCompilationRuntime = typeof globalThis & {
  __agentAngularCompilationActivity?: (pending: boolean) => void;
  __agentAngularRequestCompilation?: () => Promise<void>;
};

export function angularCompilationActivityPlugin(onActivity: (pending: boolean) => void): Plugin {
  const agentRuntime = globalThis as AngularCompilationRuntime;
  const reportActivity = (pending: boolean): void => onActivity(pending);
  let closeChecks: (() => void) | undefined;
  let validatedRevision: string | undefined;
  let pendingRevision: string | undefined;
  let compilationPending = false;
  const trackActivity = (pending: boolean): void => {
    if (pending && !compilationPending) {
      pendingRevision = serviceInputRevision('dev-server-state');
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
      closeChecks = await watchServiceChecks('dev-server-state', async () => {
        if (validatedRevision !== serviceInputRevision('dev-server-state')) {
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