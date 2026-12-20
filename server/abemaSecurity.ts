const EXACT_ALLOWED_HOSTS = new Set([
  'abema.tv',
  'www.abema.tv',
  'api.p-c3-e.abema-tv.com',
  'image.p-c2-x.abema-tv.com',
  'license.p-c3-e.abema-tv.com',
  'linear-abematv.akamaized.net',
  'ds-linear-abematv.akamaized.net',
  'vod-abematv.akamaized.net',
  'ds-vod-abematv.akamaized.net',
]);

const ALLOWED_SUFFIXES = [
  '.abema-tv.com',
  '.abema.tv',
  '.abema.io',
  '.akamaized.net',
];

const ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

export function isValidId(value: string | undefined): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

function isIpLiteral(hostname: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return true;
  if (hostname.includes(':') || hostname.startsWith('[')) return true;
  return false;
}

export function validateAllowedAbemaUrl(rawUrl: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || isIpLiteral(host)) return null;
  const allowed =
    EXACT_ALLOWED_HOSTS.has(host) ||
    ALLOWED_SUFFIXES.some((suffix) => host.endsWith(suffix));
  if (!allowed) return null;
  return parsed;
}

/**
 * Allows only ABEMA's public HTTPS HLS preview AES-128 key endpoint.
 * Does NOT allow custom DRM/proprietary license schemes or arbitrary paths.
 */
export function isAllowedPreviewKeyUrl(rawUrl: string): boolean {
  const parsed = validateAllowedAbemaUrl(rawUrl);
  if (!parsed) return false;
  return (
    parsed.hostname.toLowerCase() === 'license.p-c3-e.abema-tv.com' &&
    parsed.pathname.startsWith('/abematv-hls-preview')
  );
}

/**
 * Strict allowlist for the built-in /api/stream/proxy endpoint.
 * Prevents open proxy abuse and restricts license host strictly to preview keys.
 */
export function validateStreamProxyUrl(rawUrl: string): URL | null {
  const parsed = validateAllowedAbemaUrl(rawUrl);
  if (!parsed) return null;
  const host = parsed.hostname.toLowerCase();
  if (host === 'license.p-c3-e.abema-tv.com') {
    return parsed.pathname.startsWith('/abematv-hls-preview') ? parsed : null;
  }
  if (host.endsWith('.abema-tv.com') && host !== 'image.p-c2-x.abema-tv.com') {
    return null;
  }
  if (host === 'abema.tv' || host === 'www.abema.tv') {
    return null;
  }
  return parsed;
}

export function rewriteM3u8ForProxy(
  body: string,
  baseUrl: string,
  proxyPathPrefix = '/api/stream/proxy',
  urlFormatter?: (abs: string) => string
): string {
  const toProxy =
    urlFormatter ?? ((abs: string) => `${proxyPathPrefix}?url=${encodeURIComponent(abs)}`);
  const lines = body.split(/\r?\n/);

  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;

      if (trimmed.startsWith('#')) {
        // Rewrite #EXT-X-KEY strictly for ABEMA's public HTTPS preview key endpoint.
        // Leave custom abematv-license:// or any other key URIs untouched.
        if (trimmed.startsWith('#EXT-X-KEY:')) {
          return line.replace(/URI="([^"]+)"/g, (full, uri: string) => {
            if (uri.startsWith('abematv-license://')) return full;
            try {
              const abs = new URL(uri, baseUrl).toString();
              if (!isAllowedPreviewKeyUrl(abs)) return full;
              return `URI="${toProxy(abs)}"`;
            } catch {
              return full;
            }
          });
        }

        // Rewrite #EXT-X-MEDIA / #EXT-X-MAP / etc. URI="..." for allowlisted hosts
        return line.replace(/URI="([^"]+)"/g, (full, uri: string) => {
          if (uri.startsWith('abematv-license://')) return full;
          try {
            const abs = new URL(uri, baseUrl).toString();
            if (!validateStreamProxyUrl(abs)) return full;
            return `URI="${toProxy(abs)}"`;
          } catch {
            return full;
          }
        });
      }

      // Segment or variant playlist line
      if (trimmed.startsWith('abematv-license://')) return line;
      try {
        const abs = new URL(trimmed, baseUrl).toString();
        if (!validateStreamProxyUrl(abs)) return line;
        return toProxy(abs);
      } catch {
        return line;
      }
    })
    .join('\n');
}

export async function safeFetchText(
  url: string,
  options: {
    headers?: Record<string, string>;
    timeoutMs?: number;
    maxBytes?: number;
  } = {}
): Promise<{
  status: number;
  ok: boolean;
  contentType: string;
  body: string;
  finalUrl: string;
}> {
  const timeoutMs = options.timeoutMs ?? 8000;
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  let currentUrl = url;
  const maxRedirects = 3;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const validated = validateAllowedAbemaUrl(currentUrl);
    if (!validated) {
      throw new Error('許可されていないホストへのリクエストはブロックされました。');
    }

    const res = await fetch(validated.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; AbemaStream/1.0)',
        Origin: 'https://abema.tv',
        Referer: 'https://abema.tv/',
        ...(options.headers || {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        return {
          status: res.status,
          ok: false,
          contentType: res.headers.get('content-type') || '',
          body: '',
          finalUrl: validated.toString(),
        };
      }
      const nextUrl = new URL(location, validated.toString()).toString();
      if (!validateAllowedAbemaUrl(nextUrl)) {
        throw new Error('リダイレクト先が許可されていないドメインです。');
      }
      currentUrl = nextUrl;
      continue;
    }

    const reader = res.body?.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new Error('レスポンスサイズが上限を超えました。');
        }
        chunks.push(value);
      }
    }

    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }

    return {
      status: res.status,
      ok: res.ok,
      contentType: res.headers.get('content-type') || '',
      body: new TextDecoder('utf-8').decode(merged),
      finalUrl: validated.toString(),
    };
  }

  throw new Error('リダイレクト回数が上限を超えました。');
}
