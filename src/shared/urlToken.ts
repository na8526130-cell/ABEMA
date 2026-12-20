/**
 * Stateless URL-safe Base64URL token helpers for same-origin opaque relay routes:
 * - Streams:    /api/s/<token>
 * - Thumbnails: /api/t/<token>?w=...&h=...
 *
 * Avoids placing external hostnames or ".m3u8" in browser request URLs while the
 * server still decodes and validates every target against the strict ABEMA HTTPS allowlist.
 */

export function encodeRelayToken(rawUrl: string): string {
  const bytes = new TextEncoder().encode(rawUrl);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const base64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(bytes).toString('base64');
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeRelayToken(token: string): string | null {
  if (!token || typeof token !== 'string' || !/^[A-Za-z0-9_-]{4,2048}$/.test(token)) {
    return null;
  }
  try {
    let base64 = token.replace(/-/g, '+').replace(/_/g, '/');
    while (base64.length % 4 !== 0) {
      base64 += '=';
    }
    if (typeof atob === 'function') {
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return new TextDecoder('utf-8').decode(bytes);
    }
    return Buffer.from(base64, 'base64').toString('utf-8');
  } catch {
    return null;
  }
}

export function buildOpaqueStreamUrl(targetUrl: string): string {
  return `/api/s/${encodeRelayToken(targetUrl)}`;
}

export function buildOpaqueThumbUrl(targetUrl: string, width: number, height: number): string {
  return `/api/t/${encodeRelayToken(targetUrl)}?w=${encodeURIComponent(String(width))}&h=${encodeURIComponent(String(height))}`;
}
