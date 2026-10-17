import type { ViteHotContext } from 'vite/types/hot.d.ts';
import type { ClientBootstrap, ClientReport } from './client-protocol.ts';

type ObserverWindow = Window & {
  __watchtowerClientObserver?: () => void;
  __watchtowerClientContext?: { sessionId: string; generation: string; navigation: number; current: boolean };
};

function formatConsoleArguments(args: unknown[]): string {
  return args.map((argument) => (argument instanceof Error ? argument.stack ?? argument.message : String(argument))).join(' ');
}

export function startDevClientObserver(bootstrap: ClientBootstrap): void {
  const hot = (import.meta as ImportMeta & { hot?: ViteHotContext }).hot;
  if (typeof window === 'undefined' || !hot) return;
  const observerWindow = window as ObserverWindow;
  const context = observerWindow.__watchtowerClientContext ??= { sessionId: crypto.randomUUID(), generation: bootstrap.generation, navigation: 0, current: true };
  if (context.generation !== bootstrap.generation) context.current = false;
  observerWindow.__watchtowerClientObserver?.();
  const sessionId = context.sessionId;
  let connected = true;
  let frame = 0;
  const route = () => `${location.pathname}${location.search}${location.hash}`.slice(0, 2048);
  let currentRoute = route();
  const send = (type: ClientReport['type'], message?: string, stack?: string) => {
    if (!connected || (!context.current && type !== 'client-heartbeat')) return;
    hot.send('watchtower:client-report', { sessionId, generation: context.generation, navigation: context.navigation, type, route: currentRoute, ...(message ? { message: message.slice(0, 8000) } : {}), ...(stack ? { stack: stack.slice(0, 32000) } : {}) });
  };
  const observed = () => {
    cancelAnimationFrame(frame);
    const expectedNavigation = context.navigation;
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (expectedNavigation === context.navigation && document.visibilityState !== 'hidden') send('page-observed');
      });
    });
  };
  const navigate = () => {
    if (route() === currentRoute) return;
    context.navigation += 1;
    currentRoute = route();
    send('navigation');
    observed();
  };
  const invalidate = () => { send('page-hidden'); context.current = false; cancelAnimationFrame(frame); };
  const disconnected = () => { connected = false; context.current = false; cancelAnimationFrame(frame); };
  const reconnected = () => { connected = true; };
  hot.on('watchtower:client-invalidate', invalidate);
  hot.on('vite:beforeUpdate', invalidate);
  hot.on('vite:beforeFullReload', invalidate);
  hot.on('vite:ws:disconnect', disconnected);
  hot.on('vite:ws:connect', reconnected);

  const originalPush = history.pushState;
  const originalReplace = history.replaceState;
  const pushState = history.pushState.bind(history);
  history.pushState = (...args: Parameters<History['pushState']>) => {
    pushState(...args);
    navigate();
  };
  const replaceState = history.replaceState.bind(history);
  history.replaceState = (...args: Parameters<History['replaceState']>) => {
    replaceState(...args);
    navigate();
  };
  const onError = (event: ErrorEvent) => send('browser-error', event.message, event.error instanceof Error ? event.error.stack : undefined);
  const onRejection = (event: PromiseRejectionEvent) => send('unhandled-rejection', String(event.reason), event.reason instanceof Error ? event.reason.stack : undefined);
  const hidden = () => send('page-hidden');
  const visibility = () => { if (document.visibilityState === 'hidden') hidden(); else observed(); };
  window.addEventListener('popstate', navigate);
  window.addEventListener('hashchange', navigate);
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  window.addEventListener('pagehide', hidden);
  window.addEventListener('pageshow', observed);
  document.addEventListener('visibilitychange', visibility);
  const originals = { error: console.error, warn: console.warn };
  for (const level of ['error', 'warn'] as const) {
    console[level] = (...args: unknown[]) => {
      originals[level](...args);
      send(level === 'error' ? 'console-error' : 'console-warn', formatConsoleArguments(args));
    };
  }
  const heartbeat = window.setInterval(() => send('client-heartbeat'), 15_000);
  observed();
  const dispose = () => {
    hidden();
    context.current = false;
    window.clearInterval(heartbeat);
    cancelAnimationFrame(frame);
    history.pushState = originalPush;
    history.replaceState = originalReplace;
    console.error = originals.error;
    console.warn = originals.warn;
    window.removeEventListener('popstate', navigate);
    window.removeEventListener('hashchange', navigate);
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
    window.removeEventListener('pagehide', hidden);
    window.removeEventListener('pageshow', observed);
    document.removeEventListener('visibilitychange', visibility);
    hot.off('watchtower:client-invalidate', invalidate);
    hot.off('vite:beforeUpdate', invalidate);
    hot.off('vite:beforeFullReload', invalidate);
    hot.off('vite:ws:disconnect', disconnected);
    hot.off('vite:ws:connect', reconnected);
    delete observerWindow.__watchtowerClientObserver;
  };
  observerWindow.__watchtowerClientObserver = dispose;
  hot.dispose(dispose);
}