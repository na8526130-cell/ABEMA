import { buildOpaqueStreamUrl } from './urlToken';

export type RelayMode = 'builtin' | 'worker' | 'direct';

export interface WorkerConfig {
  mode: RelayMode;
  enabled: boolean;
  baseUrl: string;
}

export const WORKER_CONFIG_KEY = 'abema_stream_relay_config_v4';
export const BUILTIN_RELAY_TARGET = 'builtin';
export const DEFAULT_WORKER_URL = 'https://abema.i21018775.workers.dev';

export function isGasEnvironment(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as { google?: { script?: { run?: unknown } } };
  return Boolean(w.google && w.google.script && w.google.script.run);
}

export function normalizeWorkerBaseUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    return null;
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

export function loadWorkerConfig(): WorkerConfig {
  try {
    const raw = window.localStorage.getItem(WORKER_CONFIG_KEY);
    if (!raw) {
      return { mode: 'builtin', enabled: true, baseUrl: DEFAULT_WORKER_URL };
    }
    const parsed = JSON.parse(raw) as Partial<WorkerConfig>;
    const normalized =
      typeof parsed.baseUrl === 'string' ? normalizeWorkerBaseUrl(parsed.baseUrl) || '' : '';
    if (parsed.mode === 'worker' && normalized) {
      return { mode: 'worker', enabled: true, baseUrl: normalized };
    }
    if (parsed.mode === 'direct') {
      return { mode: 'direct', enabled: false, baseUrl: normalized || DEFAULT_WORKER_URL };
    }
    return { mode: 'builtin', enabled: true, baseUrl: normalized || DEFAULT_WORKER_URL };
  } catch {
    return { mode: 'builtin', enabled: true, baseUrl: DEFAULT_WORKER_URL };
  }
}

export function saveWorkerConfig(config: WorkerConfig): void {
  try {
    window.localStorage.setItem(WORKER_CONFIG_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota errors
  }
}

export function getEffectiveRelayTarget(config: WorkerConfig): string | undefined {
  if (config.mode === 'direct') return undefined;
  if (config.mode === 'worker') {
    const normalized = normalizeWorkerBaseUrl(config.baseUrl);
    return normalized || BUILTIN_RELAY_TARGET;
  }
  return BUILTIN_RELAY_TARGET;
}

export function getRelayLabel(relayTarget?: string): string {
  if (!relayTarget) return '';
  if (
    relayTarget === BUILTIN_RELAY_TARGET ||
    relayTarget === '/api/stream/proxy' ||
    relayTarget === '/api/s'
  ) {
    return isGasEnvironment() ? 'GAS中継' : '内蔵中継';
  }
  return 'Worker中継';
}

export function buildWorkerProxyUrl(targetUrl: string, relayTarget?: string): string {
  if (!relayTarget) return targetUrl;
  if (
    relayTarget === BUILTIN_RELAY_TARGET ||
    relayTarget === '/api/stream/proxy' ||
    relayTarget === '/api/s'
  ) {
    return buildOpaqueStreamUrl(targetUrl);
  }
  const normalized = normalizeWorkerBaseUrl(relayTarget);
  if (!normalized) return targetUrl;
  return `${normalized}/proxy?url=${encodeURIComponent(targetUrl)}`;
}
