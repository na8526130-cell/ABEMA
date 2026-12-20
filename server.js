// server.ts
import "dotenv/config";
import express2 from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// server/api.ts
import "dotenv/config";
import express from "express";
import { Readable } from "node:stream";

// src/shared/abemaParser.ts
var CATEGORY_LABELS = {
  all: "\u3059\u3079\u3066",
  anime: "\u30A2\u30CB\u30E1",
  news: "\u30CB\u30E5\u30FC\u30B9",
  drama: "\u30C9\u30E9\u30DE\u30FB\u97D3\u6D41",
  variety: "\u30D0\u30E9\u30A8\u30C6\u30A3",
  sports: "\u30B9\u30DD\u30FC\u30C4\u30FB\u683C\u95D8",
  movie: "\u6620\u753B\u30FB\u97F3\u697D",
  other: "\u305D\u306E\u4ED6"
};
function decodeHtmlEntities(input) {
  if (!input) return "";
  return input.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ");
}
function classifyChannel(id, name) {
  const key = `${id} ${name}`.toLowerCase();
  if (key.includes("anime") || key.includes("isekai") || key.includes("pokemon") || key.includes("doraemon") || key.includes("crayon") || key.includes("conan") || key.includes("gundam") || key.includes("onepiece") || key.includes("naruto") || key.includes("jojo") || key.includes("family-anime") || key.includes("\u30A2\u30CB\u30E1") || key.includes("\u58F0\u512A")) {
    return "anime";
  }
  if (key.includes("news") || key.includes("\u30CB\u30E5\u30FC\u30B9") || key.includes("\u4F1A\u898B") || key.includes("\u5831\u9053")) {
    return "news";
  }
  if (key.includes("drama") || key.includes("asia") || key.includes("k-world") || key.includes("kpop") || key.includes("\u30C9\u30E9\u30DE") || key.includes("\u97D3\u6D41") || key.includes("\u83EF\u6D41") || key.includes("k world")) {
    return "drama";
  }
  if (key.includes("sport") || key.includes("fight") || key.includes("sumo") || key.includes("baseball") || key.includes("soccer") || key.includes("shogi") || key.includes("mahjong") || key.includes("keirin") || key.includes("boat") || key.includes("fishing") || key.includes("\u30B9\u30DD\u30FC\u30C4") || key.includes("\u683C\u95D8") || key.includes("\u5927\u76F8\u64B2") || key.includes("\u91CE\u7403") || key.includes("\u30B5\u30C3\u30AB\u30FC") || key.includes("\u9EBB\u96C0") || key.includes("\u5C06\u68CB") || key.includes("\u7AF6\u8F2A") || key.includes("\u30DC\u30FC\u30C8")) {
    return "sports";
  }
  if (key.includes("movie") || key.includes("cinema") || key.includes("music") || key.includes("hiphop") || key.includes("\u6620\u753B") || key.includes("\u97F3\u697D") || key.includes("hip hop")) {
    return "movie";
  }
  if (key.includes("special") || key.includes("variety") || key.includes("reality") || key.includes("love") || key.includes("\u30D0\u30E9\u30A8\u30C6\u30A3") || key.includes("\u604B\u611B")) {
    return "variety";
  }
  return "other";
}
function buildThumbnailUrl(thumb) {
  if (!thumb?.id || !thumb?.name) return void 0;
  const idSafe = /^[A-Za-z0-9_-]+$/.test(thumb.id);
  const nameSafe = /^[A-Za-z0-9_-]+$/.test(thumb.name);
  if (!idSafe || !nameSafe) return void 0;
  const versionPart = thumb.version ? `?version=${encodeURIComponent(String(thumb.version))}` : "";
  return `https://image.p-c2-x.abema-tv.com/image/programs/${thumb.id}/${thumb.name}.png${versionPart}`;
}
function parseAbemaInput(rawInput) {
  const raw = rawInput.trim();
  if (!raw) return { kind: "unknown", raw };
  if (/^https:\/\/[^\s]+\.m3u8(\?[^\s]*)?$/i.test(raw)) {
    return { kind: "m3u8", raw, url: raw };
  }
  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      const host = parsed.hostname.toLowerCase();
      if (host === "abema.tv" || host === "www.abema.tv") {
        const parts = parsed.pathname.split("/").filter(Boolean);
        if (parts[0] === "now-on-air" && parts[1]) {
          return { kind: "channel", raw, channelId: parts[1], url: parsed.toString() };
        }
        if (parts[0] === "channels" && parts[1] && parts[2] === "slots" && parts[3]) {
          return {
            kind: "slot",
            raw,
            channelId: parts[1],
            slotId: parts[3],
            url: parsed.toString()
          };
        }
        if (parts[0] === "video" && parts[1] === "episode" && parts[2]) {
          return {
            kind: "episode",
            raw,
            programId: parts[2],
            seriesId: parts[2].split("_")[0],
            url: parsed.toString()
          };
        }
        if (parts[0] === "video" && parts[1] === "title" && parts[2]) {
          return {
            kind: "series",
            raw,
            seriesId: parts[2],
            url: parsed.toString()
          };
        }
      }
    } catch {
      return { kind: "unknown", raw };
    }
  }
  if (/^\d+-\d+_s\d+_p\d+$/i.test(raw)) {
    return {
      kind: "episode",
      raw,
      programId: raw,
      seriesId: raw.split("_")[0],
      url: `https://abema.tv/video/episode/${raw}`
    };
  }
  if (/^\d+-\d+$/.test(raw)) {
    return {
      kind: "series",
      raw,
      seriesId: raw,
      url: `https://abema.tv/video/title/${raw}`
    };
  }
  if (/^[A-Za-z0-9]{12,18}$/.test(raw)) {
    return { kind: "slot", raw, slotId: raw };
  }
  if (/^[a-z0-9]+(-[a-z0-9]+)*$/.test(raw)) {
    return {
      kind: "channel",
      raw,
      channelId: raw,
      url: `https://abema.tv/now-on-air/${raw}`
    };
  }
  return { kind: "unknown", raw };
}
function escapeShellArg(val) {
  return `'${val.replace(/'/g, "'\\''")}'`;
}
function buildCliCommands(params) {
  const safeBase = (params.outputName || "abema_stream").replace(/[\\/:*?"<>|]+/g, "_").replace(/\s+/g, "_").slice(0, 60);
  const ytdlpTarget = params.abemaUrl || params.hlsUrl || "";
  const streamTarget = params.hlsUrl || params.abemaUrl || "";
  return {
    ytdlp: ytdlpTarget ? `yt-dlp -f "bestvideo+bestaudio/best" --no-part ${escapeShellArg(ytdlpTarget)}` : "# \u5BFE\u8C61URL\u304C\u898B\u3064\u304B\u308A\u307E\u305B\u3093",
    ffmpeg: params.hlsUrl ? `ffmpeg -headers "Origin: https://abema.tv\\r\\nReferer: https://abema.tv/\\r\\n" -i ${escapeShellArg(params.hlsUrl)} -c copy -bsf:a aac_adtstoasc ${escapeShellArg(`${safeBase}.mp4`)}` : "# \u76F4\u63A5HLS URL\u3092\u53D6\u5F97\u3067\u304D\u305F\u5834\u5408\u306B\u5229\u7528\u3067\u304D\u307E\u3059",
    streamlink: streamTarget ? `streamlink --http-header "Origin=https://abema.tv" --http-header "Referer=https://abema.tv/" ${escapeShellArg(streamTarget)} best -o ${escapeShellArg(`${safeBase}.ts`)}` : "# \u5BFE\u8C61URL\u304C\u898B\u3064\u304B\u308A\u307E\u305B\u3093"
  };
}
function parseAttributes(attrString) {
  const attrs = {};
  const regex = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g;
  let match;
  while ((match = regex.exec(attrString)) !== null) {
    attrs[match[1]] = match[3] !== void 0 ? match[3] : match[2];
  }
  return attrs;
}
function resolvePlaylistUrl(line, baseUrl) {
  const trimmed = line.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (!baseUrl) return trimmed;
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return trimmed;
  }
}
function parseM3u8Playlist(content, baseUrl) {
  const lines = content.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
  if (!lines.length || !lines[0].startsWith("#EXTM3U")) {
    return {
      type: "invalid",
      baseUrl,
      isEndList: false,
      totalDurationSec: 0,
      segmentCount: 0,
      variants: [],
      audioTracks: [],
      keys: [],
      sampleSegments: [],
      rawLines: lines.length,
      hasDrmOrEncryption: false
    };
  }
  let version;
  let targetDuration;
  let playlistType;
  let isEndList = false;
  let totalDurationSec = 0;
  let segmentCount = 0;
  const variants = [];
  const audioTracks = [];
  const keys = [];
  const sampleSegments = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("#EXT-X-VERSION:")) {
      const n = Number(line.slice("#EXT-X-VERSION:".length));
      if (Number.isFinite(n)) version = n;
    } else if (line.startsWith("#EXT-X-TARGETDURATION:")) {
      const n = Number(line.slice("#EXT-X-TARGETDURATION:".length));
      if (Number.isFinite(n)) targetDuration = n;
    } else if (line.startsWith("#EXT-X-PLAYLIST-TYPE:")) {
      playlistType = line.slice("#EXT-X-PLAYLIST-TYPE:".length).trim();
    } else if (line === "#EXT-X-ENDLIST") {
      isEndList = true;
    } else if (line.startsWith("#EXT-X-KEY:")) {
      const attrs = parseAttributes(line.slice("#EXT-X-KEY:".length));
      keys.push({
        method: attrs.METHOD || "UNKNOWN",
        uri: attrs.URI ? resolvePlaylistUrl(attrs.URI, baseUrl) : void 0,
        keyFormat: attrs.KEYFORMAT,
        iv: attrs.IV
      });
    } else if (line.startsWith("#EXT-X-MEDIA:")) {
      const attrs = parseAttributes(line.slice("#EXT-X-MEDIA:".length));
      if (attrs.TYPE === "AUDIO") {
        audioTracks.push({
          groupId: attrs["GROUP-ID"] || "",
          name: attrs.NAME || "Audio",
          language: attrs.LANGUAGE,
          isDefault: attrs.DEFAULT === "YES",
          autoSelect: attrs.AUTOSELECT === "YES",
          uri: attrs.URI ? resolvePlaylistUrl(attrs.URI, baseUrl) : void 0
        });
      }
    } else if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const attrs = parseAttributes(line.slice("#EXT-X-STREAM-INF:".length));
      const nextLine = lines[i + 1];
      if (nextLine && !nextLine.startsWith("#")) {
        const res = attrs.RESOLUTION;
        let width;
        let height;
        if (res && /^\d+x\d+$/i.test(res)) {
          const [w, h] = res.split("x").map(Number);
          width = w;
          height = h;
        }
        variants.push({
          url: resolvePlaylistUrl(nextLine, baseUrl),
          bandwidth: Number(attrs.BANDWIDTH) || 0,
          averageBandwidth: attrs["AVERAGE-BANDWIDTH"] ? Number(attrs["AVERAGE-BANDWIDTH"]) : void 0,
          resolution: res,
          width,
          height,
          frameRate: attrs["FRAME-RATE"] ? Number(attrs["FRAME-RATE"]) : void 0,
          codecs: attrs.CODECS,
          audioGroup: attrs.AUDIO,
          subtitlesGroup: attrs.SUBTITLES,
          name: attrs.NAME
        });
        i++;
      }
    } else if (line.startsWith("#EXTINF:")) {
      const rawInfo = line.slice("#EXTINF:".length);
      const commaIdx = rawInfo.indexOf(",");
      const durStr = commaIdx >= 0 ? rawInfo.slice(0, commaIdx) : rawInfo;
      const segTitle = commaIdx >= 0 ? rawInfo.slice(commaIdx + 1).trim() : void 0;
      const duration = Number(durStr) || 0;
      const nextLine = lines[i + 1];
      if (nextLine && !nextLine.startsWith("#")) {
        segmentCount++;
        totalDurationSec += duration;
        if (sampleSegments.length < 15) {
          sampleSegments.push({
            uri: resolvePlaylistUrl(nextLine, baseUrl),
            duration,
            title: segTitle || void 0
          });
        }
        i++;
      }
    }
  }
  variants.sort((a, b) => (b.height || 0) - (a.height || 0) || b.bandwidth - a.bandwidth);
  const hasDrmOrEncryption = keys.some((k) => k.method.toUpperCase() !== "NONE");
  return {
    type: variants.length > 0 ? "master" : "media",
    baseUrl,
    version,
    targetDuration,
    playlistType,
    isEndList,
    totalDurationSec,
    segmentCount,
    variants,
    audioTracks,
    keys,
    sampleSegments,
    rawLines: lines.length,
    hasDrmOrEncryption
  };
}
function generateM3uFile(items) {
  const out = ["#EXTM3U"];
  for (const item of items) {
    if (!item.hlsUrl) continue;
    const safeName = item.name.replace(/[\r\n,]+/g, " ").trim();
    const safeGroup = (item.group || "ABEMA").replace(/["\r\n]+/g, "");
    const logoAttr = item.logo ? ` tvg-logo="${item.logo.replace(/"/g, "")}"` : "";
    out.push(
      `#EXTINF:-1 tvg-id="${item.id}"${logoAttr} group-title="${safeGroup}",${safeName}`
    );
    out.push("#EXTVLCOPT:http-referrer=https://abema.tv/");
    out.push(item.hlsUrl);
  }
  return out.join("\n") + "\n";
}
function isValidHttpsUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}
function sanitizePlaybackLinks(raw) {
  if (!raw || typeof raw !== "object") return {};
  const yospace = raw.yospace ?? {};
  const pick = (v) => typeof v === "string" && isValidHttpsUrl(v) ? v : void 0;
  return {
    hls: pick(raw.hls),
    hlsPreview: pick(raw.hlsPreview),
    dash: pick(raw.dash),
    dashIPTV: pick(raw.dashIPTV),
    yospaceHlsFPS: pick(yospace.hlsFPS),
    yospaceHlsPlayReady: pick(yospace.hlsPlayReady),
    yospaceDash: pick(yospace.dash)
  };
}

// src/shared/urlToken.ts
function encodeRelayToken(rawUrl) {
  const bytes = new TextEncoder().encode(rawUrl);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const base64 = typeof btoa === "function" ? btoa(binary) : Buffer.from(bytes).toString("base64");
  return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function decodeRelayToken(token) {
  if (!token || typeof token !== "string" || !/^[A-Za-z0-9_-]{4,2048}$/.test(token)) {
    return null;
  }
  try {
    let base64 = token.replace(/-/g, "+").replace(/_/g, "/");
    while (base64.length % 4 !== 0) {
      base64 += "=";
    }
    if (typeof atob === "function") {
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return new TextDecoder("utf-8").decode(bytes);
    }
    return Buffer.from(base64, "base64").toString("utf-8");
  } catch {
    return null;
  }
}
function buildOpaqueStreamUrl(targetUrl) {
  return `/api/s/${encodeRelayToken(targetUrl)}`;
}

// server/abemaSecurity.ts
var EXACT_ALLOWED_HOSTS = /* @__PURE__ */ new Set([
  "abema.tv",
  "www.abema.tv",
  "api.p-c3-e.abema-tv.com",
  "image.p-c2-x.abema-tv.com",
  "license.p-c3-e.abema-tv.com",
  "linear-abematv.akamaized.net",
  "ds-linear-abematv.akamaized.net",
  "vod-abematv.akamaized.net",
  "ds-vod-abematv.akamaized.net"
]);
var ALLOWED_SUFFIXES = [
  ".abema-tv.com",
  ".abema.tv",
  ".abema.io",
  ".akamaized.net"
];
var ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;
function isValidId(value) {
  return typeof value === "string" && ID_PATTERN.test(value);
}
function isIpLiteral(hostname) {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return true;
  if (hostname.includes(":") || hostname.startsWith("[")) return true;
  return false;
}
function validateAllowedAbemaUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  if (!host || host === "localhost" || isIpLiteral(host)) return null;
  const allowed = EXACT_ALLOWED_HOSTS.has(host) || ALLOWED_SUFFIXES.some((suffix) => host.endsWith(suffix));
  if (!allowed) return null;
  return parsed;
}
function isAllowedPreviewKeyUrl(rawUrl) {
  const parsed = validateAllowedAbemaUrl(rawUrl);
  if (!parsed) return false;
  return parsed.hostname.toLowerCase() === "license.p-c3-e.abema-tv.com" && parsed.pathname.startsWith("/abematv-hls-preview");
}
function validateStreamProxyUrl(rawUrl) {
  const parsed = validateAllowedAbemaUrl(rawUrl);
  if (!parsed) return null;
  const host = parsed.hostname.toLowerCase();
  if (host === "license.p-c3-e.abema-tv.com") {
    return parsed.pathname.startsWith("/abematv-hls-preview") ? parsed : null;
  }
  if (host.endsWith(".abema-tv.com") && host !== "image.p-c2-x.abema-tv.com") {
    return null;
  }
  if (host === "abema.tv" || host === "www.abema.tv") {
    return null;
  }
  return parsed;
}
function rewriteM3u8ForProxy(body, baseUrl, proxyPathPrefix = "/api/stream/proxy", urlFormatter) {
  const toProxy = urlFormatter ?? ((abs) => `${proxyPathPrefix}?url=${encodeURIComponent(abs)}`);
  const lines = body.split(/\r?\n/);
  return lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith("#")) {
      if (trimmed.startsWith("#EXT-X-KEY:")) {
        return line.replace(/URI="([^"]+)"/g, (full, uri) => {
          if (uri.startsWith("abematv-license://")) return full;
          try {
            const abs = new URL(uri, baseUrl).toString();
            if (!isAllowedPreviewKeyUrl(abs)) return full;
            return `URI="${toProxy(abs)}"`;
          } catch {
            return full;
          }
        });
      }
      return line.replace(/URI="([^"]+)"/g, (full, uri) => {
        if (uri.startsWith("abematv-license://")) return full;
        try {
          const abs = new URL(uri, baseUrl).toString();
          if (!validateStreamProxyUrl(abs)) return full;
          return `URI="${toProxy(abs)}"`;
        } catch {
          return full;
        }
      });
    }
    if (trimmed.startsWith("abematv-license://")) return line;
    try {
      const abs = new URL(trimmed, baseUrl).toString();
      if (!validateStreamProxyUrl(abs)) return line;
      return toProxy(abs);
    } catch {
      return line;
    }
  }).join("\n");
}
async function safeFetchText(url, options = {}) {
  const timeoutMs = options.timeoutMs ?? 8e3;
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  let currentUrl = url;
  const maxRedirects = 3;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const validated = validateAllowedAbemaUrl(currentUrl);
    if (!validated) {
      throw new Error("\u8A31\u53EF\u3055\u308C\u3066\u3044\u306A\u3044\u30DB\u30B9\u30C8\u3078\u306E\u30EA\u30AF\u30A8\u30B9\u30C8\u306F\u30D6\u30ED\u30C3\u30AF\u3055\u308C\u307E\u3057\u305F\u3002");
    }
    const res = await fetch(validated.toString(), {
      method: "GET",
      redirect: "manual",
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; AbemaStream/1.0)",
        Origin: "https://abema.tv",
        Referer: "https://abema.tv/",
        ...options.headers || {}
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) {
        return {
          status: res.status,
          ok: false,
          contentType: res.headers.get("content-type") || "",
          body: "",
          finalUrl: validated.toString()
        };
      }
      const nextUrl = new URL(location, validated.toString()).toString();
      if (!validateAllowedAbemaUrl(nextUrl)) {
        throw new Error("\u30EA\u30C0\u30A4\u30EC\u30AF\u30C8\u5148\u304C\u8A31\u53EF\u3055\u308C\u3066\u3044\u306A\u3044\u30C9\u30E1\u30A4\u30F3\u3067\u3059\u3002");
      }
      currentUrl = nextUrl;
      continue;
    }
    const reader = res.body?.getReader();
    const chunks = [];
    let total = 0;
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new Error("\u30EC\u30B9\u30DD\u30F3\u30B9\u30B5\u30A4\u30BA\u304C\u4E0A\u9650\u3092\u8D85\u3048\u307E\u3057\u305F\u3002");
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
      contentType: res.headers.get("content-type") || "",
      body: new TextDecoder("utf-8").decode(merged),
      finalUrl: validated.toString()
    };
  }
  throw new Error("\u30EA\u30C0\u30A4\u30EC\u30AF\u30C8\u56DE\u6570\u304C\u4E0A\u9650\u3092\u8D85\u3048\u307E\u3057\u305F\u3002");
}

// server/api.ts
var ABEMA_API_BASE = "https://api.p-c3-e.abema-tv.com/v1";
var app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "512kb" }));
var catalogCache = null;
var VOD_PREVIEW_CACHE_TTL_MS = 5 * 6e4;
var vodAvailabilityCache = /* @__PURE__ */ new Map();
function buildVodPreviewUrl(programId) {
  return `https://vod-abematv.akamaized.net/preview/program/${encodeURIComponent(programId)}/playlist.m3u8`;
}
async function checkVodPreviewAvailable(programId) {
  if (!isValidId(programId)) return false;
  const cached = vodAvailabilityCache.get(programId);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.playable;
  }
  const url = buildVodPreviewUrl(programId);
  let playable = false;
  try {
    const res = await fetch(url, {
      method: "HEAD",
      headers: {
        Origin: "https://abema.tv",
        Referer: "https://abema.tv/",
        "User-Agent": "Mozilla/5.0 (compatible; AbemaStream/1.0)"
      },
      signal: AbortSignal.timeout(3e3)
    });
    playable = res.ok;
  } catch {
    playable = false;
  }
  vodAvailabilityCache.set(programId, {
    playable,
    expiresAt: Date.now() + VOD_PREVIEW_CACHE_TTL_MS
  });
  return playable;
}
async function enrichSlotsWithVodAvailability(slots) {
  const uniqueIds = Array.from(
    new Set(
      slots.map((s) => s.programId).filter((id) => Boolean(id && isValidId(id)))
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
        vodPreview: buildVodPreviewUrl(slot.programId)
      };
    }
  }
}
async function probeVodDurationSec(programId) {
  try {
    const subUrl = `https://vod-abematv.akamaized.net/preview/program/${encodeURIComponent(programId)}/240/playlist.m3u8?aver=2`;
    const res = await safeFetchText(subUrl, { timeoutMs: 4e3, maxBytes: 512 * 1024 });
    if (!res.ok) return void 0;
    const matches = res.body.matchAll(/#EXTINF:([0-9.]+)/g);
    let total = 0;
    for (const m of matches) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 0) total += n;
    }
    return total > 0 ? Math.round(total) : void 0;
  } catch {
    return void 0;
  }
}
function mapChannel(raw) {
  const id = typeof raw.id === "string" ? raw.id : "";
  const name = typeof raw.name === "string" ? raw.name : "";
  if (!id || !name || !isValidId(id)) return null;
  const statusObj = raw.status ?? {};
  const playback = sanitizePlaybackLinks(raw.playback);
  return {
    id,
    name: decodeHtmlEntities(name),
    category: classifyChannel(id, name),
    broadcastRegionPolicy: typeof raw.broadcastRegionPolicy === "number" ? raw.broadcastRegionPolicy : 1,
    playback,
    isLive: statusObj.isLive === true,
    abemaUrl: `https://abema.tv/now-on-air/${encodeURIComponent(id)}`
  };
}
function mapSlot(raw, channelMap) {
  const id = typeof raw.id === "string" ? raw.id : "";
  const channelId = typeof raw.channelId === "string" ? raw.channelId : "";
  const title = typeof raw.title === "string" ? raw.title : "";
  if (!id || !channelId || !isValidId(id) || !isValidId(channelId)) return null;
  const channel = channelMap.get(channelId);
  const thumbnails = raw.thumbnails ?? {};
  const defaultThumb = thumbnails.default ?? {};
  const credit = raw.credit ?? {};
  const stats = raw.stats ?? {};
  const shares = raw.shares ?? {};
  const twitter = shares.twitter ?? {};
  const others = shares.others ?? {};
  const flags = raw.flags ?? {};
  const regionPolicies = raw.broadcastRegionPolicies ?? {};
  const displayProgram = raw.displayProgram ?? {};
  const series = displayProgram.series ?? {};
  const season = displayProgram.season ?? {};
  const cleanList = (arr) => {
    if (!Array.isArray(arr)) return [];
    return arr.filter((v) => typeof v === "string" && v.trim().length > 0 && v.trim() !== "-").map((v) => decodeHtmlEntities(v.trim()));
  };
  const shareCopy = typeof others.copy === "string" && isValidHttpsUrl(others.copy) ? others.copy : void 0;
  return {
    id,
    title: decodeHtmlEntities(title || channel?.name || id),
    channelId,
    channelName: channel?.name || channelId,
    category: channel?.category || classifyChannel(channelId, title),
    startAt: typeof raw.startAt === "number" ? raw.startAt : 0,
    endAt: typeof raw.endAt === "number" ? raw.endAt : 0,
    timeshiftEndAt: typeof raw.timeshiftEndAt === "number" ? raw.timeshiftEndAt : void 0,
    timeshiftFreeEndAt: typeof raw.timeshiftFreeEndAt === "number" ? raw.timeshiftFreeEndAt : void 0,
    highlight: typeof raw.highlight === "string" ? decodeHtmlEntities(raw.highlight) : void 0,
    content: typeof raw.content === "string" ? decodeHtmlEntities(raw.content) : void 0,
    thumbnailUrl: buildThumbnailUrl(defaultThumb),
    casts: cleanList(credit.casts),
    crews: cleanList(credit.crews),
    copyrights: cleanList(credit.copyrights),
    viewCount: typeof stats.view === "number" ? stats.view : 0,
    commentCount: typeof stats.comment === "number" ? stats.comment : 0,
    hashtag: typeof twitter.hashtag === "string" ? twitter.hashtag : void 0,
    shareUrl: shareCopy,
    programId: typeof displayProgram.id === "string" ? displayProgram.id : void 0,
    seriesId: typeof series.id === "string" ? series.id : void 0,
    seasonId: typeof season.id === "string" ? season.id : void 0,
    chasePlay: flags.chasePlay === true,
    regionPolicyLinear: typeof regionPolicies.linear === "number" ? regionPolicies.linear : channel?.broadcastRegionPolicy ?? 1,
    regionPolicyTimeshift: typeof regionPolicies.timeshift === "number" ? regionPolicies.timeshift : channel?.broadcastRegionPolicy ?? 1,
    abemaUrl: `https://abema.tv/channels/${encodeURIComponent(channelId)}/slots/${encodeURIComponent(id)}`,
    playback: channel?.playback || {}
  };
}
async function fetchLiveCatalog(forceRefresh = false) {
  if (!forceRefresh && catalogCache && Date.now() < catalogCache.expiresAt) {
    return catalogCache.data;
  }
  const [channelsRes, slotsRes] = await Promise.all([
    safeFetchText(`${ABEMA_API_BASE}/channels`, { timeoutMs: 8e3, maxBytes: 2 * 1024 * 1024 }),
    safeFetchText(`${ABEMA_API_BASE}/broadcast/slots?limit=100`, {
      timeoutMs: 8e3,
      maxBytes: 4 * 1024 * 1024
    })
  ]);
  if (!channelsRes.ok) {
    throw new Error(`\u30C1\u30E3\u30F3\u30CD\u30EB\u4E00\u89A7\u306E\u53D6\u5F97\u306B\u5931\u6557\u3057\u307E\u3057\u305F (HTTP ${channelsRes.status})`);
  }
  if (!slotsRes.ok) {
    throw new Error(`\u653E\u9001\u67A0\u60C5\u5831\u306E\u53D6\u5F97\u306B\u5931\u6557\u3057\u307E\u3057\u305F (HTTP ${slotsRes.status})`);
  }
  const channelsJson = JSON.parse(channelsRes.body);
  const slotsJson = JSON.parse(slotsRes.body);
  const channels = [];
  const channelMap = /* @__PURE__ */ new Map();
  for (const raw of channelsJson.channels ?? []) {
    const mapped = mapChannel(raw);
    if (mapped) {
      channels.push(mapped);
      channelMap.set(mapped.id, mapped);
    }
  }
  const slots = [];
  for (const raw of slotsJson.slots ?? []) {
    const mapped = mapSlot(raw, channelMap);
    if (mapped) {
      slots.push(mapped);
    }
  }
  await enrichSlotsWithVodAvailability(slots);
  const data = {
    updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
    interval: typeof slotsJson.interval === "number" ? slotsJson.interval : 60,
    channels,
    slots,
    hasVodToken: Boolean(process.env.ABEMA_TOKEN?.trim())
  };
  catalogCache = {
    data,
    expiresAt: Date.now() + 3e4
  };
  return data;
}
function getOptionalAuthHeaders() {
  const token = process.env.ABEMA_TOKEN?.trim();
  if (!token) return null;
  return { Authorization: `bearer ${token}` };
}
function extractSlotFromCatalogByProgramOrSeries(catalog, programId, seriesId) {
  if (programId) {
    const hit = catalog.slots.find((s) => s.programId === programId);
    if (hit) return hit;
  }
  if (seriesId) {
    return catalog.slots.find((s) => s.seriesId === seriesId);
  }
  return void 0;
}
app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    hasVodToken: Boolean(process.env.ABEMA_TOKEN?.trim())
  });
});
app.get("/api/proxy/health", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({
    ok: true,
    mode: "builtin",
    service: "abema-builtin-relay",
    externalServerUsed: false
  });
});
app.options("/api/stream/proxy", (_req, res) => {
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Range, Content-Type");
  res.status(204).end();
});
async function handleStreamProxy(req, res, overrideRawUrl, useOpaqueTokens = false) {
  const rawUrl = typeof overrideRawUrl === "string" ? overrideRawUrl.trim() : typeof req.query.url === "string" ? req.query.url.trim() : "";
  const validated = validateStreamProxyUrl(rawUrl);
  if (!validated) {
    res.status(400).json({
      ok: false,
      message: "\u8A31\u53EF\u3055\u308C\u3066\u3044\u306A\u3044\u3001\u307E\u305F\u306F\u7121\u52B9\u306A\u30B9\u30C8\u30EA\u30FC\u30E0URL\u3067\u3059\u3002"
    });
    return;
  }
  const method = req.method.toUpperCase() === "HEAD" ? "HEAD" : "GET";
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15e3);
  const onClientClose = () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  };
  res.on("close", onClientClose);
  const upstreamHeaders = {
    Origin: "https://abema.tv",
    Referer: "https://abema.tv/",
    "User-Agent": "Mozilla/5.0 (compatible; AbemaStream/1.0)"
  };
  const rangeHeader = req.headers.range;
  if (typeof rangeHeader === "string" && rangeHeader.trim()) {
    upstreamHeaders.Range = rangeHeader;
  }
  try {
    let currentUrl = validated.toString();
    let upstreamRes = null;
    for (let hop = 0; hop <= 3; hop++) {
      upstreamRes = await fetch(currentUrl, {
        method,
        headers: upstreamHeaders,
        redirect: "manual",
        signal: controller.signal
      });
      if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
        const location = upstreamRes.headers.get("location");
        if (!location) break;
        const nextUrl = new URL(location, currentUrl).toString();
        if (!validateStreamProxyUrl(nextUrl)) {
          res.status(403).json({ ok: false, message: "\u30EA\u30C0\u30A4\u30EC\u30AF\u30C8\u5148\u304C\u8A31\u53EF\u3055\u308C\u3066\u3044\u307E\u305B\u3093\u3002" });
          return;
        }
        currentUrl = nextUrl;
        continue;
      }
      break;
    }
    if (!upstreamRes) {
      res.status(502).json({ ok: false, message: "\u4E0A\u6D41\u30B5\u30FC\u30D0\u30FC\u304B\u3089\u5FDC\u7B54\u304C\u3042\u308A\u307E\u305B\u3093\u3067\u3057\u305F\u3002" });
      return;
    }
    const contentType = upstreamRes.headers.get("content-type") || "";
    const lowerUrl = currentUrl.toLowerCase();
    const isM3u8 = lowerUrl.includes(".m3u8") || contentType.toLowerCase().includes("mpegurl");
    const isPreviewKey = isAllowedPreviewKeyUrl(currentUrl);
    if (isM3u8 && upstreamRes.ok && method === "GET") {
      const MAX_PLAYLIST_BYTES = 2 * 1024 * 1024;
      const buf = Buffer.from(await upstreamRes.arrayBuffer());
      if (buf.byteLength > MAX_PLAYLIST_BYTES) {
        res.status(502).json({ ok: false, message: "\u30D7\u30EC\u30A4\u30EA\u30B9\u30C8\u30B5\u30A4\u30BA\u304C\u4E0A\u9650\u3092\u8D85\u3048\u307E\u3057\u305F\u3002" });
        return;
      }
      const text = buf.toString("utf-8");
      const rewritten = useOpaqueTokens ? rewriteM3u8ForProxy(text, currentUrl, "/api/s", buildOpaqueStreamUrl) : rewriteM3u8ForProxy(text, currentUrl, "/api/stream/proxy");
      res.status(upstreamRes.status);
      res.setHeader("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.send(rewritten);
      return;
    }
    res.status(upstreamRes.status);
    if (contentType) {
      res.setHeader("Content-Type", isPreviewKey ? "application/octet-stream" : contentType);
    } else if (isPreviewKey) {
      res.setHeader("Content-Type", "application/octet-stream");
    }
    const contentLength = upstreamRes.headers.get("content-length");
    if (contentLength) res.setHeader("Content-Length", contentLength);
    const contentRange = upstreamRes.headers.get("content-range");
    if (contentRange) res.setHeader("Content-Range", contentRange);
    const acceptRanges = upstreamRes.headers.get("accept-ranges");
    if (acceptRanges) res.setHeader("Accept-Ranges", acceptRanges);
    res.setHeader(
      "Cache-Control",
      isPreviewKey ? "private, max-age=30" : "public, max-age=30"
    );
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (method === "HEAD" || !upstreamRes.body) {
      res.end();
      return;
    }
    const nodeStream = Readable.fromWeb(
      upstreamRes.body
    );
    nodeStream.on("error", () => {
      if (!res.headersSent) {
        res.status(502).end();
      } else {
        res.end();
      }
    });
    nodeStream.pipe(res);
  } catch (err) {
    if (!res.headersSent) {
      const isAbort = err instanceof Error && err.name === "AbortError";
      if (!isAbort) {
        res.status(502).json({ ok: false, message: "\u30B9\u30C8\u30EA\u30FC\u30E0\u4E2D\u7D99\u306B\u5931\u6557\u3057\u307E\u3057\u305F\u3002" });
      } else {
        res.status(504).end();
      }
    } else {
      res.end();
    }
  } finally {
    clearTimeout(timeoutId);
    res.off("close", onClientClose);
  }
}
app.get("/api/stream/proxy", (req, res) => {
  void handleStreamProxy(req, res, void 0, false);
});
app.head("/api/stream/proxy", (req, res) => {
  void handleStreamProxy(req, res, void 0, false);
});
app.get("/api/s/:token", (req, res) => {
  const decoded = decodeRelayToken(req.params.token);
  if (!decoded) {
    res.status(400).json({ ok: false, message: "\u7121\u52B9\u306A\u30C8\u30FC\u30AF\u30F3\u3067\u3059\u3002" });
    return;
  }
  void handleStreamProxy(req, res, decoded, true);
});
app.head("/api/s/:token", (req, res) => {
  const decoded = decodeRelayToken(req.params.token);
  if (!decoded) {
    res.status(400).json({ ok: false, message: "\u7121\u52B9\u306A\u30C8\u30FC\u30AF\u30F3\u3067\u3059\u3002" });
    return;
  }
  void handleStreamProxy(req, res, decoded, true);
});
app.get("/api/vod/check/:programId", async (req, res) => {
  const { programId } = req.params;
  if (!isValidId(programId)) {
    res.status(400).json({ ok: false, playable: false, message: "\u7121\u52B9\u306A\u756A\u7D44ID\u3067\u3059\u3002" });
    return;
  }
  const playable = await checkVodPreviewAvailable(programId);
  if (!playable) {
    res.json({
      ok: true,
      playable: false,
      programId,
      abemaUrl: `https://abema.tv/video/episode/${encodeURIComponent(programId)}`,
      message: "\u3053\u306E\u30A8\u30D4\u30BD\u30FC\u30C9\u306F\u516C\u958BVOD\uFF08Preview\uFF09\u3068\u3057\u3066\u518D\u751F\u3067\u304D\u307E\u305B\u3093\uFF08\u30D7\u30EC\u30DF\u30A2\u30E0\u9650\u5B9A\u307E\u305F\u306F\u975E\u5BFE\u5FDC\uFF09\u3002"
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
    durationSec
  });
});
var THUMB_CACHE_MAX = 250;
var THUMB_CACHE_TTL_MS = 10 * 6e4;
var thumbCache = /* @__PURE__ */ new Map();
function getCachedThumb(key) {
  const hit = thumbCache.get(key);
  if (!hit) return null;
  if (Date.now() >= hit.expiresAt) {
    thumbCache.delete(key);
    return null;
  }
  thumbCache.delete(key);
  thumbCache.set(key, hit);
  return hit.dataUri;
}
function setCachedThumb(key, dataUri) {
  if (thumbCache.size >= THUMB_CACHE_MAX) {
    const oldest = thumbCache.keys().next().value;
    if (oldest) thumbCache.delete(oldest);
  }
  thumbCache.set(key, { dataUri, expiresAt: Date.now() + THUMB_CACHE_TTL_MS });
}
async function handleThumbRequest(req, res, overrideRawUrl) {
  const rawUrl = typeof overrideRawUrl === "string" ? overrideRawUrl.trim() : typeof req.query.url === "string" ? req.query.url.trim() : "";
  const validated = validateAllowedAbemaUrl(rawUrl);
  if (!validated || validated.hostname.toLowerCase() !== "image.p-c2-x.abema-tv.com") {
    res.status(400).json({ ok: false, message: "\u8A31\u53EF\u3055\u308C\u3066\u3044\u306A\u3044\u753B\u50CFURL\u3067\u3059\u3002" });
    return;
  }
  const reqW = Number(req.query.w);
  const reqH = Number(req.query.h);
  const width = Number.isFinite(reqW) ? Math.min(640, Math.max(160, Math.round(reqW))) : 420;
  const height = Number.isFinite(reqH) ? Math.min(360, Math.max(90, Math.round(reqH))) : 236;
  validated.searchParams.set("width", String(width));
  validated.searchParams.set("height", String(height));
  validated.searchParams.set("quality", "70");
  const cacheKey = validated.toString();
  const cached = getCachedThumb(cacheKey);
  if (cached) {
    res.setHeader("Cache-Control", "public, max-age=600");
    res.json({ ok: true, dataUri: cached });
    return;
  }
  try {
    const imgRes = await fetch(cacheKey, {
      method: "GET",
      headers: {
        Origin: "https://abema.tv",
        Referer: "https://abema.tv/",
        "User-Agent": "Mozilla/5.0 (compatible; AbemaStream/1.0)"
      },
      signal: AbortSignal.timeout(6e3)
    });
    if (!imgRes.ok) {
      res.status(imgRes.status === 404 ? 404 : 502).json({
        ok: false,
        message: `\u30B5\u30E0\u30CD\u30A4\u30EB\u53D6\u5F97\u5931\u6557 (HTTP ${imgRes.status})`
      });
      return;
    }
    const contentType = (imgRes.headers.get("content-type") || "image/png").split(";")[0].trim();
    if (!contentType.startsWith("image/")) {
      res.status(502).json({ ok: false, message: "\u753B\u50CF\u5F62\u5F0F\u3067\u306F\u3042\u308A\u307E\u305B\u3093\u3002" });
      return;
    }
    const buf = Buffer.from(await imgRes.arrayBuffer());
    const MAX_IMG_BYTES = 1024 * 1024;
    if (buf.byteLength === 0 || buf.byteLength > MAX_IMG_BYTES) {
      res.status(502).json({ ok: false, message: "\u753B\u50CF\u30B5\u30A4\u30BA\u304C\u8A31\u5BB9\u7BC4\u56F2\u5916\u3067\u3059\u3002" });
      return;
    }
    const dataUri = `data:${contentType};base64,${buf.toString("base64")}`;
    setCachedThumb(cacheKey, dataUri);
    res.setHeader("Cache-Control", "public, max-age=600");
    res.json({ ok: true, dataUri });
  } catch {
    res.status(502).json({ ok: false, message: "\u30B5\u30E0\u30CD\u30A4\u30EB\u306E\u5909\u63DB\u306B\u5931\u6557\u3057\u307E\u3057\u305F\u3002" });
  }
}
app.get("/api/thumb", (req, res) => {
  void handleThumbRequest(req, res);
});
app.get("/api/t/:token", (req, res) => {
  const decoded = decodeRelayToken(req.params.token);
  if (!decoded) {
    res.status(400).json({ ok: false, message: "\u7121\u52B9\u306A\u30C8\u30FC\u30AF\u30F3\u3067\u3059\u3002" });
    return;
  }
  void handleThumbRequest(req, res, decoded);
});
app.get("/api/catalog", async (req, res) => {
  try {
    const force = req.query.refresh === "1";
    const data = await fetchLiveCatalog(force);
    res.json(data);
  } catch (err) {
    const message = err instanceof Error ? err.message : "ABEMA\u30C7\u30FC\u30BF\u306E\u53D6\u5F97\u4E2D\u306B\u30A8\u30E9\u30FC\u304C\u767A\u751F\u3057\u307E\u3057\u305F\u3002";
    res.status(502).json({ ok: false, message });
  }
});
app.get("/api/slot/:id", async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) {
    res.status(400).json({ ok: false, message: "\u7121\u52B9\u306A\u653E\u9001\u67A0ID\u3067\u3059\u3002" });
    return;
  }
  try {
    const [catalog, slotRes] = await Promise.all([
      fetchLiveCatalog(),
      safeFetchText(`${ABEMA_API_BASE}/broadcast/slots/${encodeURIComponent(id)}`, {
        timeoutMs: 8e3,
        maxBytes: 1 * 1024 * 1024
      })
    ]);
    if (!slotRes.ok) {
      res.status(slotRes.status === 404 ? 404 : 502).json({
        ok: false,
        message: `\u653E\u9001\u67A0\u60C5\u5831\u306E\u53D6\u5F97\u306B\u5931\u6557\u3057\u307E\u3057\u305F (HTTP ${slotRes.status})`
      });
      return;
    }
    const parsed = JSON.parse(slotRes.body);
    if (!parsed.slot) {
      res.status(404).json({ ok: false, message: "\u8A72\u5F53\u3059\u308B\u653E\u9001\u67A0\u304C\u898B\u3064\u304B\u308A\u307E\u305B\u3093\u3002" });
      return;
    }
    const channelMap = new Map(catalog.channels.map((c) => [c.id, c]));
    const slot = mapSlot(parsed.slot, channelMap);
    if (!slot) {
      res.status(404).json({ ok: false, message: "\u653E\u9001\u67A0\u30C7\u30FC\u30BF\u3092\u89E3\u6790\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F\u3002" });
      return;
    }
    res.json({ ok: true, slot });
  } catch (err) {
    const message = err instanceof Error ? err.message : "\u653E\u9001\u67A0\u306E\u53D6\u5F97\u306B\u5931\u6557\u3057\u307E\u3057\u305F\u3002";
    res.status(502).json({ ok: false, message });
  }
});
app.post("/api/extract", async (req, res) => {
  const rawInput = typeof req.body?.input === "string" ? req.body.input.trim() : "";
  if (!rawInput || rawInput.length > 1024) {
    res.status(400).json({
      ok: false,
      message: "ABEMA\u306EURL\u3001\u756A\u7D44ID\u3001\u307E\u305F\u306F\u30C1\u30E3\u30F3\u30CD\u30EBID\u3092\u5165\u529B\u3057\u3066\u304F\u3060\u3055\u3044\u3002"
    });
    return;
  }
  const parsed = parseAbemaInput(rawInput);
  if (parsed.kind === "unknown") {
    res.status(400).json({
      ok: false,
      message: "\u5165\u529B\u5F62\u5F0F\u3092\u8A8D\u8B58\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F\u3002\u4F8B: https://abema.tv/now-on-air/abema-anime \u3084 abema-news\u3001\u30B9\u30ED\u30C3\u30C8ID\u3001\u30A8\u30D4\u30BD\u30FC\u30C9ID"
    });
    return;
  }
  try {
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    if (parsed.kind === "m3u8" && parsed.url) {
      if (!validateAllowedAbemaUrl(parsed.url)) {
        res.status(400).json({
          ok: false,
          message: "ABEMA\u95A2\u9023\u30C9\u30E1\u30A4\u30F3\uFF08*.abema-tv.com / *.akamaized.net \u7B49\uFF09\u306EHTTPS URL\u306E\u307F\u5BFE\u5FDC\u3057\u3066\u3044\u307E\u3059\u3002"
        });
        return;
      }
      const item = {
        id: `m3u8_${Date.now()}`,
        kind: "m3u8",
        title: "\u76F4\u63A5\u6307\u5B9AM3U8\u30B9\u30C8\u30EA\u30FC\u30E0",
        subtitle: new URL(parsed.url).pathname,
        abemaUrl: parsed.url,
        playback: { hls: parsed.url },
        commands: buildCliCommands({
          abemaUrl: parsed.url,
          hlsUrl: parsed.url,
          outputName: "abema_hls_stream"
        }),
        note: "\u76F4\u63A5\u6307\u5B9A\u3055\u308C\u305FHLS\u30D7\u30EC\u30A4\u30EA\u30B9\u30C8URL\u3067\u3059\u3002\u300CM3U8\u89E3\u6790\u300D\u304B\u3089\u753B\u8CEA\u30D0\u30EA\u30A8\u30FC\u30B7\u30E7\u30F3\u3084\u6697\u53F7\u5316\u65B9\u5F0F\u3092\u691C\u67FB\u3067\u304D\u307E\u3059\u3002",
        extractedAt: nowIso
      };
      res.json({ ok: true, item });
      return;
    }
    const catalog = await fetchLiveCatalog();
    const channelMap = new Map(catalog.channels.map((c) => [c.id, c]));
    if (parsed.kind === "channel" && parsed.channelId && isValidId(parsed.channelId)) {
      const channel = channelMap.get(parsed.channelId);
      if (!channel) {
        res.status(404).json({
          ok: false,
          message: `\u30C1\u30E3\u30F3\u30CD\u30EB\u300C${parsed.channelId}\u300D\u304C\u898B\u3064\u304B\u308A\u307E\u305B\u3093\u3002\u73FE\u5728\u914D\u4FE1\u4E2D\u306E60\u30C1\u30E3\u30F3\u30CD\u30EB\u304B\u3089\u691C\u7D22\u3067\u304D\u307E\u3059\u3002`
        });
        return;
      }
      const currentSlot = catalog.slots.find((s) => s.channelId === channel.id);
      const item = {
        id: currentSlot ? `slot_${currentSlot.id}` : `ch_${channel.id}`,
        kind: "channel",
        title: currentSlot?.title || channel.name,
        subtitle: currentSlot ? `${channel.name}\uFF08\u653E\u9001\u4E2D\uFF09` : channel.id,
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
          outputName: `${channel.id}_${currentSlot?.id || "live"}`
        }),
        extractedAt: nowIso
      };
      res.json({ ok: true, item });
      return;
    }
    if (parsed.kind === "slot" && parsed.slotId && isValidId(parsed.slotId)) {
      let slot = catalog.slots.find((s) => s.id === parsed.slotId);
      if (!slot) {
        const slotRes = await safeFetchText(
          `${ABEMA_API_BASE}/broadcast/slots/${encodeURIComponent(parsed.slotId)}`,
          { timeoutMs: 8e3, maxBytes: 1 * 1024 * 1024 }
        );
        if (slotRes.ok) {
          const json = JSON.parse(slotRes.body);
          if (json.slot) {
            slot = mapSlot(json.slot, channelMap) ?? void 0;
          }
        }
      }
      if (!slot) {
        res.status(404).json({
          ok: false,
          message: `\u653E\u9001\u67A0\u300C${parsed.slotId}\u300D\u306E\u60C5\u5831\u3092\u53D6\u5F97\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F\u3002\u653E\u9001\u7D42\u4E86\u30FB\u524A\u9664\u3055\u308C\u305F\u53EF\u80FD\u6027\u304C\u3042\u308A\u307E\u3059\u3002`
        });
        return;
      }
      const item = {
        id: `slot_${slot.id}`,
        kind: "slot",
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
          outputName: `${slot.channelId}_${slot.id}`
        }),
        extractedAt: nowIso
      };
      res.json({ ok: true, item });
      return;
    }
    const authHeaders = getOptionalAuthHeaders();
    if (parsed.kind === "episode" && parsed.programId && isValidId(parsed.programId)) {
      if (authHeaders) {
        const vodRes = await safeFetchText(
          `${ABEMA_API_BASE}/video/programs/${encodeURIComponent(parsed.programId)}`,
          { headers: authHeaders, timeoutMs: 8e3 }
        );
        if (vodRes.ok) {
          const prog = JSON.parse(vodRes.body);
          const episode = prog.episode ?? {};
          const series = prog.series ?? {};
          const pb = sanitizePlaybackLinks(prog.playback);
          const epTitle = decodeHtmlEntities(
            `${typeof series.title === "string" ? series.title : ""} ${typeof episode.title === "string" ? episode.title : ""}`.trim() || parsed.programId
          );
          const item2 = {
            id: `ep_${parsed.programId}`,
            kind: "episode",
            title: epTitle,
            subtitle: typeof series.id === "string" ? `\u30B7\u30EA\u30FC\u30BAID: ${series.id}` : parsed.programId,
            programId: parsed.programId,
            seriesId: typeof series.id === "string" ? series.id : parsed.seriesId,
            abemaUrl: `https://abema.tv/video/episode/${encodeURIComponent(parsed.programId)}`,
            content: typeof episode.content === "string" ? decodeHtmlEntities(episode.content) : void 0,
            playback: pb,
            commands: buildCliCommands({
              abemaUrl: `https://abema.tv/video/episode/${parsed.programId}`,
              hlsUrl: pb.hls,
              outputName: parsed.programId
            }),
            extractedAt: nowIso
          };
          res.json({ ok: true, item: item2 });
          return;
        }
      }
      const liveMatch = extractSlotFromCatalogByProgramOrSeries(
        catalog,
        parsed.programId,
        parsed.seriesId
      );
      const vodPlayable = await checkVodPreviewAvailable(parsed.programId);
      const vodPreviewUrl = vodPlayable ? buildVodPreviewUrl(parsed.programId) : void 0;
      const abemaUrl = `https://abema.tv/video/episode/${encodeURIComponent(parsed.programId)}`;
      const mergedPlayback = {
        ...liveMatch?.playback || {},
        ...vodPreviewUrl ? { vodPreview: vodPreviewUrl } : {},
        ...!liveMatch?.playback.hls && vodPreviewUrl ? { hls: vodPreviewUrl } : {}
      };
      const item = {
        id: `ep_${parsed.programId}`,
        kind: "episode",
        title: liveMatch?.title || `\u30A8\u30D4\u30BD\u30FC\u30C9 ${parsed.programId}`,
        subtitle: vodPlayable ? "VOD\uFF08\u5168\u7DE8\uFF09\u518D\u751F\u53EF" : liveMatch ? `${liveMatch.channelName} \u3067\u73FE\u5728\u653E\u9001\u4E2D` : "VOD\u30A8\u30D4\u30BD\u30FC\u30C9URL\uFF08\u8A8D\u8A3C\u30C8\u30FC\u30AF\u30F3\u672A\u8A2D\u5B9A\u306E\u305F\u3081CLI\u30B3\u30DE\u30F3\u30C9\u306E\u307F\u751F\u6210\uFF09",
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
          outputName: parsed.programId
        }),
        requiresTokenForVod: !authHeaders && !vodPlayable,
        note: vodPlayable ? "\u516C\u958BVOD\uFF08Preview HLS\uFF09\u304C\u518D\u751F\u53EF\u80FD\u3067\u3059\u3002\u305D\u306E\u307E\u307E\u30D7\u30EC\u30A4\u30E4\u30FC\u3067\u30B7\u30FC\u30AF\u518D\u751F\u3067\u304D\u307E\u3059\u3002" : authHeaders ? "VOD API\u304B\u3089\u8A73\u7D30\u3092\u53D6\u5F97\u3067\u304D\u306A\u304B\u3063\u305F\u305F\u3081\u3001\u30DA\u30FC\u30B8URL\u3068\u62BD\u51FA\u30B3\u30DE\u30F3\u30C9\u3092\u751F\u6210\u3057\u307E\u3057\u305F\u3002" : "\u3053\u306E\u30A8\u30D4\u30BD\u30FC\u30C9\u306F\u516C\u958BVOD\uFF08Preview\uFF09\u3068\u3057\u3066\u518D\u751F\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F\uFF08\u30D7\u30EC\u30DF\u30A2\u30E0\u9650\u5B9A\u307E\u305F\u306F\u975E\u5BFE\u5FDC\uFF09\u3002\u30ED\u30FC\u30AB\u30EB\u74B0\u5883\u3067\u306F yt-dlp / streamlink \u30B3\u30DE\u30F3\u30C9\u3092\u3054\u5229\u7528\u304F\u3060\u3055\u3044\u3002",
        extractedAt: nowIso
      };
      res.json({ ok: true, item });
      return;
    }
    if (parsed.kind === "series" && parsed.seriesId && isValidId(parsed.seriesId)) {
      const liveMatch = extractSlotFromCatalogByProgramOrSeries(catalog, void 0, parsed.seriesId);
      const abemaUrl = `https://abema.tv/video/title/${encodeURIComponent(parsed.seriesId)}`;
      let title = liveMatch?.title || `\u30B7\u30EA\u30FC\u30BA ${parsed.seriesId}`;
      let content = liveMatch?.content;
      let playback = liveMatch?.playback || {};
      if (authHeaders) {
        const sRes = await safeFetchText(
          `${ABEMA_API_BASE}/video/series/${encodeURIComponent(parsed.seriesId)}`,
          { headers: authHeaders, timeoutMs: 8e3 }
        );
        if (sRes.ok) {
          const sJson = JSON.parse(sRes.body);
          if (typeof sJson.title === "string") title = decodeHtmlEntities(sJson.title);
          if (typeof sJson.content === "string") content = decodeHtmlEntities(sJson.content);
        }
      }
      const item = {
        id: `series_${parsed.seriesId}`,
        kind: "series",
        title,
        subtitle: liveMatch ? `${liveMatch.channelName} \u3067\u73FE\u5728\u653E\u9001\u4E2D` : `\u30B7\u30EA\u30FC\u30BAID: ${parsed.seriesId}`,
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
          outputName: parsed.seriesId
        }),
        requiresTokenForVod: !authHeaders,
        note: authHeaders ? void 0 : "VOD\u30B7\u30EA\u30FC\u30BA\u306E\u5168\u8A71\u4E00\u89A7\u53D6\u5F97\u306B\u306F\u30B5\u30FC\u30D0\u30FC\u74B0\u5883\u5909\u6570 ABEMA_TOKEN \u304C\u5FC5\u8981\u3067\u3059\u3002\u73FE\u5728\u306F\u653E\u9001\u4E2D\u306E\u95A2\u9023\u67A0\u304A\u3088\u3073CLI\u62BD\u51FA\u30B3\u30DE\u30F3\u30C9\u3092\u8868\u793A\u3057\u3066\u3044\u307E\u3059\u3002",
        extractedAt: nowIso
      };
      res.json({ ok: true, item });
      return;
    }
    res.status(400).json({ ok: false, message: "\u5165\u529BID\u306E\u5F62\u5F0F\u304C\u7121\u52B9\u3067\u3059\u3002" });
  } catch (err) {
    const message = err instanceof Error ? err.message : "\u30B9\u30C8\u30EA\u30FC\u30E0\u62BD\u51FA\u4E2D\u306B\u30A8\u30E9\u30FC\u304C\u767A\u751F\u3057\u307E\u3057\u305F\u3002";
    res.status(502).json({ ok: false, message });
  }
});
app.post("/api/hls-inspect", async (req, res) => {
  const url = typeof req.body?.url === "string" ? req.body.url.trim() : "";
  const validated = validateAllowedAbemaUrl(url);
  if (!validated) {
    const response = {
      ok: false,
      url,
      httpStatus: 400,
      geoBlocked: false,
      message: "\u8A31\u53EF\u3055\u308C\u3066\u3044\u306A\u3044URL\u3067\u3059\u3002ABEMA\u914D\u4FE1\u30C9\u30E1\u30A4\u30F3\uFF08*.akamaized.net / *.abema-tv.com \u7B49\uFF09\u306EHTTPS URL\u3092\u6307\u5B9A\u3057\u3066\u304F\u3060\u3055\u3044\u3002"
    };
    res.status(400).json(response);
    return;
  }
  try {
    const result = await safeFetchText(validated.toString(), {
      timeoutMs: 8e3,
      maxBytes: 1024 * 1024
    });
    if (result.status === 403) {
      const response2 = {
        ok: false,
        url: validated.toString(),
        httpStatus: 403,
        contentType: result.contentType,
        geoBlocked: true,
        message: "\u30B5\u30FC\u30D0\u30FC\u304B\u3089\u306E\u30A2\u30AF\u30BB\u30B9\u304C\u62D2\u5426\u3055\u308C\u307E\u3057\u305F\uFF08HTTP 403\uFF09\u3002ABEMA\u306E\u914D\u4FE1CDN\uFF08Akamai\uFF09\u306F\u65E5\u672C\u56FD\u5185IP\u3084\u30D6\u30E9\u30A6\u30B6\u30BB\u30C3\u30B7\u30E7\u30F3\u3092\u8981\u6C42\u3059\u308B\u5834\u5408\u304C\u3042\u308A\u307E\u3059\u3002\u65E5\u672C\u56FD\u5185\u30CD\u30C3\u30C8\u30EF\u30FC\u30AF\u304B\u3089\u76F4\u63A5\u30D7\u30EC\u30A4\u30E4\u30FC\u3067\u518D\u751F\u3059\u308B\u304B\u3001\u53D6\u5F97\u3057\u305FM3U8\u30C6\u30AD\u30B9\u30C8\u3092\u4E0B\u90E8\u306E\u30C6\u30AD\u30B9\u30C8\u89E3\u6790\u6B04\u306B\u8CBC\u308A\u4ED8\u3051\u3066\u304F\u3060\u3055\u3044\u3002",
        rawSnippet: result.body.slice(0, 320)
      };
      res.json(response2);
      return;
    }
    if (!result.ok) {
      const response2 = {
        ok: false,
        url: validated.toString(),
        httpStatus: result.status,
        contentType: result.contentType,
        geoBlocked: false,
        message: `M3U8\u306E\u53D6\u5F97\u306B\u5931\u6557\u3057\u307E\u3057\u305F\uFF08HTTP ${result.status}\uFF09\u3002`
      };
      res.json(response2);
      return;
    }
    const analysis = parseM3u8Playlist(result.body, result.finalUrl);
    if (analysis.type === "invalid") {
      const response2 = {
        ok: false,
        url: validated.toString(),
        httpStatus: result.status,
        contentType: result.contentType,
        geoBlocked: false,
        message: "\u6709\u52B9\u306AM3U8\u30D7\u30EC\u30A4\u30EA\u30B9\u30C8\uFF08#EXTM3U\uFF09\u3067\u306F\u3042\u308A\u307E\u305B\u3093\u3067\u3057\u305F\u3002",
        rawSnippet: result.body.slice(0, 320)
      };
      res.json(response2);
      return;
    }
    const response = {
      ok: true,
      url: validated.toString(),
      httpStatus: result.status,
      contentType: result.contentType,
      geoBlocked: false,
      message: analysis.type === "master" ? `\u30DE\u30B9\u30BF\u30FC\u30D7\u30EC\u30A4\u30EA\u30B9\u30C8\u3092\u89E3\u6790\u3057\u307E\u3057\u305F\uFF08${analysis.variants.length}\u753B\u8CEA\u30D0\u30EA\u30A8\u30FC\u30B7\u30E7\u30F3\uFF09\u3002` : `\u30E1\u30C7\u30A3\u30A2\u30D7\u30EC\u30A4\u30EA\u30B9\u30C8\u3092\u89E3\u6790\u3057\u307E\u3057\u305F\uFF08${analysis.segmentCount}\u30BB\u30B0\u30E1\u30F3\u30C8\uFF09\u3002`,
      analysis,
      rawSnippet: result.body.slice(0, 600)
    };
    res.json(response);
  } catch (err) {
    const response = {
      ok: false,
      url: validated.toString(),
      httpStatus: 0,
      geoBlocked: false,
      message: err instanceof Error ? err.message : "\u901A\u4FE1\u30A8\u30E9\u30FC\u304C\u767A\u751F\u3057\u307E\u3057\u305F\u3002"
    };
    res.status(502).json(response);
  }
});
app.get("/api/vod-search", async (req, res) => {
  const query = typeof req.query.q === "string" ? req.query.q.trim() : "";
  const authHeaders = getOptionalAuthHeaders();
  if (!authHeaders) {
    const payload = {
      ok: false,
      configured: false,
      message: "ABEMA VOD\u691C\u7D22API\u3092\u5229\u7528\u3059\u308B\u306B\u306F\u3001\u30B5\u30FC\u30D0\u30FC\u74B0\u5883\u5909\u6570 ABEMA_TOKEN \u3092\u8A2D\u5B9A\u3057\u3066\u304F\u3060\u3055\u3044\u3002\u73FE\u5728\u306F\u30E9\u30A4\u30D6\u653E\u9001\u30FB\u516860\u30C1\u30E3\u30F3\u30CD\u30EB\u306E\u30EA\u30A2\u30EB\u30BF\u30A4\u30E0\u691C\u7D22\u304C\u5229\u7528\u3067\u304D\u307E\u3059\u3002",
      items: []
    };
    res.json(payload);
    return;
  }
  if (!query || query.length > 120) {
    res.status(400).json({ ok: false, configured: true, message: "\u691C\u7D22\u30AD\u30FC\u30EF\u30FC\u30C9\u3092\u5165\u529B\u3057\u3066\u304F\u3060\u3055\u3044\u3002", items: [] });
    return;
  }
  try {
    const apiUrl = `${ABEMA_API_BASE}/search?query=${encodeURIComponent(query)}&limit=24`;
    const result = await safeFetchText(apiUrl, { headers: authHeaders, timeoutMs: 8e3 });
    if (!result.ok) {
      res.status(result.status === 401 ? 401 : 502).json({
        ok: false,
        configured: true,
        message: `VOD\u691C\u7D22API\u304C\u30A8\u30E9\u30FC\u3092\u8FD4\u3057\u307E\u3057\u305F (HTTP ${result.status})`,
        items: []
      });
      return;
    }
    const json = JSON.parse(result.body);
    const rawPrograms = Array.isArray(json.programs) ? json.programs : [];
    const items = [];
    for (const raw of rawPrograms) {
      if (!raw || typeof raw !== "object") continue;
      const p = raw;
      const id = typeof p.id === "string" ? p.id : "";
      if (!id || !isValidId(id)) continue;
      const ep = p.episode ?? {};
      const ser = p.series ?? {};
      const label = p.label ?? {};
      const pb = sanitizePlaybackLinks(p.playback);
      items.push({
        id,
        seriesId: typeof ser.id === "string" ? ser.id : void 0,
        title: decodeHtmlEntities(
          typeof ep.title === "string" && ep.title || typeof p.title === "string" && p.title || id
        ),
        seriesTitle: typeof ser.title === "string" ? decodeHtmlEntities(ser.title) : void 0,
        description: typeof ep.content === "string" ? decodeHtmlEntities(ep.content) : void 0,
        isFree: label.free === true,
        abemaUrl: `https://abema.tv/video/episode/${encodeURIComponent(id)}`,
        hlsUrl: pb.hls
      });
    }
    const payload = {
      ok: true,
      configured: true,
      items
    };
    res.json(payload);
  } catch (err) {
    res.status(502).json({
      ok: false,
      configured: true,
      message: err instanceof Error ? err.message : "VOD\u691C\u7D22\u4E2D\u306B\u30A8\u30E9\u30FC\u304C\u767A\u751F\u3057\u307E\u3057\u305F\u3002",
      items: []
    });
  }
});
app.get("/api/export/m3u", async (req, res) => {
  try {
    const catalog = await fetchLiveCatalog();
    const category = typeof req.query.category === "string" ? req.query.category : "all";
    const region = typeof req.query.region === "string" ? req.query.region : "all";
    const query = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : "";
    const slotByChannel = /* @__PURE__ */ new Map();
    for (const s of catalog.slots) {
      if (!slotByChannel.has(s.channelId)) slotByChannel.set(s.channelId, s);
    }
    const filtered = catalog.channels.filter((ch) => {
      if (category !== "all" && ch.category !== category) return false;
      if (region === "global" && ch.broadcastRegionPolicy !== 0) return false;
      if (region === "japan" && ch.broadcastRegionPolicy !== 1) return false;
      if (query) {
        const slot = slotByChannel.get(ch.id);
        const hay = `${ch.id} ${ch.name} ${slot?.title || ""} ${slot?.casts.join(" ") || ""}`.toLowerCase();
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
          hlsUrl: ch.playback.hls
        };
      })
    );
    const safeTag = category.replace(/[^a-z0-9_-]/gi, "") || "all";
    res.setHeader("Content-Type", "audio/x-mpegurl; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="abema_${safeTag}.m3u"`);
    res.send(m3uContent);
  } catch (err) {
    const message = err instanceof Error ? err.message : "M3U\u751F\u6210\u306B\u5931\u6557\u3057\u307E\u3057\u305F\u3002";
    res.status(502).json({ ok: false, message });
  }
});
app.use("/api", (_req, res) => {
  res.status(404).json({ ok: false, message: "API\u30A8\u30F3\u30C9\u30DD\u30A4\u30F3\u30C8\u304C\u898B\u3064\u304B\u308A\u307E\u305B\u3093\u3002" });
});

// server.ts
var __filename = fileURLToPath(import.meta.url);
var __dirname = path.dirname(__filename);
var PORT = Number(process.env.PORT) || 3e3;
var server_default = app;
async function startServer() {
  const isProd = process.env.NODE_ENV === "production" && fs.existsSync(path.join(__dirname, "dist"));
  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(__dirname, "dist");
    app.use(express2.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server listening on http://localhost:${PORT}`);
  });
}
if (!process.env.VERCEL && !process.env.VERCEL_ENV) {
  startServer().catch((err) => {
    console.error("Failed to start server:", err);
    process.exit(1);
  });
}
export {
  app,
  server_default as default
};
