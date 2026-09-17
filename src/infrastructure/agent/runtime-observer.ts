type RuntimeEvent = {
  type: 'browser-error' | 'unhandled-rejection' | 'hmr';
  message?: string;
  file?: string;
  status?: 'updated';
};

type ViteImportMeta = ImportMeta & {
  env?: { DEV?: boolean };
  hot?: {
    on: (event: string, callback: (payload: { updates: Array<{ path: string }> }) => void) => void;
  };
};

function report(event: RuntimeEvent): void {
  console.info('[agent-event]', JSON.stringify(event));
}

export function startRuntimeObserver(): void {
  const viteMeta = import.meta as ViteImportMeta;

  if (!viteMeta.env?.DEV || typeof window === 'undefined') {
    return;
  }

  window.addEventListener('error', (event) => {
    report({ type: 'browser-error', message: event.message });
  });

  window.addEventListener('unhandledrejection', (event) => {
    report({ type: 'unhandled-rejection', message: String(event.reason) });
  });

  viteMeta.hot?.on('vite:afterUpdate', (payload) => {
    for (const update of payload.updates) {
      report({ type: 'hmr', file: update.path, status: 'updated' });
    }
  });
}