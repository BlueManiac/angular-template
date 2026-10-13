const reportTypes = [
  'page-observed',
  'navigation',
  'page-hidden',
  'client-heartbeat',
  'browser-error',
  'console-error',
  'console-warn',
  'unhandled-rejection',
] as const;

const uuidPattern = /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;

export type ClientReport = {
  sessionId: string;
  generation: string;
  navigation: number;
  type: typeof reportTypes[number];
  route: string;
  message?: string;
  stack?: string;
};
export type ClientBootstrap = { generation: string };

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && (
    uuidPattern.test(value)
    || value === '00000000-0000-0000-0000-000000000000'
    || value === 'ffffffff-ffff-ffff-ffff-ffffffffffff'
  );
}

export function parseClientReport(value: unknown): ClientReport | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;

  const { sessionId, generation, navigation, type, route, message, stack } = value as Record<string, unknown>;
  const reportType = reportTypes.find(reportType => reportType === type);

  if (!isUuid(sessionId) || !isUuid(generation) || !reportType) return undefined;
  if (typeof navigation !== 'number' || !Number.isSafeInteger(navigation) || navigation < 0) return undefined;
  if (typeof route !== 'string' || route.length === 0 || route.length > 2048) return undefined;
  if (message !== undefined && (typeof message !== 'string' || message.length > 8000)) return undefined;
  if (stack !== undefined && (typeof stack !== 'string' || stack.length > 32000)) return undefined;

  return {
    sessionId,
    generation,
    navigation,
    type: reportType,
    route,
    ...(message === undefined ? {} : { message }),
    ...(stack === undefined ? {} : { stack }),
  };
}