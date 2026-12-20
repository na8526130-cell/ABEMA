import 'dotenv/config';
import express from 'express';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import {
  buildCliCommands,
  buildThumbnailUrl,
  CATEGORY_LABELS,
  classifyChannel,
  decodeHtmlEntities,
  generateM3uFile,
  isValidHttpsUrl,
  parseAbemaInput,
  parseM3u8Playlist,
  sanitizePlaybackLinks,
} from '../src/shared/abemaParser.ts';
import {
  buildOpaqueStreamUrl,
  decodeRelayToken,
} from '../src/shared/urlToken.ts';
import type {
  AbemaChannel,
  AbemaSlot,
  CatalogResponse,
  ExtractedStreamItem,
  HlsProbeResponse,
  VodSearchItem,
  VodSearchResponse,
} from '../src/shared/types.ts';
import {
  isAllowedPreviewKeyUrl,
  isValidId,
  rewriteM3u8ForProxy,
  safeFetchText,
  validateAllowedAbemaUrl,
  validateStreamProxyUrl,
} from './abemaSecurity.ts';

const ABEMA_API_BASE = 'https://api.p-c3-e.abema-tv.com/v1';

export const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '512kb' }));

// Short-lived in-memory catalog cache (30s) to stay polite to ABEMA's public API
let catalogCache: { data: CatalogResponse; expiresAt: number } | null = null;

// Cache VOD preview availability per programId (5 minutes)
const VOD_PREVIEW_CACHE_TTL_MS = 5 * 60_000;
const vodAvailabilityCache = new Map<string, { playable: boolean; expiresAt: number }>();

function buildVodPreviewUrl(programId: string): string {
  return `https://vod-abematv.akamaized.net/preview/program/${encodeURIComponent(programId)}/playlist.m3u8`;
}

async function checkVodPreviewAvailable(programId: string): Promise<boolean> {
  if (!isValidId(programId)) return false;
  const cached = vodAvailabilityCache.get(programId);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.playable;
  }
  const url = buildVodPreviewUrl(programId);
  let playable = false;
  try {
    const res = await fetch(url, {
      method: 'HEAD',
      headers: {
        Origin: 'https://abema.tv',
        Referer: 'https://abema.tv/',
        'User-Agent': 'Mozilla/5.0 (compatible; AbemaStream/1.0)',
      },
      signal: AbortSignal.timeout(3000),
    });
    playable = res.ok;
  } catch {
    playable = false;
  }
  vodAvailabilityCache.set(programId, {
    playable,
    expiresAt: Date.now() + VOD_PREVIEW_CACHE_TTL_MS,
  });
  return playable;
}

async function enrichSlotsWithVodAvailability(slots: AbemaSlot[]): Promise<void> {
  const uniqueIds = Array.from(
    new Set(
      slots
        .map((s) => s.programId)
        .filter((id): id is string => Boolean(id && isValidId(id)))
    )
  );
  const BATCH_SIZE = 10;
  for (let i = 0; i < uniqueIds.length; i += BATCH_SIZE) {
    const batch = uniqueIds.slice(i, i + BATCH_SIZE);
    await Promise.all(batch.map((id) => checkVodPreviewAvailable(id)));
  }
  for (const slot of slots) {
    if (!slot.programId) continue;
    const hit = vodAvailabilityCache.get(slot.programId);
    if (hit?.playable) {
      slot.vodPlayable = true;
      slot.playback = {
        ...slot.playback,
        vodPreview: buildVodPreviewUrl(slot.programId),
      };
    }
  }
}

async function probeVodDurationSec(programId: string): Promise<number | undefined> {
  try {
    const subUrl = `https://vod-abematv.akamaized.net/preview/program/${encodeURIComponent(programId)}/240/playlist.m3u8?aver=2`;
    const res = await safeFetchText(subUrl, { timeoutMs: 4000, maxBytes: 512 * 1024 });
    if (!res.ok) return undefined;
    const matches = res.body.matchAll(/#EXTINF:([0-9.]+)/g);
    let total = 0;
    for (const m of matches) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 0) total += n;
    }
    return total > 0 ? Math.round(total) : undefined;
  } catch {
    return undefined;
  }
}

function mapChannel(raw: Record<string, unknown>): AbemaChannel | null {
  const id = typeof raw.id === 'string' ? raw.id : '';
  const name = typeof raw.name === 'string' ? raw.name : '';
  if (!id || !name || !isValidId(id)) return null;

  const statusObj = (raw.status ?? {}) as Record<string, unknown>;
  const playback = sanitizePlaybackLinks(raw.playback as Record<string, unknown> | undefined);

  return {
    id,
    name: decodeHtmlEntities(name),
    category: classifyChannel(id, name),
    broadcastRegionPolicy:
      typeof raw.broadcastRegionPolicy === 'number' ? raw.broadcastRegionPolicy : 1,
    playback,
    isLive: statusObj.isLive === true,
    abemaUrl: `https://abema.tv/now-on-air/${encodeURIComponent(id)}`,
  };
}

function mapSlot(
  raw: Record<string, unknown>,
  channelMap: Map<string, AbemaChannel>
): AbemaSlot | null {
  const id = typeof raw.id === 'string' ? raw.id : '';
  const channelId = typeof raw.channelId === 'string' ? raw.channelId : '';
  const title = typeof raw.title === 'string' ? raw.title : '';
  if (!id || !channelId || !isValidId(id) || !isValidId(channelId)) return null;

  const channel = channelMap.get(channelId);
  const thumbnails = (raw.thumbnails ?? {}) as Record<string, unknown>;
  const defaultThumb = (thumbnails.default ?? {}) as {
    id?: string;
    name?: string;
    version?: string | number;
  };
  const credit = (raw.credit ?? {}) as Record<string, unknown>;
  const stats = (raw.stats ?? {}) as Record<string, unknown>;
  const shares = (raw.shares ?? {}) as Record<string, unknown>;
  const twitter = (shares.twitter ?? {}) as Record<string, unknown>;
  const others = (shares.others ?? {}) as Record<string, unknown>;
  const flags = (raw.flags ?? {}) as Record<string, unknown>;
  const regionPolicies = (raw.broadcastRegionPolicies ?? {}) as Record<string, unknown>;
  const displayProgram = (raw.displayProgram ?? {}) as Record<string, unknown>;
  const series = (displayProgram.series ?? {}) as Record<string, unknown>;
  const season = (displayProgram.season ?? {}) as Record<string, unknown>;

  const cleanList = (arr: unknown): string[] => {
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0 && v.trim() !== '-')
      .map((v) => decodeHtmlEntities(v.trim()));
  };

  const shareCopy = typeof others.copy === 'string' && isValidHttpsUrl(others.copy)
    ? others.copy
    : undefined;

  return {
    id,
    title: decodeHtmlEntities(title || channel?.name || id),
    channelId,
    channelName: channel?.name || channelId,
    category: channel?.category || classifyChannel(channelId, title),
    startAt: typeof raw.startAt === 'number' ? raw.startAt : 0,
    endAt: typeof raw.endAt === 'number' ? raw.endAt : 0,
    timeshiftEndAt: typeof raw.timeshiftEndAt === 'number' ? raw.timeshiftEndAt : undefined,
    timeshiftFreeEndAt:
      typeof raw.timeshiftFreeEndAt === 'number' ? raw.timeshiftFreeEndAt : undefined,
    highlight: typeof raw.highlight === 'string' ? decodeHtmlEntities(raw.highlight) : undefined,
    content: typeof raw.content === 'string' ? decodeHtmlEntities(raw.content) : undefined,
    thumbnailUrl: buildThumbnailUrl(defaultThumb),
    casts: cleanList(credit.casts),
    crews: cleanList(credit.crews),
    copyrights: cleanList(credit.copyrights),
    viewCount: typeof stats.view === 'number' ? stats.view : 0,
    commentCount: typeof stats.comment === 'number' ? stats.comment : 0,
    hashtag: typeof twitter.hashtag === 'string' ? twitter.hashtag : undefined,
    shareUrl: shareCopy,
    programId: typeof displayProgram.id === 'string' ? displayProgram.id : undefined,
    seriesId: typeof series.id === 'string' ? series.id : undefined,
    seasonId: typeof season.id === 'string' ? season.id : undefined,
    chasePlay: flags.chasePlay === true,
    regionPolicyLinear:
      typeof regionPolicies.linear === 'number'
        ? regionPolicies.linear
        : (channel?.broadcastRegionPolicy ?? 1),
    regionPolicyTimeshift:
      typeof regionPolicies.timeshift === 'number'
        ? regionPolicies.timeshift
        : (channel?.broadcastRegionPolicy ?? 1),
    abemaUrl: `https://abema.tv/channels/${encodeURIComponent(channelId)}/slots/${encodeURIComponent(id)}`,
    playback: channel?.playback || {},
  };
}

async function fetchLiveCatalog(forceRefresh = false): Promise<CatalogResponse> {
  if (!forceRefresh && catalogCache && Date.now() < catalogCache.expiresAt) {
    return catalogCache.data;
  }

  const [channelsRes, slotsRes] = await Promise.all([
    safeFetchText(`${ABEMA_API_BASE}/channels`, { timeoutMs: 8000, maxBytes: 2 * 1024 * 1024 }),
    safeFetchText(`${ABEMA_API_BASE}/broadcast/slots?limit=100`, {
      timeoutMs: 8000,
      maxBytes: 4 * 1024 * 1024,
    }),
  ]);

  if (!channelsRes.ok) {
    throw new Error(`チャンネル一覧の取得に失敗しました (HTTP ${channelsRes.status})`);
  }
  if (!slotsRes.ok) {
    throw new Error(`放送枠情報の取得に失敗しました (HTTP ${slotsRes.status})`);
  }

  const channelsJson = JSON.parse(channelsRes.body) as {
    channels?: Array<Record<string, unknown>>;
  };
  const slotsJson = JSON.parse(slotsRes.body) as {
    slots?: Array<Record<string, unknown>>;
    interval?: number;
  };

  const channels: AbemaChannel[] = [];
  const channelMap = new Map<string, AbemaChannel>();
  for (const raw of channelsJson.channels ?? []) {
    const mapped = mapChannel(raw);
    if (mapped) {
      channels.push(mapped);
      channelMap.set(mapped.id, mapped);
    }
  }

  const slots: AbemaSlot[] = [];
  for (const raw of slotsJson.slots ?? []) {
    const mapped = mapSlot(raw, channelMap);
    if (mapped) {
      slots.push(mapped);
    }
  }

  await enrichSlotsWithVodAvailability(slots);

  const data: CatalogResponse = {
    updatedAt: new Date().toISOString(),
    interval: typeof slotsJson.interval === 'number' ? slotsJson.interval : 60,
    channels,
    slots,
    hasVodToken: Boolean(process.env.ABEMA_TOKEN?.trim()),
  };

  catalogCache = {
    data,
    expiresAt: Date.now() + 30_000,
  };
  return data;
}

function getOptionalAuthHeaders(): Record<string, string> | null {
  const token = process.env.ABEMA_TOKEN?.trim();
  if (!token) return null;
  return { Authorization: `bearer ${token}` };
}

function extractSlotFromCatalogByProgramOrSeries(
  catalog: CatalogResponse,
  programId?: string,
  seriesId?: string
): AbemaSlot | undefined {
  if (programId) {
    const hit = catalog.slots.find((s) => s.programId === programId);
    if (hit) return hit;
  }
  if (seriesId) {
    return catalog.slots.find((s) => s.seriesId === seriesId);
  }
  return undefined;
}

// Health endpoint (never exposes secrets)
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    hasVodToken: Boolean(process.env.ABEMA_TOKEN?.trim()),
  });
});

// Built-in self-hosted stream relay health check (no third-party / Choco-Abema servers)
app.get('/api/proxy/health', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: true,
    mode: 'builtin',
    service: 'abema-builtin-relay',
    externalServerUsed: false,
  });
});

// Built-in self-hosted HLS stream relay proxy (strict ABEMA allowlist, no open proxy)
app.options('/api/stream/proxy', (_req, res) => {
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
  res.status(204).end();
});

async function handleStreamProxy(
  req: express.Request,
  res: express.Response,
  overrideRawUrl?: string,
  useOpaqueTokens = false
) {
  const rawUrl =
    typeof overrideRawUrl === 'string'
      ? overrideRawUrl.trim()
      : typeof req.query.url === 'string'
        ? req.query.url.trim()
        : '';
  const validated = validateStreamProxyUrl(rawUrl);
  if (!validated) {
    res.status(400).json({
      ok: false,
      message: '許可されていない、または無効なストリームURLです。',
    });
    return;
  }

  const method = req.method.toUpperCase() === 'HEAD' ? 'HEAD' : 'GET';
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15_000);
  const onClientClose = () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  };
  res.on('close', onClientClose);

  const upstreamHeaders: Record<string, string> = {
    Origin: 'https://abema.tv',
    Referer: 'https://abema.tv/',
    'User-Agent': 'Mozilla/5.0 (compatible; AbemaStream/1.0)',
  };
  const rangeHeader = req.headers.range;
  if (typeof rangeHeader === 'string' && rangeHeader.trim()) {
    upstreamHeaders.Range = rangeHeader;
  }

  try {
    let currentUrl = validated.toString();
    let upstreamRes: Response | null = null;

    for (let hop = 0; hop <= 3; hop++) {
      upstreamRes = await fetch(currentUrl, {
        method,
        headers: upstreamHeaders,
        redirect: 'manual',
        signal: controller.signal,
      });

      if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
        const location = upstreamRes.headers.get('location');
        if (!location) break;
        const nextUrl = new URL(location, currentUrl).toString();
        if (!validateStreamProxyUrl(nextUrl)) {
          res.status(403).json({ ok: false, message: 'リダイレクト先が許可されていません。' });
          return;
        }
        currentUrl = nextUrl;
        continue;
      }
      break;
    }

    if (!upstreamRes) {
      res.status(502).json({ ok: false, message: '上流サーバーから応答がありませんでした。' });
      return;
    }

    const contentType = upstreamRes.headers.get('content-type') || '';
    const lowerUrl = currentUrl.toLowerCase();
    const isM3u8 =
      lowerUrl.includes('.m3u8') || contentType.toLowerCase().includes('mpegurl');
    const isPreviewKey = isAllowedPreviewKeyUrl(currentUrl);

    if (isM3u8 && upstreamRes.ok && method === 'GET') {
      const MAX_PLAYLIST_BYTES = 2 * 1024 * 1024;
      const buf = Buffer.from(await upstreamRes.arrayBuffer());
      if (buf.byteLength > MAX_PLAYLIST_BYTES) {
        res.status(502).json({ ok: false, message: 'プレイリストサイズが上限を超えました。' });
        return;
      }
      const text = buf.toString('utf-8');
      const rewritten = useOpaqueTokens
        ? rewriteM3u8ForProxy(text, currentUrl, '/api/s', buildOpaqueStreamUrl)
        : rewriteM3u8ForProxy(text, currentUrl, '/api/stream/proxy');
      res.status(upstreamRes.status);
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(rewritten);
      return;
    }

    res.status(upstreamRes.status);
    if (contentType) {
      res.setHeader('Content-Type', isPreviewKey ? 'application/octet-stream' : contentType);
    } else if (isPreviewKey) {
      res.setHeader('Content-Type', 'application/octet-stream');
    }
    const contentLength = upstreamRes.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    const contentRange = upstreamRes.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);
    const acceptRanges = upstreamRes.headers.get('accept-ranges');
    if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
    res.setHeader(
      'Cache-Control',
      isPreviewKey ? 'private, max-age=30' : 'public, max-age=30'
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (method === 'HEAD' || !upstreamRes.body) {
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(
      upstreamRes.body as unknown as NodeReadableStream<Uint8Array>
    );
    nodeStream.on('error', () => {
      if (!res.headersSent) {
        res.status(502).end();
      } else {
        res.end();
      }
    });
    nodeStream.pipe(res);
  } catch (err) {
    if (!res.headersSent) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      if (!isAbort) {
        res.status(502).json({ ok: false, message: 'ストリーム中継に失敗しました。' });
      } else {
        res.status(504).end();
      }
    } else {
      res.end();
    }
  } finally {
    clearTimeout(timeoutId);
    res.off('close', onClientClose);
  }
}

app.get('/api/stream/proxy', (req, res) => {
  void handleStreamProxy(req, res, undefined, false);
});
app.head('/api/stream/proxy', (req, res) => {
  void handleStreamProxy(req, res, undefined, false);
});

// Opaque token stream relay (no external hostnames or ".m3u8" in client URL)
app.get('/api/s/:token', (req, res) => {
  const decoded = decodeRelayToken(req.params.token);
  if (!decoded) {
    res.status(400).json({ ok: false, message: '無効なトークンです。' });
    return;
  }
  void handleStreamProxy(req, res, decoded, true);
});
app.head('/api/s/:token', (req, res) => {
  const decoded = decodeRelayToken(req.params.token);
  if (!decoded) {
    res.status(400).json({ ok: false, message: '無効なトークンです。' });
    return;
  }
  void handleStreamProxy(req, res, decoded, true);
});

// Check whether an arbitrary episode/program ID has a playable VOD preview stream
app.get('/api/vod/check/:programId', async (req, res) => {
  const { programId } = req.params;
  if (!isValidId(programId)) {
    res.status(400).json({ ok: false, playable: false, message: '無効な番組IDです。' });
    return;
  }
  const playable = await checkVodPreviewAvailable(programId);
  if (!playable) {
    res.json({
      ok: true,
      playable: false,
      programId,
      abemaUrl: `https://abema.tv/video/episode/${encodeURIComponent(programId)}`,
      message: 'このエピソードは公開VOD（Preview）として再生できません（プレミアム限定または非対応）。',
    });
    return;
  }
  const durationSec = await probeVodDurationSec(programId);
  res.json({
    ok: true,
    playable: true,
    programId,
    vodPreviewUrl: buildVodPreviewUrl(programId),
    abemaUrl: `https://abema.tv/video/episode/${encodeURIComponent(programId)}`,
    durationSec,
  });
});

// In-memory LRU cache for Base64 thumbnails (max 250 entries, 10 min TTL)
const THUMB_CACHE_MAX = 250;
const THUMB_CACHE_TTL_MS = 10 * 60_000;
const thumbCache = new Map<string, { dataUri: string; expiresAt: number }>();

function getCachedThumb(key: string): string | null {
  const hit = thumbCache.get(key);
  if (!hit) return null;
  if (Date.now() >= hit.expiresAt) {
    thumbCache.delete(key);
    return null;
  }
  // Refresh LRU order
  thumbCache.delete(key);
  thumbCache.set(key, hit);
  return hit.dataUri;
}

function setCachedThumb(key: string, dataUri: string): void {
  if (thumbCache.size >= THUMB_CACHE_MAX) {
    const oldest = thumbCache.keys().next().value;
    if (oldest) thumbCache.delete(oldest);
  }
  thumbCache.set(key, { dataUri, expiresAt: Date.now() + THUMB_CACHE_TTL_MS });
}

// Base64 thumbnail proxy (strictly image.p-c2-x.abema-tv.com only)
async function handleThumbRequest(
  req: express.Request,
  res: express.Response,
  overrideRawUrl?: string
) {
  const rawUrl =
    typeof overrideRawUrl === 'string'
      ? overrideRawUrl.trim()
      : typeof req.query.url === 'string'
        ? req.query.url.trim()
        : '';
  const validated = validateAllowedAbemaUrl(rawUrl);
  if (!validated || validated.hostname.toLowerCase() !== 'image.p-c2-x.abema-tv.com') {
    res.status(400).json({ ok: false, message: '許可されていない画像URLです。' });
    return;
  }

  const reqW = Number(req.query.w);
  const reqH = Number(req.query.h);
  const width = Number.isFinite(reqW) ? Math.min(640, Math.max(160, Math.round(reqW))) : 420;
  const height = Number.isFinite(reqH) ? Math.min(360, Math.max(90, Math.round(reqH))) : 236;

  validated.searchParams.set('width', String(width));
  validated.searchParams.set('height', String(height));
  validated.searchParams.set('quality', '70');
  const cacheKey = validated.toString();

  const cached = getCachedThumb(cacheKey);
  if (cached) {
    res.setHeader('Cache-Control', 'public, max-age=600');
    res.json({ ok: true, dataUri: cached });
    return;
  }

  try {
    const imgRes = await fetch(cacheKey, {
      method: 'GET',
      headers: {
        Origin: 'https://abema.tv',
        Referer: 'https://abema.tv/',
        'User-Agent': 'Mozilla/5.0 (compatible; AbemaStream/1.0)',
      },
      signal: AbortSignal.timeout(6000),
    });
    if (!imgRes.ok) {
      res.status(imgRes.status === 404 ? 404 : 502).json({
        ok: false,
        message: `サムネイル取得失敗 (HTTP ${imgRes.status})`,
      });
      return;
    }

    const contentType = (imgRes.headers.get('content-type') || 'image/png').split(';')[0].trim();
    if (!contentType.startsWith('image/')) {
      res.status(502).json({ ok: false, message: '画像形式ではありません。' });
      return;
    }

    const buf = Buffer.from(await imgRes.arrayBuffer());
    const MAX_IMG_BYTES = 1024 * 1024;
    if (buf.byteLength === 0 || buf.byteLength > MAX_IMG_BYTES) {
      res.status(502).json({ ok: false, message: '画像サイズが許容範囲外です。' });
      return;
    }

    const dataUri = `data:${contentType};base64,${buf.toString('base64')}`;
    setCachedThumb(cacheKey, dataUri);
    res.setHeader('Cache-Control', 'public, max-age=600');
    res.json({ ok: true, dataUri });
  } catch {
    res.status(502).json({ ok: false, message: 'サムネイルの変換に失敗しました。' });
  }
}

app.get('/api/thumb', (req, res) => {
  void handleThumbRequest(req, res);
});

// Opaque token Base64 thumbnail route (no external hostname in client URL)
app.get('/api/t/:token', (req, res) => {
  const decoded = decodeRelayToken(req.params.token);
  if (!decoded) {
    res.status(400).json({ ok: false, message: '無効なトークンです。' });
    return;
  }
  void handleThumbRequest(req, res, decoded);
});

// Full live catalog: channels + currently broadcasting slots
app.get('/api/catalog', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const data = await fetchLiveCatalog(force);
    res.json(data);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'ABEMAデータの取得中にエラーが発生しました。';
    res.status(502).json({ ok: false, message });
  }
});

// Individual broadcast slot detail
app.get('/api/slot/:id', async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) {
    res.status(400).json({ ok: false, message: '無効な放送枠IDです。' });
    return;
  }

  try {
    const [catalog, slotRes] = await Promise.all([
      fetchLiveCatalog(),
      safeFetchText(`${ABEMA_API_BASE}/broadcast/slots/${encodeURIComponent(id)}`, {
        timeoutMs: 8000,
        maxBytes: 1 * 1024 * 1024,
      }),
    ]);

    if (!slotRes.ok) {
      res.status(slotRes.status === 404 ? 404 : 502).json({
        ok: false,
        message: `放送枠情報の取得に失敗しました (HTTP ${slotRes.status})`,
      });
      return;
    }

    const parsed = JSON.parse(slotRes.body) as { slot?: Record<string, unknown> };
    if (!parsed.slot) {
      res.status(404).json({ ok: false, message: '該当する放送枠が見つかりません。' });
      return;
    }

    const channelMap = new Map(catalog.channels.map((c) => [c.id, c]));
    const slot = mapSlot(parsed.slot, channelMap);
    if (!slot) {
      res.status(404).json({ ok: false, message: '放送枠データを解析できませんでした。' });
      return;
    }
    res.json({ ok: true, slot });
  } catch (err) {
    const message = err instanceof Error ? err.message : '放送枠の取得に失敗しました。';
    res.status(502).json({ ok: false, message });
  }
});

// Extract stream info from any ABEMA URL, ID, or direct M3U8 URL
app.post('/api/extract', async (req, res) => {
  const rawInput = typeof req.body?.input === 'string' ? req.body.input.trim() : '';
  if (!rawInput || rawInput.length > 1024) {
    res.status(400).json({
      ok: false,
      message: 'ABEMAのURL、番組ID、またはチャンネルIDを入力してください。',
    });
    return;
  }

  const parsed = parseAbemaInput(rawInput);
  if (parsed.kind === 'unknown') {
    res.status(400).json({
      ok: false,
      message:
        '入力形式を認識できませんでした。例: https://abema.tv/now-on-air/abema-anime や abema-news、スロットID、エピソードID',
    });
    return;
  }

  try {
    const nowIso = new Date().toISOString();

    // Direct M3U8 URL
    if (parsed.kind === 'm3u8' && parsed.url) {
      if (!validateAllowedAbemaUrl(parsed.url)) {
        res.status(400).json({
          ok: false,
          message: 'ABEMA関連ドメイン（*.abema-tv.com / *.akamaized.net 等）のHTTPS URLのみ対応しています。',
        });
        return;
      }
      const item: ExtractedStreamItem = {
        id: `m3u8_${Date.now()}`,
        kind: 'm3u8',
        title: '直接指定M3U8ストリーム',
        subtitle: new URL(parsed.url).pathname,
        abemaUrl: parsed.url,
        playback: { hls: parsed.url },
        commands: buildCliCommands({
          abemaUrl: parsed.url,
          hlsUrl: parsed.url,
          outputName: 'abema_hls_stream',
        }),
        note: '直接指定されたHLSプレイリストURLです。「M3U8解析」から画質バリエーションや暗号化方式を検査できます。',
        extractedAt: nowIso,
      };
      res.json({ ok: true, item });
      return;
    }

    const catalog = await fetchLiveCatalog();
    const channelMap = new Map(catalog.channels.map((c) => [c.id, c]));

    // Channel URL / ID
    if (parsed.kind === 'channel' && parsed.channelId && isValidId(parsed.channelId)) {
      const channel = channelMap.get(parsed.channelId);
      if (!channel) {
        res.status(404).json({
          ok: false,
          message: `チャンネル「${parsed.channelId}」が見つかりません。現在配信中の60チャンネルから検索できます。`,
        });
        return;
      }
      const currentSlot = catalog.slots.find((s) => s.channelId === channel.id);
      const item: ExtractedStreamItem = {
        id: currentSlot ? `slot_${currentSlot.id}` : `ch_${channel.id}`,
        kind: 'channel',
        title: currentSlot?.title || channel.name,
        subtitle: currentSlot ? `${channel.name}（放送中）` : channel.id,
        channelId: channel.id,
        channelName: channel.name,
        slotId: currentSlot?.id,
        programId: currentSlot?.programId,
        seriesId: currentSlot?.seriesId,
        abemaUrl: currentSlot?.abemaUrl || channel.abemaUrl,
        thumbnailUrl: currentSlot?.thumbnailUrl,
        startAt: currentSlot?.startAt,
        endAt: currentSlot?.endAt,
        timeshiftFreeEndAt: currentSlot?.timeshiftFreeEndAt,
        regionPolicy: channel.broadcastRegionPolicy,
        highlight: currentSlot?.highlight,
        content: currentSlot?.content,
        casts: currentSlot?.casts,
        crews: currentSlot?.crews,
        copyrights: currentSlot?.copyrights,
        viewCount: currentSlot?.viewCount,
        commentCount: currentSlot?.commentCount,
        playback: channel.playback,
        commands: buildCliCommands({
          abemaUrl: currentSlot?.abemaUrl || channel.abemaUrl,
          hlsUrl: channel.playback.hls,
          outputName: `${channel.id}_${currentSlot?.id || 'live'}`,
        }),
        extractedAt: nowIso,
      };
      res.json({ ok: true, item });
      return;
    }

    // Slot URL / ID
    if (parsed.kind === 'slot' && parsed.slotId && isValidId(parsed.slotId)) {
      let slot = catalog.slots.find((s) => s.id === parsed.slotId);
      if (!slot) {
        const slotRes = await safeFetchText(
          `${ABEMA_API_BASE}/broadcast/slots/${encodeURIComponent(parsed.slotId)}`,
          { timeoutMs: 8000, maxBytes: 1 * 1024 * 1024 }
        );
        if (slotRes.ok) {
          const json = JSON.parse(slotRes.body) as { slot?: Record<string, unknown> };
          if (json.slot) {
            slot = mapSlot(json.slot, channelMap) ?? undefined;
          }
        }
      }
      if (!slot) {
        res.status(404).json({
          ok: false,
          message: `放送枠「${parsed.slotId}」の情報を取得できませんでした。放送終了・削除された可能性があります。`,
        });
        return;
      }
      const item: ExtractedStreamItem = {
        id: `slot_${slot.id}`,
        kind: 'slot',
        title: slot.title,
        subtitle: slot.channelName,
        channelId: slot.channelId,
        channelName: slot.channelName,
        slotId: slot.id,
        programId: slot.programId,
        seriesId: slot.seriesId,
        abemaUrl: slot.abemaUrl,
        thumbnailUrl: slot.thumbnailUrl,
        startAt: slot.startAt,
        endAt: slot.endAt,
        timeshiftFreeEndAt: slot.timeshiftFreeEndAt,
        regionPolicy: slot.regionPolicyLinear,
        highlight: slot.highlight,
        content: slot.content,
        casts: slot.casts,
        crews: slot.crews,
        copyrights: slot.copyrights,
        viewCount: slot.viewCount,
        commentCount: slot.commentCount,
        playback: slot.playback,
        commands: buildCliCommands({
          abemaUrl: slot.abemaUrl,
          hlsUrl: slot.playback.hls,
          outputName: `${slot.channelId}_${slot.id}`,
        }),
        extractedAt: nowIso,
      };
      res.json({ ok: true, item });
      return;
    }

    // Episode / Series VOD lookup
    const authHeaders = getOptionalAuthHeaders();
    if (parsed.kind === 'episode' && parsed.programId && isValidId(parsed.programId)) {
      if (authHeaders) {
        const vodRes = await safeFetchText(
          `${ABEMA_API_BASE}/video/programs/${encodeURIComponent(parsed.programId)}`,
          { headers: authHeaders, timeoutMs: 8000 }
        );
        if (vodRes.ok) {
          const prog = JSON.parse(vodRes.body) as Record<string, unknown>;
          const episode = (prog.episode ?? {}) as Record<string, unknown>;
          const series = (prog.series ?? {}) as Record<string, unknown>;
          const pb = sanitizePlaybackLinks(prog.playback as Record<string, unknown> | undefined);
          const epTitle = decodeHtmlEntities(
            `${typeof series.title === 'string' ? series.title : ''} ${typeof episode.title === 'string' ? episode.title : ''}`.trim() ||
              parsed.programId
          );
          const item: ExtractedStreamItem = {
            id: `ep_${parsed.programId}`,
            kind: 'episode',
            title: epTitle,
            subtitle: typeof series.id === 'string' ? `シリーズID: ${series.id}` : parsed.programId,
            programId: parsed.programId,
            seriesId: typeof series.id === 'string' ? series.id : parsed.seriesId,
            abemaUrl: `https://abema.tv/video/episode/${encodeURIComponent(parsed.programId)}`,
            content: typeof episode.content === 'string' ? decodeHtmlEntities(episode.content) : undefined,
            playback: pb,
            commands: buildCliCommands({
              abemaUrl: `https://abema.tv/video/episode/${parsed.programId}`,
              hlsUrl: pb.hls,
              outputName: parsed.programId,
            }),
            extractedAt: nowIso,
          };
          res.json({ ok: true, item });
          return;
        }
      }

      // Check if currently airing in live slots & check public VOD preview availability
      const liveMatch = extractSlotFromCatalogByProgramOrSeries(
        catalog,
        parsed.programId,
        parsed.seriesId
      );
      const vodPlayable = await checkVodPreviewAvailable(parsed.programId);
      const vodPreviewUrl = vodPlayable ? buildVodPreviewUrl(parsed.programId) : undefined;
      const abemaUrl = `https://abema.tv/video/episode/${encodeURIComponent(parsed.programId)}`;
      const mergedPlayback = {
        ...(liveMatch?.playback || {}),
        ...(vodPreviewUrl ? { vodPreview: vodPreviewUrl } : {}),
        ...(!liveMatch?.playback.hls && vodPreviewUrl ? { hls: vodPreviewUrl } : {}),
      };
      const item: ExtractedStreamItem = {
        id: `ep_${parsed.programId}`,
        kind: 'episode',
        title: liveMatch?.title || `エピソード ${parsed.programId}`,
        subtitle: vodPlayable
          ? 'VOD（全編）再生可'
          : liveMatch
            ? `${liveMatch.channelName} で現在放送中`
            : 'VODエピソードURL（認証トークン未設定のためCLIコマンドのみ生成）',
        channelId: liveMatch?.channelId,
        channelName: liveMatch?.channelName,
        slotId: liveMatch?.id,
        programId: parsed.programId,
        seriesId: parsed.seriesId,
        abemaUrl,
        thumbnailUrl: liveMatch?.thumbnailUrl,
        startAt: liveMatch?.startAt,
        endAt: liveMatch?.endAt,
        highlight: liveMatch?.highlight,
        content: liveMatch?.content,
        casts: liveMatch?.casts,
        crews: liveMatch?.crews,
        copyrights: liveMatch?.copyrights,
        viewCount: liveMatch?.viewCount,
        commentCount: liveMatch?.commentCount,
        playback: mergedPlayback,
        commands: buildCliCommands({
          abemaUrl,
          hlsUrl: mergedPlayback.hls,
          outputName: parsed.programId,
        }),
        requiresTokenForVod: !authHeaders && !vodPlayable,
        note: vodPlayable
          ? '公開VOD（Preview HLS）が再生可能です。そのままプレイヤーでシーク再生できます。'
          : authHeaders
            ? 'VOD APIから詳細を取得できなかったため、ページURLと抽出コマンドを生成しました。'
            : 'このエピソードは公開VOD（Preview）として再生できませんでした（プレミアム限定または非対応）。ローカル環境では yt-dlp / streamlink コマンドをご利用ください。',
        extractedAt: nowIso,
      };
      res.json({ ok: true, item });
      return;
    }

    if (parsed.kind === 'series' && parsed.seriesId && isValidId(parsed.seriesId)) {
      const liveMatch = extractSlotFromCatalogByProgramOrSeries(catalog, undefined, parsed.seriesId);
      const abemaUrl = `https://abema.tv/video/title/${encodeURIComponent(parsed.seriesId)}`;
      let title = liveMatch?.title || `シリーズ ${parsed.seriesId}`;
      let content = liveMatch?.content;
      let playback = liveMatch?.playback || {};

      if (authHeaders) {
        const sRes = await safeFetchText(
          `${ABEMA_API_BASE}/video/series/${encodeURIComponent(parsed.seriesId)}`,
          { headers: authHeaders, timeoutMs: 8000 }
        );
        if (sRes.ok) {
          const sJson = JSON.parse(sRes.body) as Record<string, unknown>;
          if (typeof sJson.title === 'string') title = decodeHtmlEntities(sJson.title);
          if (typeof sJson.content === 'string') content = decodeHtmlEntities(sJson.content);
        }
      }

      const item: ExtractedStreamItem = {
        id: `series_${parsed.seriesId}`,
        kind: 'series',
        title,
        subtitle: liveMatch
          ? `${liveMatch.channelName} で現在放送中`
          : `シリーズID: ${parsed.seriesId}`,
        channelId: liveMatch?.channelId,
        channelName: liveMatch?.channelName,
        slotId: liveMatch?.id,
        seriesId: parsed.seriesId,
        abemaUrl,
        thumbnailUrl: liveMatch?.thumbnailUrl,
        content,
        playback,
        commands: buildCliCommands({
          abemaUrl,
          hlsUrl: playback.hls,
          outputName: parsed.seriesId,
        }),
        requiresTokenForVod: !authHeaders,
        note: authHeaders
          ? undefined
          : 'VODシリーズの全話一覧取得にはサーバー環境変数 ABEMA_TOKEN が必要です。現在は放送中の関連枠およびCLI抽出コマンドを表示しています。',
        extractedAt: nowIso,
      };
      res.json({ ok: true, item });
      return;
    }

    res.status(400).json({ ok: false, message: '入力IDの形式が無効です。' });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'ストリーム抽出中にエラーが発生しました。';
    res.status(502).json({ ok: false, message });
  }
});

// Inspect & parse an allowlisted ABEMA M3U8 URL
app.post('/api/hls-inspect', async (req, res) => {
  const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
  const validated = validateAllowedAbemaUrl(url);
  if (!validated) {
    const response: HlsProbeResponse = {
      ok: false,
      url,
      httpStatus: 400,
      geoBlocked: false,
      message:
        '許可されていないURLです。ABEMA配信ドメイン（*.akamaized.net / *.abema-tv.com 等）のHTTPS URLを指定してください。',
    };
    res.status(400).json(response);
    return;
  }

  try {
    const result = await safeFetchText(validated.toString(), {
      timeoutMs: 8000,
      maxBytes: 1024 * 1024,
    });

    if (result.status === 403) {
      const response: HlsProbeResponse = {
        ok: false,
        url: validated.toString(),
        httpStatus: 403,
        contentType: result.contentType,
        geoBlocked: true,
        message:
          'サーバーからのアクセスが拒否されました（HTTP 403）。ABEMAの配信CDN（Akamai）は日本国内IPやブラウザセッションを要求する場合があります。日本国内ネットワークから直接プレイヤーで再生するか、取得したM3U8テキストを下部のテキスト解析欄に貼り付けてください。',
        rawSnippet: result.body.slice(0, 320),
      };
      res.json(response);
      return;
    }

    if (!result.ok) {
      const response: HlsProbeResponse = {
        ok: false,
        url: validated.toString(),
        httpStatus: result.status,
        contentType: result.contentType,
        geoBlocked: false,
        message: `M3U8の取得に失敗しました（HTTP ${result.status}）。`,
      };
      res.json(response);
      return;
    }

    const analysis = parseM3u8Playlist(result.body, result.finalUrl);
    if (analysis.type === 'invalid') {
      const response: HlsProbeResponse = {
        ok: false,
        url: validated.toString(),
        httpStatus: result.status,
        contentType: result.contentType,
        geoBlocked: false,
        message: '有効なM3U8プレイリスト（#EXTM3U）ではありませんでした。',
        rawSnippet: result.body.slice(0, 320),
      };
      res.json(response);
      return;
    }

    const response: HlsProbeResponse = {
      ok: true,
      url: validated.toString(),
      httpStatus: result.status,
      contentType: result.contentType,
      geoBlocked: false,
      message:
        analysis.type === 'master'
          ? `マスタープレイリストを解析しました（${analysis.variants.length}画質バリエーション）。`
          : `メディアプレイリストを解析しました（${analysis.segmentCount}セグメント）。`,
      analysis,
      rawSnippet: result.body.slice(0, 600),
    };
    res.json(response);
  } catch (err) {
    const response: HlsProbeResponse = {
      ok: false,
      url: validated.toString(),
      httpStatus: 0,
      geoBlocked: false,
      message: err instanceof Error ? err.message : '通信エラーが発生しました。',
    };
    res.status(502).json(response);
  }
});

// Optional VOD keyword search (active only when ABEMA_TOKEN env var is configured)
app.get('/api/vod-search', async (req, res) => {
  const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const authHeaders = getOptionalAuthHeaders();

  if (!authHeaders) {
    const payload: VodSearchResponse = {
      ok: false,
      configured: false,
      message:
        'ABEMA VOD検索APIを利用するには、サーバー環境変数 ABEMA_TOKEN を設定してください。現在はライブ放送・全60チャンネルのリアルタイム検索が利用できます。',
      items: [],
    };
    res.json(payload);
    return;
  }

  if (!query || query.length > 120) {
    res.status(400).json({ ok: false, configured: true, message: '検索キーワードを入力してください。', items: [] });
    return;
  }

  try {
    const apiUrl = `${ABEMA_API_BASE}/search?query=${encodeURIComponent(query)}&limit=24`;
    const result = await safeFetchText(apiUrl, { headers: authHeaders, timeoutMs: 8000 });
    if (!result.ok) {
      res.status(result.status === 401 ? 401 : 502).json({
        ok: false,
        configured: true,
        message: `VOD検索APIがエラーを返しました (HTTP ${result.status})`,
        items: [],
      });
      return;
    }

    const json = JSON.parse(result.body) as Record<string, unknown>;
    const rawPrograms = Array.isArray(json.programs) ? json.programs : [];
    const items: VodSearchItem[] = [];
    for (const raw of rawPrograms) {
      if (!raw || typeof raw !== 'object') continue;
      const p = raw as Record<string, unknown>;
      const id = typeof p.id === 'string' ? p.id : '';
      if (!id || !isValidId(id)) continue;
      const ep = (p.episode ?? {}) as Record<string, unknown>;
      const ser = (p.series ?? {}) as Record<string, unknown>;
      const label = (p.label ?? {}) as Record<string, unknown>;
      const pb = sanitizePlaybackLinks(p.playback as Record<string, unknown> | undefined);
      items.push({
        id,
        seriesId: typeof ser.id === 'string' ? ser.id : undefined,
        title: decodeHtmlEntities(
          (typeof ep.title === 'string' && ep.title) ||
            (typeof p.title === 'string' && p.title) ||
            id
        ),
        seriesTitle: typeof ser.title === 'string' ? decodeHtmlEntities(ser.title) : undefined,
        description: typeof ep.content === 'string' ? decodeHtmlEntities(ep.content) : undefined,
        isFree: label.free === true,
        abemaUrl: `https://abema.tv/video/episode/${encodeURIComponent(id)}`,
        hlsUrl: pb.hls,
      });
    }

    const payload: VodSearchResponse = {
      ok: true,
      configured: true,
      items,
    };
    res.json(payload);
  } catch (err) {
    res.status(502).json({
      ok: false,
      configured: true,
      message: err instanceof Error ? err.message : 'VOD検索中にエラーが発生しました。',
      items: [],
    });
  }
});

// Downloadable M3U playlist export for live channels
app.get('/api/export/m3u', async (req, res) => {
  try {
    const catalog = await fetchLiveCatalog();
    const category = typeof req.query.category === 'string' ? req.query.category : 'all';
    const region = typeof req.query.region === 'string' ? req.query.region : 'all';
    const query = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';

    const slotByChannel = new Map<string, AbemaSlot>();
    for (const s of catalog.slots) {
      if (!slotByChannel.has(s.channelId)) slotByChannel.set(s.channelId, s);
    }

    const filtered = catalog.channels.filter((ch) => {
      if (category !== 'all' && ch.category !== category) return false;
      if (region === 'global' && ch.broadcastRegionPolicy !== 0) return false;
      if (region === 'japan' && ch.broadcastRegionPolicy !== 1) return false;
      if (query) {
        const slot = slotByChannel.get(ch.id);
        const hay = `${ch.id} ${ch.name} ${slot?.title || ''} ${slot?.casts.join(' ') || ''}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    const m3uContent = generateM3uFile(
      filtered.map((ch) => {
        const slot = slotByChannel.get(ch.id);
        return {
          id: ch.id,
          name: slot ? `${ch.name} - ${slot.title}` : ch.name,
          group: CATEGORY_LABELS[ch.category],
          logo: slot?.thumbnailUrl,
          hlsUrl: ch.playback.hls,
        };
      })
    );

    const safeTag = category.replace(/[^a-z0-9_-]/gi, '') || 'all';
    res.setHeader('Content-Type', 'audio/x-mpegurl; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="abema_${safeTag}.m3u"`);
    res.send(m3uContent);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'M3U生成に失敗しました。';
    res.status(502).json({ ok: false, message });
  }
});

// Unknown /api route handler
app.use('/api', (_req, res) => {
  res.status(404).json({ ok: false, message: 'APIエンドポイントが見つかりません。' });
});


export default app;
