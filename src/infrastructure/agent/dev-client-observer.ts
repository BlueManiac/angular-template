type RuntimeEvent = {
  clientId: string;
  type: 'browser-error' | 'client-heartbeat' | 'console-error' | 'console-warn' | 'page-ready' | 'unhandled-rejection';
  message?: string;
  route?: string;
  stack?: string;
};

const clientHeartbeatMs = 15_000;

type ViteHot = {
  send: (event: 'agent:runtime-event', data: RuntimeEvent) => void;
  on: (event: 'vite:ws:connect' | 'vite:ws:disconnect', callback: () => void) => void;
};

type ViteImportMeta = ImportMeta & {
  hot?: ViteHot;
};

type AgentRuntimeWindow = Window & { __agentRuntimeObserverStarted?: boolean };

function report(event: Omit<RuntimeEvent, 'clientId'>, clientId: string, hot: ViteHot | undefined, hmrConnected: boolean): void {
  if (!hmrConnected) {
    return;
  }

  const runtimeEvent: RuntimeEvent = { ...event, clientId };
  hot?.send('agent:runtime-event', runtimeEvent);
}

function formatConsoleArguments(args: unknown[]): string {
  return args.map((argument) => (argument instanceof Error ? argument.stack ?? argument.message : String(argument))).join(' ');
}

export function startDevClientObserver(): void {
  if (typeof window === 'undefined') {
    return;
  }

  const agentWindow = window as AgentRuntimeWindow;
  if (agentWindow.__agentRuntimeObserverStarted) {
    return;
  }
  agentWindow.__agentRuntimeObserverStarted = true;

  const hot = (import.meta as ViteImportMeta).hot;
  let hmrConnected = true;
  hot?.on('vite:ws:disconnect', () => { hmrConnected = false; });
  hot?.on('vite:ws:connect', () => { hmrConnected = true; });

  const clientId = sessionStorage.getItem('agent-runtime-client-id') ?? crypto.randomUUID();
  const reportEvent = (event: Omit<RuntimeEvent, 'clientId'>) => report(event, clientId, hot, hmrConnected);
  sessionStorage.setItem('agent-runtime-client-id', clientId);
  const route = () => window.location.pathname;
  let currentRoute = route();
  const reportPageReady = () => {
    const nextRoute = route();
    if (nextRoute === currentRoute) {
      return;
    }

    currentRoute = nextRoute;
    reportEvent({ type: 'page-ready', route: currentRoute });
  };

  reportEvent({ type: 'page-ready', route: currentRoute });
  window.setInterval(() => reportEvent({ type: 'client-heartbeat', route: route() }), clientHeartbeatMs);

  const pushState = history.pushState.bind(history);
  history.pushState = (...args: Parameters<History['pushState']>) => {
    pushState(...args);
    reportPageReady();
  };

  const replaceState = history.replaceState.bind(history);
  history.replaceState = (...args: Parameters<History['replaceState']>) => {
    replaceState(...args);
    reportPageReady();
  };

  window.addEventListener('popstate', reportPageReady);

  window.addEventListener('error', (event) => {
    reportEvent({ type: 'browser-error', message: event.message, route: route(), ...(event.error instanceof Error ? { stack: event.error.stack } : {}) });
  });

  window.addEventListener('unhandledrejection', (event) => {
    reportEvent({
      type: 'unhandled-rejection',
      message: String(event.reason),
      route: route(),
      ...(event.reason instanceof Error ? { stack: event.reason.stack } : {}),
    });
  });

  for (const level of ['error', 'warn'] as const) {
    const original = console[level];
    console[level] = (...args: unknown[]) => {
      original(...args);
      reportEvent({ type: level === 'error' ? 'console-error' : 'console-warn', message: formatConsoleArguments(args), route: route() });
    };
  }
}