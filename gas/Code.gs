/**
 * kaito-abema — Google Apps Script (GAS) バックエンド
 *
 * 画面（index.html）は本体と同一のReact/Tailwind/HLS.jsアプリを単一ファイル化したもので、
 * 表記・UI・機能・デザインを一切変えずに動作します。
 *
 * 任意設定: プロジェクトの設定 → スクリプト プロパティ に `ABEMA_TOKEN` を設定すると
 *           VODキーワード検索・VOD詳細取得が有効になります。
 *
 * 注意:
 * - Choco-Abemaサーバーや第三者非公式サーバーは一切使用しません。
 * - ABEMA公式の公開HTTPSドメインのみ許可リスト方式で中継します。
 * - abematv-license:// などのDRM/独自ライセンスURIは一切書き換えません。
 */

var ABEMA_API_BASE_ = 'https://api.p-c3-e.abema-tv.com/v1';
var UA_ = 'Mozilla/5.0 (compatible; AbemaStream/1.0)';

var EXACT_ALLOWED_HOSTS_ = {
  'abema.tv': true,
  'www.abema.tv': true,
  'api.p-c3-e.abema-tv.com': true,
  'image.p-c2-x.abema-tv.com': true,
  'license.p-c3-e.abema-tv.com': true,
  'linear-abematv.akamaized.net': true,
  'ds-linear-abematv.akamaized.net': true,
  'vod-abematv.akamaized.net': true,
  'ds-vod-abematv.akamaized.net': true,
};

var ALLOWED_SUFFIXES_ = [
  '.abema-tv.com',
  '.abema.tv',
  '.abema.io',
  '.akamaized.net',
];

var CATEGORY_LABELS_ = {
  all: 'すべて',
  anime: 'アニメ',
  news: 'ニュース',
  drama: 'ドラマ・韓流',
  variety: 'バラエティ',
  sports: 'スポーツ・格闘',
  movie: '映画・音楽',
  other: 'その他',
};

function doGet() {
  return HtmlService.createHtmlOutputFromFile('index')
    .setTitle('kaito-abema — ライブ視聴・ストリーム解析')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1.0');
}

/* =========================
 * URL / Security Helpers
 * ========================= */

function isValidId_(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
}

function isIpLiteral_(hostname) {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return true;
  if (hostname.indexOf(':') !== -1 || hostname.charAt(0) === '[') return true;
  return false;
}

function parseUrl_(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  var s = rawUrl.trim();
  var m = /^(https?):\/\/([^\/\?#]+)(\/[^\?#]*)?(\?[^#]*)?(#.*)?$/i.exec(s);
  if (!m) return null;
  var protocol = m[1].toLowerCase() + ':';
  var authority = m[2];
  var hasAuth = authority.indexOf('@') !== -1;
  var hostPort = hasAuth ? authority.slice(authority.lastIndexOf('@') + 1) : authority;
  var hostname = hostPort.replace(/:\d+$/, '').toLowerCase();
  if (hostPort.charAt(0) === '[') {
    hostname = hostPort.toLowerCase();
  }
  return {
    protocol: protocol,
    hostname: hostname,
    hasAuth: hasAuth,
    origin: protocol + '//' + hostPort,
    pathname: m[3] || '/',
    search: m[4] || '',
    href: protocol + '//' + authority + (m[3] || '/') + (m[4] || ''),
  };
}

function resolveUrl_(relativeOrAbs, baseUrl) {
  var trimmed = String(relativeOrAbs || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return trimmed;
  var base = parseUrl_(baseUrl);
  if (!base) return trimmed;
  if (trimmed.indexOf('//') === 0) {
    return base.protocol + trimmed;
  }
  if (trimmed.charAt(0) === '/') {
    return base.origin + trimmed;
  }
  var basePath = base.pathname;
  var slashIdx = basePath.lastIndexOf('/');
  var dir = slashIdx >= 0 ? basePath.slice(0, slashIdx + 1) : '/';
  var rawPath = dir + trimmed;
  var parts = rawPath.split('/');
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    var seg = parts[i];
    if (seg === '.' || seg === '') continue;
    if (seg === '..') {
      out.pop();
    } else {
      out.push(seg);
    }
  }
  return base.origin + '/' + out.join('/');
}

function appendQueryParams_(rawUrl, params) {
  var u = parseUrl_(rawUrl);
  if (!u) return rawUrl;
  var query = u.search ? u.search.slice(1) : '';
  var map = {};
  var order = [];
  if (query) {
    var pairs = query.split('&');
    for (var i = 0; i < pairs.length; i++) {
      if (!pairs[i]) continue;
      var eq = pairs[i].indexOf('=');
      var k = eq >= 0 ? decodeURIComponent(pairs[i].slice(0, eq)) : decodeURIComponent(pairs[i]);
      var v = eq >= 0 ? pairs[i].slice(eq + 1) : '';
      if (!Object.prototype.hasOwnProperty.call(map, k)) {
        order.push(k);
      }
      map[k] = v;
    }
  }
  var keys = Object.keys(params);
  for (var j = 0; j < keys.length; j++) {
    var pk = keys[j];
    if (!Object.prototype.hasOwnProperty.call(map, pk)) {
      order.push(pk);
    }
    map[pk] = encodeURIComponent(String(params[pk]));
  }
  var rebuilt = [];
  for (var r = 0; r < order.length; r++) {
    var rk = order[r];
    rebuilt.push(encodeURIComponent(rk) + '=' + map[rk]);
  }
  return u.origin + u.pathname + (rebuilt.length ? '?' + rebuilt.join('&') : '');
}

function validateAllowedAbemaUrl_(rawUrl) {
  var parsed = parseUrl_(rawUrl);
  if (!parsed) return null;
  if (parsed.protocol !== 'https:') return null;
  if (parsed.hasAuth) return null;
  var host = parsed.hostname;
  if (!host || host === 'localhost' || isIpLiteral_(host)) return null;
  var allowed = Boolean(EXACT_ALLOWED_HOSTS_[host]);
  if (!allowed) {
    for (var i = 0; i < ALLOWED_SUFFIXES_.length; i++) {
      var suffix = ALLOWED_SUFFIXES_[i];
      if (host.length > suffix.length && host.slice(-suffix.length) === suffix) {
        allowed = true;
        break;
      }
    }
  }
  return allowed ? parsed : null;
}

function isAllowedPreviewKeyUrl_(rawUrl) {
  var parsed = validateAllowedAbemaUrl_(rawUrl);
  if (!parsed) return false;
  return (
    parsed.hostname === 'license.p-c3-e.abema-tv.com' &&
    parsed.pathname.indexOf('/abematv-hls-preview') === 0
  );
}

function validateStreamProxyUrl_(rawUrl) {
  var parsed = validateAllowedAbemaUrl_(rawUrl);
  if (!parsed) return null;
  var host = parsed.hostname;
  if (host === 'license.p-c3-e.abema-tv.com') {
    return parsed.pathname.indexOf('/abematv-hls-preview') === 0 ? parsed : null;
  }
  if (host.slice(-'.abema-tv.com'.length) === '.abema-tv.com' && host !== 'image.p-c2-x.abema-tv.com') {
    return null;
  }
  if (host === 'abema.tv' || host === 'www.abema.tv') {
    return null;
  }
  return parsed;
}

function encodeRelayToken_(rawUrl) {
  return Utilities.base64EncodeWebSafe(String(rawUrl || ''), Utilities.Charset.UTF_8).replace(/=+$/, '');
}

function decodeRelayToken_(token) {
  if (!token || typeof token !== 'string' || !/^[A-Za-z0-9_-]{4,2048}$/.test(token)) {
    return null;
  }
  try {
    var padded = token;
    while (padded.length % 4 !== 0) padded += '=';
    var bytes = Utilities.base64DecodeWebSafe(padded, Utilities.Charset.UTF_8);
    return Utilities.newBlob(bytes).getDataAsString('UTF-8');
  } catch (e) {
    return null;
  }
}

function rewriteM3u8ForProxy_(body, baseUrl, proxyPrefix, useOpaque) {
  var prefix = proxyPrefix || '/api/stream/proxy';
  var toProxy = useOpaque
    ? function (abs) {
        return '/api/s/' + encodeRelayToken_(abs);
      }
    : function (abs) {
        return prefix + '?url=' + encodeURIComponent(abs);
      };
  var lines = String(body || '').split(/\r?\n/);
  var out = [];
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var trimmed = line.trim();
    if (!trimmed) {
      out.push(line);
      continue;
    }
    if (trimmed.charAt(0) === '#') {
      if (trimmed.indexOf('#EXT-X-KEY:') === 0) {
        out.push(
          line.replace(/URI="([^"]+)"/g, function (full, uri) {
            if (uri.indexOf('abematv-license://') === 0) return full;
            var abs = resolveUrl_(uri, baseUrl);
            if (!isAllowedPreviewKeyUrl_(abs)) return full;
            return 'URI="' + toProxy(abs) + '"';
          })
        );
      } else {
        out.push(
          line.replace(/URI="([^"]+)"/g, function (full, uri) {
            if (uri.indexOf('abematv-license://') === 0) return full;
            var abs = resolveUrl_(uri, baseUrl);
            if (!validateStreamProxyUrl_(abs)) return full;
            return 'URI="' + toProxy(abs) + '"';
          })
        );
      }
      continue;
    }
    if (trimmed.indexOf('abematv-license://') === 0) {
      out.push(line);
      continue;
    }
    var absLine = resolveUrl_(trimmed, baseUrl);
    if (!validateStreamProxyUrl_(absLine)) {
      out.push(line);
      continue;
    }
    out.push(toProxy(absLine));
  }
  return out.join('\n');
}

function defaultHeaders_(extra) {
  var headers = {
    Origin: 'https://abema.tv',
    Referer: 'https://abema.tv/',
    'User-Agent': UA_,
  };
  if (extra) {
    var keys = Object.keys(extra);
    for (var i = 0; i < keys.length; i++) {
      headers[keys[i]] = extra[keys[i]];
    }
  }
  return headers;
}

function getHeaderCI_(headers, name) {
  if (!headers) return '';
  var target = name.toLowerCase();
  var keys = Object.keys(headers);
  for (var i = 0; i < keys.length; i++) {
    if (keys[i].toLowerCase() === target) {
      var val = headers[keys[i]];
      return Array.isArray(val) ? String(val[0] || '') : String(val || '');
    }
  }
  return '';
}

function safeFetch_(url, options) {
  var opts = options || {};
  var method = opts.method || 'get';
  var headers = defaultHeaders_(opts.headers);
  var currentUrl = url;
  for (var hop = 0; hop <= 3; hop++) {
    var validated = validateAllowedAbemaUrl_(currentUrl);
    if (!validated) {
      throw new Error('許可されていないホストへのリクエストはブロックされました。');
    }
    var res = UrlFetchApp.fetch(validated.href, {
      method: method,
      headers: headers,
      muteHttpExceptions: true,
      followRedirects: false,
    });
    var code = res.getResponseCode();
    if (code >= 300 && code < 400) {
      var loc = getHeaderCI_(res.getHeaders(), 'location');
      if (!loc) {
        return { response: res, status: code, finalUrl: validated.href };
      }
      var nextUrl = resolveUrl_(loc, validated.href);
      if (!validateAllowedAbemaUrl_(nextUrl)) {
        throw new Error('リダイレクト先が許可されていないドメインです。');
      }
      currentUrl = nextUrl;
      continue;
    }
    return { response: res, status: code, finalUrl: validated.href };
  }
  throw new Error('リダイレクト回数が上限を超えました。');
}

function getOptionalToken_() {
  try {
    var t = PropertiesService.getScriptProperties().getProperty('ABEMA_TOKEN');
    return t ? String(t).trim() : '';
  } catch (e) {
    return '';
  }
}

function putCacheSafe_(key, value, ttlSec) {
  try {
    if (typeof value !== 'string') return;
    if (value.length > 90000) return;
    CacheService.getScriptCache().put(key, value, ttlSec);
  } catch (e) {
    // Ignore cache errors
  }
}

function getCacheSafe_(key) {
  try {
    return CacheService.getScriptCache().get(key);
  } catch (e) {
    return null;
  }
}

/* =========================
 * Parser Helpers (mirrors src/shared/abemaParser.ts)
 * ========================= */

function decodeHtmlEntities_(input) {
  if (!input) return '';
  return String(input)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function isValidHttpsUrl_(url) {
  if (!url) return false;
  var p = parseUrl_(url);
  return Boolean(p && p.protocol === 'https:');
}

function sanitizePlaybackLinks_(raw) {
  if (!raw || typeof raw !== 'object') return {};
  var yospace = raw.yospace && typeof raw.yospace === 'object' ? raw.yospace : {};
  var pick = function (v) {
    return typeof v === 'string' && isValidHttpsUrl_(v) ? v : undefined;
  };
  var out = {};
  var hls = pick(raw.hls);
  var hlsPreview = pick(raw.hlsPreview);
  var dash = pick(raw.dash);
  var dashIPTV = pick(raw.dashIPTV);
  var yFps = pick(yospace.hlsFPS);
  var yPr = pick(yospace.hlsPlayReady);
  var yDash = pick(yospace.dash);
  if (hls) out.hls = hls;
  if (hlsPreview) out.hlsPreview = hlsPreview;
  if (dash) out.dash = dash;
  if (dashIPTV) out.dashIPTV = dashIPTV;
  if (yFps) out.yospaceHlsFPS = yFps;
  if (yPr) out.yospaceHlsPlayReady = yPr;
  if (yDash) out.yospaceDash = yDash;
  return out;
}

function classifyChannel_(id, name) {
  var key = (String(id) + ' ' + String(name)).toLowerCase();
  var has = function (words) {
    for (var i = 0; i < words.length; i++) {
      if (key.indexOf(words[i]) !== -1) return true;
    }
    return false;
  };
  if (has(['anime', 'isekai', 'pokemon', 'doraemon', 'crayon', 'conan', 'gundam', 'onepiece', 'naruto', 'jojo', 'family-anime', 'アニメ', '声優'])) return 'anime';
  if (has(['news', 'ニュース', '会見', '報道'])) return 'news';
  if (has(['drama', 'asia', 'k-world', 'kpop', 'ドラマ', '韓流', '華流', 'k world'])) return 'drama';
  if (has(['sport', 'fight', 'sumo', 'baseball', 'soccer', 'shogi', 'mahjong', 'keirin', 'boat', 'fishing', 'スポーツ', '格闘', '大相撲', '野球', 'サッカー', '麻雀', '将棋', '競輪', 'ボート'])) return 'sports';
  if (has(['movie', 'cinema', 'music', 'hiphop', '映画', '音楽', 'hip hop'])) return 'movie';
  if (has(['special', 'variety', 'reality', 'love', 'バラエティ', '恋愛'])) return 'variety';
  return 'other';
}

function buildThumbnailUrl_(thumb) {
  if (!thumb || !thumb.id || !thumb.name) return undefined;
  if (!/^[A-Za-z0-9_-]+$/.test(thumb.id) || !/^[A-Za-z0-9_-]+$/.test(thumb.name)) return undefined;
  var versionPart = thumb.version ? '?version=' + encodeURIComponent(String(thumb.version)) : '';
  return 'https://image.p-c2-x.abema-tv.com/image/programs/' + thumb.id + '/' + thumb.name + '.png' + versionPart;
}

function buildVodPreviewUrl_(programId) {
  return 'https://vod-abematv.akamaized.net/preview/program/' + encodeURIComponent(programId) + '/playlist.m3u8';
}

function parseAbemaInput_(rawInput) {
  var raw = String(rawInput || '').trim();
  if (!raw) return { kind: 'unknown', raw: raw };

  if (/^https:\/\/[^\s]+\.m3u8(\?[^\s]*)?$/i.test(raw)) {
    return { kind: 'm3u8', raw: raw, url: raw };
  }

  if (/^https?:\/\//i.test(raw)) {
    var parsed = parseUrl_(raw);
    if (parsed && (parsed.hostname === 'abema.tv' || parsed.hostname === 'www.abema.tv')) {
      var parts = parsed.pathname.split('/').filter(Boolean);
      if (parts[0] === 'now-on-air' && parts[1]) {
        return { kind: 'channel', raw: raw, channelId: parts[1], url: parsed.href };
      }
      if (parts[0] === 'channels' && parts[1] && parts[2] === 'slots' && parts[3]) {
        return { kind: 'slot', raw: raw, channelId: parts[1], slotId: parts[3], url: parsed.href };
      }
      if (parts[0] === 'video' && parts[1] === 'episode' && parts[2]) {
        return { kind: 'episode', raw: raw, programId: parts[2], seriesId: parts[2].split('_')[0], url: parsed.href };
      }
      if (parts[0] === 'video' && parts[1] === 'title' && parts[2]) {
        return { kind: 'series', raw: raw, seriesId: parts[2], url: parsed.href };
      }
    }
    return { kind: 'unknown', raw: raw };
  }

  if (/^\d+-\d+_s\d+_p\d+$/i.test(raw)) {
    return { kind: 'episode', raw: raw, programId: raw, seriesId: raw.split('_')[0], url: 'https://abema.tv/video/episode/' + raw };
  }
  if (/^\d+-\d+$/.test(raw)) {
    return { kind: 'series', raw: raw, seriesId: raw, url: 'https://abema.tv/video/title/' + raw };
  }
  if (/^[A-Za-z0-9]{12,18}$/.test(raw)) {
    return { kind: 'slot', raw: raw, slotId: raw };
  }
  if (/^[a-z0-9]+(-[a-z0-9]+)*$/.test(raw)) {
    return { kind: 'channel', raw: raw, channelId: raw, url: 'https://abema.tv/now-on-air/' + raw };
  }
  return { kind: 'unknown', raw: raw };
}

function escapeShellArg_(val) {
  return "'" + String(val).replace(/'/g, "'\\''") + "'";
}

function buildCliCommands_(params) {
  var safeBase = String(params.outputName || 'abema_stream')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 60);
  var ytdlpTarget = params.abemaUrl || params.hlsUrl || '';
  var streamTarget = params.hlsUrl || params.abemaUrl || '';
  return {
    ytdlp: ytdlpTarget
      ? 'yt-dlp -f "bestvideo+bestaudio/best" --no-part ' + escapeShellArg_(ytdlpTarget)
      : '# 対象URLが見つかりません',
    ffmpeg: params.hlsUrl
      ? 'ffmpeg -headers "Origin: https://abema.tv\\r\\nReferer: https://abema.tv/\\r\\n" -i ' + escapeShellArg_(params.hlsUrl) + ' -c copy -bsf:a aac_adtstoasc ' + escapeShellArg_(safeBase + '.mp4')
      : '# 直接HLS URLを取得できた場合に利用できます',
    streamlink: streamTarget
      ? 'streamlink --http-header "Origin=https://abema.tv" --http-header "Referer=https://abema.tv/" ' + escapeShellArg_(streamTarget) + ' best -o ' + escapeShellArg_(safeBase + '.ts')
      : '# 対象URLが見つかりません',
  };
}

function parseAttributes_(attrString) {
  var attrs = {};
  var regex = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g;
  var match;
  while ((match = regex.exec(attrString)) !== null) {
    attrs[match[1]] = match[3] !== undefined ? match[3] : match[2];
  }
  return attrs;
}

function parseM3u8Playlist_(content, baseUrl) {
  var rawLines = String(content || '').split(/\r?\n/);
  var lines = [];
  for (var x = 0; x < rawLines.length; x++) {
    var tr = rawLines[x].trim();
    if (tr.length > 0) lines.push(tr);
  }
  if (!lines.length || lines[0].indexOf('#EXTM3U') !== 0) {
    return {
      type: 'invalid',
      baseUrl: baseUrl,
      isEndList: false,
      totalDurationSec: 0,
      segmentCount: 0,
      variants: [],
      audioTracks: [],
      keys: [],
      sampleSegments: [],
      rawLines: lines.length,
      hasDrmOrEncryption: false,
    };
  }

  var version;
  var targetDuration;
  var playlistType;
  var isEndList = false;
  var totalDurationSec = 0;
  var segmentCount = 0;
  var variants = [];
  var audioTracks = [];
  var keys = [];
  var sampleSegments = [];

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (line.indexOf('#EXT-X-VERSION:') === 0) {
      var v = Number(line.slice('#EXT-X-VERSION:'.length));
      if (isFinite(v)) version = v;
    } else if (line.indexOf('#EXT-X-TARGETDURATION:') === 0) {
      var td = Number(line.slice('#EXT-X-TARGETDURATION:'.length));
      if (isFinite(td)) targetDuration = td;
    } else if (line.indexOf('#EXT-X-PLAYLIST-TYPE:') === 0) {
      playlistType = line.slice('#EXT-X-PLAYLIST-TYPE:'.length).trim();
    } else if (line === '#EXT-X-ENDLIST') {
      isEndList = true;
    } else if (line.indexOf('#EXT-X-KEY:') === 0) {
      var ka = parseAttributes_(line.slice('#EXT-X-KEY:'.length));
      keys.push({
        method: ka.METHOD || 'UNKNOWN',
        uri: ka.URI ? resolveUrl_(ka.URI, baseUrl) : undefined,
        keyFormat: ka.KEYFORMAT,
        iv: ka.IV,
      });
    } else if (line.indexOf('#EXT-X-MEDIA:') === 0) {
      var ma = parseAttributes_(line.slice('#EXT-X-MEDIA:'.length));
      if (ma.TYPE === 'AUDIO') {
        audioTracks.push({
          groupId: ma['GROUP-ID'] || '',
          name: ma.NAME || 'Audio',
          language: ma.LANGUAGE,
          isDefault: ma.DEFAULT === 'YES',
          autoSelect: ma.AUTOSELECT === 'YES',
          uri: ma.URI ? resolveUrl_(ma.URI, baseUrl) : undefined,
        });
      }
    } else if (line.indexOf('#EXT-X-STREAM-INF:') === 0) {
      var sa = parseAttributes_(line.slice('#EXT-X-STREAM-INF:'.length));
      var nextLine = lines[i + 1];
      if (nextLine && nextLine.charAt(0) !== '#') {
        var res = sa.RESOLUTION;
        var width;
        var height;
        if (res && /^\d+x\d+$/i.test(res)) {
          var wh = res.split('x');
          width = Number(wh[0]);
          height = Number(wh[1]);
        }
        variants.push({
          url: resolveUrl_(nextLine, baseUrl),
          bandwidth: Number(sa.BANDWIDTH) || 0,
          averageBandwidth: sa['AVERAGE-BANDWIDTH'] ? Number(sa['AVERAGE-BANDWIDTH']) : undefined,
          resolution: res,
          width: width,
          height: height,
          frameRate: sa['FRAME-RATE'] ? Number(sa['FRAME-RATE']) : undefined,
          codecs: sa.CODECS,
          audioGroup: sa.AUDIO,
          subtitlesGroup: sa.SUBTITLES,
          name: sa.NAME,
        });
        i++;
      }
    } else if (line.indexOf('#EXTINF:') === 0) {
      var rawInfo = line.slice('#EXTINF:'.length);
      var commaIdx = rawInfo.indexOf(',');
      var durStr = commaIdx >= 0 ? rawInfo.slice(0, commaIdx) : rawInfo;
      var segTitle = commaIdx >= 0 ? rawInfo.slice(commaIdx + 1).trim() : undefined;
      var duration = Number(durStr) || 0;
      var segLine = lines[i + 1];
      if (segLine && segLine.charAt(0) !== '#') {
        segmentCount++;
        totalDurationSec += duration;
        if (sampleSegments.length < 15) {
          sampleSegments.push({
            uri: resolveUrl_(segLine, baseUrl),
            duration: duration,
            title: segTitle || undefined,
          });
        }
        i++;
      }
    }
  }

  variants.sort(function (a, b) {
    return (b.height || 0) - (a.height || 0) || b.bandwidth - a.bandwidth;
  });

  var hasDrm = false;
  for (var k = 0; k < keys.length; k++) {
    if (String(keys[k].method).toUpperCase() !== 'NONE') {
      hasDrm = true;
      break;
    }
  }

  return {
    type: variants.length > 0 ? 'master' : 'media',
    baseUrl: baseUrl,
    version: version,
    targetDuration: targetDuration,
    playlistType: playlistType,
    isEndList: isEndList,
    totalDurationSec: totalDurationSec,
    segmentCount: segmentCount,
    variants: variants,
    audioTracks: audioTracks,
    keys: keys,
    sampleSegments: sampleSegments,
    rawLines: lines.length,
    hasDrmOrEncryption: hasDrm,
  };
}

function mapChannel_(raw) {
  var id = typeof raw.id === 'string' ? raw.id : '';
  var name = typeof raw.name === 'string' ? raw.name : '';
  if (!id || !name || !isValidId_(id)) return null;
  var statusObj = raw.status && typeof raw.status === 'object' ? raw.status : {};
  return {
    id: id,
    name: decodeHtmlEntities_(name),
    category: classifyChannel_(id, name),
    broadcastRegionPolicy: typeof raw.broadcastRegionPolicy === 'number' ? raw.broadcastRegionPolicy : 1,
    playback: sanitizePlaybackLinks_(raw.playback),
    isLive: statusObj.isLive === true,
    abemaUrl: 'https://abema.tv/now-on-air/' + encodeURIComponent(id),
  };
}

function cleanList_(arr) {
  if (!Array.isArray(arr)) return [];
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    var v = arr[i];
    if (typeof v === 'string' && v.trim().length > 0 && v.trim() !== '-') {
      out.push(decodeHtmlEntities_(v.trim()));
    }
  }
  return out;
}

function mapSlot_(raw, channelMap) {
  var id = typeof raw.id === 'string' ? raw.id : '';
  var channelId = typeof raw.channelId === 'string' ? raw.channelId : '';
  var title = typeof raw.title === 'string' ? raw.title : '';
  if (!id || !channelId || !isValidId_(id) || !isValidId_(channelId)) return null;

  var channel = channelMap[channelId];
  var thumbnails = raw.thumbnails && typeof raw.thumbnails === 'object' ? raw.thumbnails : {};
  var defaultThumb = thumbnails.default && typeof thumbnails.default === 'object' ? thumbnails.default : {};
  var credit = raw.credit && typeof raw.credit === 'object' ? raw.credit : {};
  var stats = raw.stats && typeof raw.stats === 'object' ? raw.stats : {};
  var shares = raw.shares && typeof raw.shares === 'object' ? raw.shares : {};
  var twitter = shares.twitter && typeof shares.twitter === 'object' ? shares.twitter : {};
  var others = shares.others && typeof shares.others === 'object' ? shares.others : {};
  var flags = raw.flags && typeof raw.flags === 'object' ? raw.flags : {};
  var regionPolicies = raw.broadcastRegionPolicies && typeof raw.broadcastRegionPolicies === 'object' ? raw.broadcastRegionPolicies : {};
  var displayProgram = raw.displayProgram && typeof raw.displayProgram === 'object' ? raw.displayProgram : {};
  var series = displayProgram.series && typeof displayProgram.series === 'object' ? displayProgram.series : {};
  var season = displayProgram.season && typeof displayProgram.season === 'object' ? displayProgram.season : {};

  var playbackCopy = {};
  var chPb = channel && channel.playback ? channel.playback : {};
  var pbKeys = Object.keys(chPb);
  for (var i = 0; i < pbKeys.length; i++) {
    playbackCopy[pbKeys[i]] = chPb[pbKeys[i]];
  }

  return {
    id: id,
    title: decodeHtmlEntities_(title || (channel ? channel.name : id)),
    channelId: channelId,
    channelName: channel ? channel.name : channelId,
    category: channel ? channel.category : classifyChannel_(channelId, title),
    startAt: typeof raw.startAt === 'number' ? raw.startAt : 0,
    endAt: typeof raw.endAt === 'number' ? raw.endAt : 0,
    timeshiftEndAt: typeof raw.timeshiftEndAt === 'number' ? raw.timeshiftEndAt : undefined,
    timeshiftFreeEndAt: typeof raw.timeshiftFreeEndAt === 'number' ? raw.timeshiftFreeEndAt : undefined,
    highlight: typeof raw.highlight === 'string' ? decodeHtmlEntities_(raw.highlight) : undefined,
    content: typeof raw.content === 'string' ? decodeHtmlEntities_(raw.content) : undefined,
    thumbnailUrl: buildThumbnailUrl_(defaultThumb),
    casts: cleanList_(credit.casts),
    crews: cleanList_(credit.crews),
    copyrights: cleanList_(credit.copyrights),
    viewCount: typeof stats.view === 'number' ? stats.view : 0,
    commentCount: typeof stats.comment === 'number' ? stats.comment : 0,
    hashtag: typeof twitter.hashtag === 'string' ? twitter.hashtag : undefined,
    shareUrl: typeof others.copy === 'string' && isValidHttpsUrl_(others.copy) ? others.copy : undefined,
    programId: typeof displayProgram.id === 'string' ? displayProgram.id : undefined,
    seriesId: typeof series.id === 'string' ? series.id : undefined,
    seasonId: typeof season.id === 'string' ? season.id : undefined,
    chasePlay: flags.chasePlay === true,
    regionPolicyLinear: typeof regionPolicies.linear === 'number' ? regionPolicies.linear : (channel ? channel.broadcastRegionPolicy : 1),
    regionPolicyTimeshift: typeof regionPolicies.timeshift === 'number' ? regionPolicies.timeshift : (channel ? channel.broadcastRegionPolicy : 1),
    abemaUrl: 'https://abema.tv/channels/' + encodeURIComponent(channelId) + '/slots/' + encodeURIComponent(id),
    playback: playbackCopy,
  };
}

function checkVodPreviewSingle_(programId) {
  if (!isValidId_(programId)) return false;
  var cacheKey = 'vod_ok_' + programId;
  var hit = getCacheSafe_(cacheKey);
  if (hit === '1') return true;
  if (hit === '0') return false;
  var ok = false;
  try {
    var res = UrlFetchApp.fetch(buildVodPreviewUrl_(programId), {
      method: 'get',
      headers: defaultHeaders_(),
      muteHttpExceptions: true,
      followRedirects: true,
    });
    ok = res.getResponseCode() >= 200 && res.getResponseCode() < 300;
  } catch (e) {
    ok = false;
  }
  putCacheSafe_(cacheKey, ok ? '1' : '0', 300);
  return ok;
}

function enrichSlotsWithVod_(slots) {
  var seen = {};
  var missing = [];
  var playableMap = {};

  for (var i = 0; i < slots.length; i++) {
    var pid = slots[i].programId;
    if (!pid || !isValidId_(pid) || seen[pid]) continue;
    seen[pid] = true;
    var cached = getCacheSafe_('vod_ok_' + pid);
    if (cached === '1') {
      playableMap[pid] = true;
    } else if (cached === '0') {
      playableMap[pid] = false;
    } else {
      missing.push(pid);
    }
  }

  if (missing.length > 0) {
    var BATCH = 25;
    for (var b = 0; b < missing.length; b += BATCH) {
      var chunk = missing.slice(b, b + BATCH);
      var reqs = chunk.map(function (id) {
        return {
          url: buildVodPreviewUrl_(id),
          method: 'get',
          headers: defaultHeaders_(),
          muteHttpExceptions: true,
          followRedirects: true,
        };
      });
      try {
        var responses = UrlFetchApp.fetchAll(reqs);
        for (var j = 0; j < chunk.length; j++) {
          var code = responses[j].getResponseCode();
          var isOk = code >= 200 && code < 300;
          playableMap[chunk[j]] = isOk;
          putCacheSafe_('vod_ok_' + chunk[j], isOk ? '1' : '0', 300);
        }
      } catch (e) {
        // Ignore batch probe error so catalog still renders
      }
    }
  }

  for (var s = 0; s < slots.length; s++) {
    var spid = slots[s].programId;
    if (spid && playableMap[spid]) {
      slots[s].vodPlayable = true;
      slots[s].playback.vodPreview = buildVodPreviewUrl_(spid);
    }
  }
}

/* =========================
 * Public RPC Endpoints (called via google.script.run)
 * ========================= */

function apiHealth() {
  return {
    status: 200,
    body: {
      ok: true,
      hasVodToken: Boolean(getOptionalToken_()),
    },
  };
}

function apiProxyHealth() {
  return {
    status: 200,
    body: {
      ok: true,
      mode: 'builtin',
      service: 'abema-builtin-relay',
      externalServerUsed: false,
    },
  };
}

function apiCatalog(forceRefresh) {
  try {
    var resArr = UrlFetchApp.fetchAll([
      {
        url: ABEMA_API_BASE_ + '/channels',
        method: 'get',
        headers: defaultHeaders_(),
        muteHttpExceptions: true,
      },
      {
        url: ABEMA_API_BASE_ + '/broadcast/slots?limit=100',
        method: 'get',
        headers: defaultHeaders_(),
        muteHttpExceptions: true,
      },
    ]);

    var chRes = resArr[0];
    var slRes = resArr[1];
    if (chRes.getResponseCode() < 200 || chRes.getResponseCode() >= 300) {
      return {
        status: 502,
        body: { ok: false, message: 'チャンネル一覧の取得に失敗しました (HTTP ' + chRes.getResponseCode() + ')' },
      };
    }
    if (slRes.getResponseCode() < 200 || slRes.getResponseCode() >= 300) {
      return {
        status: 502,
        body: { ok: false, message: '放送枠情報の取得に失敗しました (HTTP ' + slRes.getResponseCode() + ')' },
      };
    }

    var channelsJson = JSON.parse(chRes.getContentText('UTF-8'));
    var slotsJson = JSON.parse(slRes.getContentText('UTF-8'));

    var channels = [];
    var channelMap = {};
    var rawChannels = Array.isArray(channelsJson.channels) ? channelsJson.channels : [];
    for (var i = 0; i < rawChannels.length; i++) {
      var mappedCh = mapChannel_(rawChannels[i]);
      if (mappedCh) {
        channels.push(mappedCh);
        channelMap[mappedCh.id] = mappedCh;
      }
    }

    var slots = [];
    var rawSlots = Array.isArray(slotsJson.slots) ? slotsJson.slots : [];
    for (var j = 0; j < rawSlots.length; j++) {
      var mappedSl = mapSlot_(rawSlots[j], channelMap);
      if (mappedSl) slots.push(mappedSl);
    }

    enrichSlotsWithVod_(slots);

    return {
      status: 200,
      body: {
        updatedAt: new Date().toISOString(),
        interval: typeof slotsJson.interval === 'number' ? slotsJson.interval : 60,
        channels: channels,
        slots: slots,
        hasVodToken: Boolean(getOptionalToken_()),
      },
    };
  } catch (err) {
    return {
      status: 502,
      body: { ok: false, message: err && err.message ? String(err.message) : 'ABEMAデータの取得中にエラーが発生しました。' },
    };
  }
}

function apiSlot(slotId) {
  if (!isValidId_(slotId)) {
    return { status: 400, body: { ok: false, message: '無効な放送枠IDです。' } };
  }
  try {
    var catalogRes = apiCatalog(false);
    if (catalogRes.status !== 200) return catalogRes;
    var channelMap = {};
    var chs = catalogRes.body.channels || [];
    for (var i = 0; i < chs.length; i++) {
      channelMap[chs[i].id] = chs[i];
    }
    var fetched = safeFetch_(ABEMA_API_BASE_ + '/broadcast/slots/' + encodeURIComponent(slotId));
    if (fetched.status < 200 || fetched.status >= 300) {
      return {
        status: fetched.status === 404 ? 404 : 502,
        body: { ok: false, message: '放送枠情報の取得に失敗しました (HTTP ' + fetched.status + ')' },
      };
    }
    var parsed = JSON.parse(fetched.response.getContentText('UTF-8'));
    if (!parsed.slot) {
      return { status: 404, body: { ok: false, message: '該当する放送枠が見つかりません。' } };
    }
    var slot = mapSlot_(parsed.slot, channelMap);
    if (!slot) {
      return { status: 404, body: { ok: false, message: '放送枠データを解析できませんでした。' } };
    }
    return { status: 200, body: { ok: true, slot: slot } };
  } catch (err) {
    return { status: 502, body: { ok: false, message: String(err && err.message || '放送枠の取得に失敗しました。') } };
  }
}

function apiVodCheck(programId) {
  if (!isValidId_(programId)) {
    return { status: 400, body: { ok: false, playable: false, message: '無効な番組IDです。' } };
  }
  var playable = checkVodPreviewSingle_(programId);
  if (!playable) {
    return {
      status: 200,
      body: {
        ok: true,
        playable: false,
        programId: programId,
        abemaUrl: 'https://abema.tv/video/episode/' + encodeURIComponent(programId),
        message: 'このエピソードは公開VOD（Preview）として再生できません（プレミアム限定または非対応）。',
      },
    };
  }
  var durationSec;
  try {
    var subUrl = 'https://vod-abematv.akamaized.net/preview/program/' + encodeURIComponent(programId) + '/240/playlist.m3u8?aver=2';
    var subRes = safeFetch_(subUrl);
    if (subRes.status >= 200 && subRes.status < 300) {
      var text = subRes.response.getContentText('UTF-8');
      var re = /#EXTINF:([0-9.]+)/g;
      var m;
      var total = 0;
      while ((m = re.exec(text)) !== null) {
        var n = Number(m[1]);
        if (isFinite(n) && n > 0) total += n;
      }
      if (total > 0) durationSec = Math.round(total);
    }
  } catch (e) {
    // Optional duration
  }
  return {
    status: 200,
    body: {
      ok: true,
      playable: true,
      programId: programId,
      vodPreviewUrl: buildVodPreviewUrl_(programId),
      abemaUrl: 'https://abema.tv/video/episode/' + encodeURIComponent(programId),
      durationSec: durationSec,
    },
  };
}

function apiExtract(rawInput) {
  var input = typeof rawInput === 'string' ? rawInput.trim() : '';
  if (!input || input.length > 1024) {
    return { status: 400, body: { ok: false, message: 'ABEMAのURL、番組ID、またはチャンネルIDを入力してください。' } };
  }
  var parsed = parseAbemaInput_(input);
  if (parsed.kind === 'unknown') {
    return {
      status: 400,
      body: {
        ok: false,
        message: '入力形式を認識できませんでした。例: https://abema.tv/now-on-air/abema-anime や abema-news、スロットID、エピソードID',
      },
    };
  }

  try {
    var nowIso = new Date().toISOString();

    if (parsed.kind === 'm3u8' && parsed.url) {
      if (!validateAllowedAbemaUrl_(parsed.url)) {
        return {
          status: 400,
          body: { ok: false, message: 'ABEMA関連ドメイン（*.abema-tv.com / *.akamaized.net 等）のHTTPS URLのみ対応しています。' },
        };
      }
      var m3uUrl = parseUrl_(parsed.url);
      return {
        status: 200,
        body: {
          ok: true,
          item: {
            id: 'm3u8_' + Date.now(),
            kind: 'm3u8',
            title: '直接指定M3U8ストリーム',
            subtitle: m3uUrl ? m3uUrl.pathname : parsed.url,
            abemaUrl: parsed.url,
            playback: { hls: parsed.url },
            commands: buildCliCommands_({ abemaUrl: parsed.url, hlsUrl: parsed.url, outputName: 'abema_hls_stream' }),
            note: '直接指定されたHLSプレイリストURLです。「M3U8解析」から画質バリエーションや暗号化方式を検査できます。',
            extractedAt: nowIso,
          },
        },
      };
    }

    var catalogRes = apiCatalog(false);
    if (catalogRes.status !== 200) return catalogRes;
    var catalog = catalogRes.body;
    var channelMap = {};
    for (var i = 0; i < catalog.channels.length; i++) {
      channelMap[catalog.channels[i].id] = catalog.channels[i];
    }

    if (parsed.kind === 'channel' && parsed.channelId && isValidId_(parsed.channelId)) {
      var ch = channelMap[parsed.channelId];
      if (!ch) {
        return {
          status: 404,
          body: { ok: false, message: 'チャンネル「' + parsed.channelId + '」が見つかりません。現在配信中の60チャンネルから検索できます。' },
        };
      }
      var curSlot = null;
      for (var c = 0; c < catalog.slots.length; c++) {
        if (catalog.slots[c].channelId === ch.id) {
          curSlot = catalog.slots[c];
          break;
        }
      }
      var chAbemaUrl = curSlot ? curSlot.abemaUrl : ch.abemaUrl;
      return {
        status: 200,
        body: {
          ok: true,
          item: {
            id: curSlot ? 'slot_' + curSlot.id : 'ch_' + ch.id,
            kind: 'channel',
            title: curSlot ? curSlot.title : ch.name,
            subtitle: curSlot ? ch.name + '（放送中）' : ch.id,
            channelId: ch.id,
            channelName: ch.name,
            slotId: curSlot ? curSlot.id : undefined,
            programId: curSlot ? curSlot.programId : undefined,
            seriesId: curSlot ? curSlot.seriesId : undefined,
            abemaUrl: chAbemaUrl,
            thumbnailUrl: curSlot ? curSlot.thumbnailUrl : undefined,
            startAt: curSlot ? curSlot.startAt : undefined,
            endAt: curSlot ? curSlot.endAt : undefined,
            timeshiftFreeEndAt: curSlot ? curSlot.timeshiftFreeEndAt : undefined,
            regionPolicy: ch.broadcastRegionPolicy,
            highlight: curSlot ? curSlot.highlight : undefined,
            content: curSlot ? curSlot.content : undefined,
            casts: curSlot ? curSlot.casts : undefined,
            crews: curSlot ? curSlot.crews : undefined,
            copyrights: curSlot ? curSlot.copyrights : undefined,
            viewCount: curSlot ? curSlot.viewCount : undefined,
            commentCount: curSlot ? curSlot.commentCount : undefined,
            playback: ch.playback,
            commands: buildCliCommands_({
              abemaUrl: chAbemaUrl,
              hlsUrl: ch.playback.hls,
              outputName: ch.id + '_' + (curSlot ? curSlot.id : 'live'),
            }),
            extractedAt: nowIso,
          },
        },
      };
    }

    if (parsed.kind === 'slot' && parsed.slotId && isValidId_(parsed.slotId)) {
      var foundSlot = null;
      for (var s = 0; s < catalog.slots.length; s++) {
        if (catalog.slots[s].id === parsed.slotId) {
          foundSlot = catalog.slots[s];
          break;
        }
      }
      if (!foundSlot) {
        var slFetch = safeFetch_(ABEMA_API_BASE_ + '/broadcast/slots/' + encodeURIComponent(parsed.slotId));
        if (slFetch.status >= 200 && slFetch.status < 300) {
          var slJson = JSON.parse(slFetch.response.getContentText('UTF-8'));
          if (slJson.slot) foundSlot = mapSlot_(slJson.slot, channelMap);
        }
      }
      if (!foundSlot) {
        return {
          status: 404,
          body: { ok: false, message: '放送枠「' + parsed.slotId + '」の情報を取得できませんでした。放送終了・削除された可能性があります。' },
        };
      }
      return {
        status: 200,
        body: {
          ok: true,
          item: {
            id: 'slot_' + foundSlot.id,
            kind: 'slot',
            title: foundSlot.title,
            subtitle: foundSlot.channelName,
            channelId: foundSlot.channelId,
            channelName: foundSlot.channelName,
            slotId: foundSlot.id,
            programId: foundSlot.programId,
            seriesId: foundSlot.seriesId,
            abemaUrl: foundSlot.abemaUrl,
            thumbnailUrl: foundSlot.thumbnailUrl,
            startAt: foundSlot.startAt,
            endAt: foundSlot.endAt,
            timeshiftFreeEndAt: foundSlot.timeshiftFreeEndAt,
            regionPolicy: foundSlot.regionPolicyLinear,
            highlight: foundSlot.highlight,
            content: foundSlot.content,
            casts: foundSlot.casts,
            crews: foundSlot.crews,
            copyrights: foundSlot.copyrights,
            viewCount: foundSlot.viewCount,
            commentCount: foundSlot.commentCount,
            playback: foundSlot.playback,
            commands: buildCliCommands_({
              abemaUrl: foundSlot.abemaUrl,
              hlsUrl: foundSlot.playback.hls,
              outputName: foundSlot.channelId + '_' + foundSlot.id,
            }),
            extractedAt: nowIso,
          },
        },
      };
    }

    var token = getOptionalToken_();
    var authHeaders = token ? { Authorization: 'bearer ' + token } : null;

    if (parsed.kind === 'episode' && parsed.programId && isValidId_(parsed.programId)) {
      if (authHeaders) {
        try {
          var vFetch = safeFetch_(ABEMA_API_BASE_ + '/video/programs/' + encodeURIComponent(parsed.programId), {
            headers: authHeaders,
          });
          if (vFetch.status >= 200 && vFetch.status < 300) {
            var prog = JSON.parse(vFetch.response.getContentText('UTF-8'));
            var ep = prog.episode || {};
            var ser = prog.series || {};
            var pb = sanitizePlaybackLinks_(prog.playback);
            var epTitle = decodeHtmlEntities_(
              ((typeof ser.title === 'string' ? ser.title : '') + ' ' + (typeof ep.title === 'string' ? ep.title : '')).trim() ||
                parsed.programId
            );
            var epUrl = 'https://abema.tv/video/episode/' + encodeURIComponent(parsed.programId);
            return {
              status: 200,
              body: {
                ok: true,
                item: {
                  id: 'ep_' + parsed.programId,
                  kind: 'episode',
                  title: epTitle,
                  subtitle: typeof ser.id === 'string' ? 'シリーズID: ' + ser.id : parsed.programId,
                  programId: parsed.programId,
                  seriesId: typeof ser.id === 'string' ? ser.id : parsed.seriesId,
                  abemaUrl: epUrl,
                  content: typeof ep.content === 'string' ? decodeHtmlEntities_(ep.content) : undefined,
                  playback: pb,
                  commands: buildCliCommands_({ abemaUrl: epUrl, hlsUrl: pb.hls, outputName: parsed.programId }),
                  extractedAt: nowIso,
                },
              },
            };
          }
        } catch (e) {
          // Fall through to public preview check
        }
      }

      var liveMatch = null;
      for (var lm = 0; lm < catalog.slots.length; lm++) {
        var cand = catalog.slots[lm];
        if (cand.programId === parsed.programId || (parsed.seriesId && cand.seriesId === parsed.seriesId)) {
          liveMatch = cand;
          if (cand.programId === parsed.programId) break;
        }
      }
      var vodPlayable = checkVodPreviewSingle_(parsed.programId);
      var vodPreviewUrl = vodPlayable ? buildVodPreviewUrl_(parsed.programId) : undefined;
      var abemaEpUrl = 'https://abema.tv/video/episode/' + encodeURIComponent(parsed.programId);
      var mergedPb = {};
      if (liveMatch && liveMatch.playback) {
        var mk = Object.keys(liveMatch.playback);
        for (var m = 0; m < mk.length; m++) {
          mergedPb[mk[m]] = liveMatch.playback[mk[m]];
        }
      }
      if (vodPreviewUrl) {
        mergedPb.vodPreview = vodPreviewUrl;
        if (!mergedPb.hls) mergedPb.hls = vodPreviewUrl;
      }

      return {
        status: 200,
        body: {
          ok: true,
          item: {
            id: 'ep_' + parsed.programId,
            kind: 'episode',
            title: liveMatch ? liveMatch.title : 'エピソード ' + parsed.programId,
            subtitle: vodPlayable
              ? 'VOD（全編）再生可'
              : liveMatch
                ? liveMatch.channelName + ' で現在放送中'
                : 'VODエピソードURL（認証トークン未設定のためCLIコマンドのみ生成）',
            channelId: liveMatch ? liveMatch.channelId : undefined,
            channelName: liveMatch ? liveMatch.channelName : undefined,
            slotId: liveMatch ? liveMatch.id : undefined,
            programId: parsed.programId,
            seriesId: parsed.seriesId,
            abemaUrl: abemaEpUrl,
            thumbnailUrl: liveMatch ? liveMatch.thumbnailUrl : undefined,
            startAt: liveMatch ? liveMatch.startAt : undefined,
            endAt: liveMatch ? liveMatch.endAt : undefined,
            highlight: liveMatch ? liveMatch.highlight : undefined,
            content: liveMatch ? liveMatch.content : undefined,
            casts: liveMatch ? liveMatch.casts : undefined,
            crews: liveMatch ? liveMatch.crews : undefined,
            copyrights: liveMatch ? liveMatch.copyrights : undefined,
            viewCount: liveMatch ? liveMatch.viewCount : undefined,
            commentCount: liveMatch ? liveMatch.commentCount : undefined,
            playback: mergedPb,
            commands: buildCliCommands_({ abemaUrl: abemaEpUrl, hlsUrl: mergedPb.hls, outputName: parsed.programId }),
            requiresTokenForVod: !authHeaders && !vodPlayable,
            note: vodPlayable
              ? '公開VOD（Preview HLS）が再生可能です。そのままプレイヤーでシーク再生できます。'
              : authHeaders
                ? 'VOD APIから詳細を取得できなかったため、ページURLと抽出コマンドを生成しました。'
                : 'このエピソードは公開VOD（Preview）として再生できませんでした（プレミアム限定または非対応）。ローカル環境では yt-dlp / streamlink コマンドをご利用ください。',
            extractedAt: nowIso,
          },
        },
      };
    }

    if (parsed.kind === 'series' && parsed.seriesId && isValidId_(parsed.seriesId)) {
      var sMatch = null;
      for (var sm = 0; sm < catalog.slots.length; sm++) {
        if (catalog.slots[sm].seriesId === parsed.seriesId) {
          sMatch = catalog.slots[sm];
          break;
        }
      }
      var seriesUrl = 'https://abema.tv/video/title/' + encodeURIComponent(parsed.seriesId);
      var sTitle = sMatch ? sMatch.title : 'シリーズ ' + parsed.seriesId;
      var sContent = sMatch ? sMatch.content : undefined;
      var sPlayback = sMatch ? sMatch.playback : {};

      if (authHeaders) {
        try {
          var sFetch = safeFetch_(ABEMA_API_BASE_ + '/video/series/' + encodeURIComponent(parsed.seriesId), {
            headers: authHeaders,
          });
          if (sFetch.status >= 200 && sFetch.status < 300) {
            var sJson = JSON.parse(sFetch.response.getContentText('UTF-8'));
            if (typeof sJson.title === 'string') sTitle = decodeHtmlEntities_(sJson.title);
            if (typeof sJson.content === 'string') sContent = decodeHtmlEntities_(sJson.content);
          }
        } catch (e) {
          // Ignore optional token error
        }
      }

      return {
        status: 200,
        body: {
          ok: true,
          item: {
            id: 'series_' + parsed.seriesId,
            kind: 'series',
            title: sTitle,
            subtitle: sMatch ? sMatch.channelName + ' で現在放送中' : 'シリーズID: ' + parsed.seriesId,
            channelId: sMatch ? sMatch.channelId : undefined,
            channelName: sMatch ? sMatch.channelName : undefined,
            slotId: sMatch ? sMatch.id : undefined,
            seriesId: parsed.seriesId,
            abemaUrl: seriesUrl,
            thumbnailUrl: sMatch ? sMatch.thumbnailUrl : undefined,
            content: sContent,
            playback: sPlayback,
            commands: buildCliCommands_({ abemaUrl: seriesUrl, hlsUrl: sPlayback.hls, outputName: parsed.seriesId }),
            requiresTokenForVod: !authHeaders,
            note: authHeaders
              ? undefined
              : 'VODシリーズの全話一覧取得にはサーバー環境変数 ABEMA_TOKEN が必要です。現在は放送中の関連枠およびCLI抽出コマンドを表示しています。',
            extractedAt: nowIso,
          },
        },
      };
    }

    return { status: 400, body: { ok: false, message: '入力IDの形式が無効です。' } };
  } catch (err) {
    return { status: 502, body: { ok: false, message: String(err && err.message || 'ストリーム抽出中にエラーが発生しました。') } };
  }
}

function apiHlsInspect(rawUrl) {
  var url = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  var validated = validateAllowedAbemaUrl_(url);
  if (!validated) {
    return {
      status: 400,
      body: {
        ok: false,
        url: url,
        httpStatus: 400,
        geoBlocked: false,
        message: '許可されていないURLです。ABEMA配信ドメイン（*.akamaized.net / *.abema-tv.com 等）のHTTPS URLを指定してください。',
      },
    };
  }
  try {
    var result = safeFetch_(validated.href);
    var contentType = getHeaderCI_(result.response.getHeaders(), 'content-type');
    var bodyText = result.response.getContentText('UTF-8');

    if (result.status === 403) {
      return {
        status: 200,
        body: {
          ok: false,
          url: validated.href,
          httpStatus: 403,
          contentType: contentType,
          geoBlocked: true,
          message: 'サーバーからのアクセスが拒否されました（HTTP 403）。ABEMAの配信CDN（Akamai）は日本国内IPやブラウザセッションを要求する場合があります。日本国内ネットワークから直接プレイヤーで再生するか、取得したM3U8テキストを下部のテキスト解析欄に貼り付けてください。',
          rawSnippet: bodyText.slice(0, 320),
        },
      };
    }
    if (result.status < 200 || result.status >= 300) {
      return {
        status: 200,
        body: {
          ok: false,
          url: validated.href,
          httpStatus: result.status,
          contentType: contentType,
          geoBlocked: false,
          message: 'M3U8の取得に失敗しました（HTTP ' + result.status + '）。',
        },
      };
    }
    var analysis = parseM3u8Playlist_(bodyText, result.finalUrl);
    if (analysis.type === 'invalid') {
      return {
        status: 200,
        body: {
          ok: false,
          url: validated.href,
          httpStatus: result.status,
          contentType: contentType,
          geoBlocked: false,
          message: '有効なM3U8プレイリスト（#EXTM3U）ではありませんでした。',
          rawSnippet: bodyText.slice(0, 320),
        },
      };
    }
    return {
      status: 200,
      body: {
        ok: true,
        url: validated.href,
        httpStatus: result.status,
        contentType: contentType,
        geoBlocked: false,
        message:
          analysis.type === 'master'
            ? 'マスタープレイリストを解析しました（' + analysis.variants.length + '画質バリエーション）。'
            : 'メディアプレイリストを解析しました（' + analysis.segmentCount + 'セグメント）。',
        analysis: analysis,
        rawSnippet: bodyText.slice(0, 600),
      },
    };
  } catch (err) {
    return {
      status: 502,
      body: {
        ok: false,
        url: validated.href,
        httpStatus: 0,
        geoBlocked: false,
        message: String(err && err.message || '通信エラーが発生しました。'),
      },
    };
  }
}

function apiVodSearch(query) {
  var q = typeof query === 'string' ? query.trim() : '';
  var token = getOptionalToken_();
  if (!token) {
    return {
      status: 200,
      body: {
        ok: false,
        configured: false,
        message: 'ABEMA VOD検索APIを利用するには、サーバー環境変数 ABEMA_TOKEN を設定してください。現在はライブ放送・全60チャンネルのリアルタイム検索が利用できます。',
        items: [],
      },
    };
  }
  if (!q || q.length > 120) {
    return {
      status: 400,
      body: { ok: false, configured: true, message: '検索キーワードを入力してください。', items: [] },
    };
  }
  try {
    var apiUrl = ABEMA_API_BASE_ + '/search?query=' + encodeURIComponent(q) + '&limit=24';
    var fetched = safeFetch_(apiUrl, { headers: { Authorization: 'bearer ' + token } });
    if (fetched.status < 200 || fetched.status >= 300) {
      return {
        status: fetched.status === 401 ? 401 : 502,
        body: { ok: false, configured: true, message: 'VOD検索APIがエラーを返しました (HTTP ' + fetched.status + ')', items: [] },
      };
    }
    var json = JSON.parse(fetched.response.getContentText('UTF-8'));
    var rawPrograms = Array.isArray(json.programs) ? json.programs : [];
    var items = [];
    for (var i = 0; i < rawPrograms.length; i++) {
      var p = rawPrograms[i];
      if (!p || typeof p !== 'object') continue;
      var id = typeof p.id === 'string' ? p.id : '';
      if (!id || !isValidId_(id)) continue;
      var ep = p.episode || {};
      var ser = p.series || {};
      var label = p.label || {};
      var pb = sanitizePlaybackLinks_(p.playback);
      items.push({
        id: id,
        seriesId: typeof ser.id === 'string' ? ser.id : undefined,
        title: decodeHtmlEntities_((typeof ep.title === 'string' && ep.title) || (typeof p.title === 'string' && p.title) || id),
        seriesTitle: typeof ser.title === 'string' ? decodeHtmlEntities_(ser.title) : undefined,
        description: typeof ep.content === 'string' ? decodeHtmlEntities_(ep.content) : undefined,
        isFree: label.free === true,
        abemaUrl: 'https://abema.tv/video/episode/' + encodeURIComponent(id),
        hlsUrl: pb.hls,
      });
    }
    return { status: 200, body: { ok: true, configured: true, items: items } };
  } catch (err) {
    return { status: 502, body: { ok: false, configured: true, message: String(err && err.message || 'VOD検索中にエラーが発生しました。'), items: [] } };
  }
}

function apiThumb(rawUrl, reqW, reqH) {
  var validated = validateAllowedAbemaUrl_(rawUrl);
  if (!validated || validated.hostname !== 'image.p-c2-x.abema-tv.com') {
    return { status: 400, body: { ok: false, message: '許可されていない画像URLです。' } };
  }
  var nw = Number(reqW);
  var nh = Number(reqH);
  var width = isFinite(nw) ? Math.min(640, Math.max(160, Math.round(nw))) : 420;
  var height = isFinite(nh) ? Math.min(360, Math.max(90, Math.round(nh))) : 236;
  var targetUrl = appendQueryParams_(validated.href, { width: width, height: height, quality: 70 });

  var digestBytes = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, targetUrl, Utilities.Charset.UTF_8);
  var cacheKey = 'thumb_' + Utilities.base64EncodeWebSafe(digestBytes).replace(/=+$/, '');
  var cached = getCacheSafe_(cacheKey);
  if (cached) {
    return { status: 200, body: { ok: true, dataUri: cached } };
  }

  try {
    var imgRes = UrlFetchApp.fetch(targetUrl, {
      method: 'get',
      headers: defaultHeaders_(),
      muteHttpExceptions: true,
      followRedirects: true,
    });
    var code = imgRes.getResponseCode();
    if (code < 200 || code >= 300) {
      return {
        status: code === 404 ? 404 : 502,
        body: { ok: false, message: 'サムネイル取得失敗 (HTTP ' + code + ')' },
      };
    }
    var blob = imgRes.getBlob();
    var contentType = String(blob.getContentType() || 'image/png').split(';')[0].trim();
    if (contentType.indexOf('image/') !== 0) {
      return { status: 502, body: { ok: false, message: '画像形式ではありません。' } };
    }
    var bytes = blob.getBytes();
    if (!bytes.length || bytes.length > 1024 * 1024) {
      return { status: 502, body: { ok: false, message: '画像サイズが許容範囲外です。' } };
    }
    var dataUri = 'data:' + contentType + ';base64,' + Utilities.base64Encode(bytes);
    putCacheSafe_(cacheKey, dataUri, 600);
    return { status: 200, body: { ok: true, dataUri: dataUri } };
  } catch (e) {
    return { status: 502, body: { ok: false, message: 'サムネイルの変換に失敗しました。' } };
  }
}

function apiThumbByToken(token, reqW, reqH) {
  var decoded = decodeRelayToken_(token);
  if (!decoded) {
    return { status: 400, body: { ok: false, message: '無効なトークンです。' } };
  }
  return apiThumb(decoded, reqW, reqH);
}

function apiStreamProxy(rawUrl, useOpaque) {
  var validated = validateStreamProxyUrl_(rawUrl);
  if (!validated) {
    return {
      status: 400,
      contentType: 'application/json; charset=utf-8',
      isBase64: false,
      body: JSON.stringify({ ok: false, message: '許可されていない、または無効なストリームURLです。' }),
    };
  }
  try {
    var fetched = safeFetch_(validated.href);
    var res = fetched.response;
    var code = fetched.status;
    var contentType = getHeaderCI_(res.getHeaders(), 'content-type') || '';
    var lowerUrl = fetched.finalUrl.toLowerCase();
    var isM3u8 = lowerUrl.indexOf('.m3u8') !== -1 || contentType.toLowerCase().indexOf('mpegurl') !== -1;
    var isPreviewKey = isAllowedPreviewKeyUrl_(fetched.finalUrl);

    if (isM3u8 && code >= 200 && code < 300) {
      var text = res.getContentText('UTF-8');
      if (text.length > 2 * 1024 * 1024) {
        return {
          status: 502,
          contentType: 'application/json; charset=utf-8',
          isBase64: false,
          body: JSON.stringify({ ok: false, message: 'プレイリストサイズが上限を超えました。' }),
        };
      }
      return {
        status: code,
        contentType: 'application/vnd.apple.mpegurl; charset=utf-8',
        isBase64: false,
        body: rewriteM3u8ForProxy_(text, fetched.finalUrl, useOpaque ? '/api/s' : '/api/stream/proxy', Boolean(useOpaque)),
      };
    }

    var blob = res.getBlob();
    var bytes = blob.getBytes();
    if (bytes.length > 5 * 1024 * 1024) {
      return {
        status: 502,
        contentType: 'application/json; charset=utf-8',
        isBase64: false,
        body: JSON.stringify({ ok: false, message: 'セグメントサイズが上限を超えました。' }),
      };
    }
    return {
      status: code,
      contentType: isPreviewKey ? 'application/octet-stream' : (contentType || 'application/octet-stream'),
      isBase64: true,
      body: Utilities.base64Encode(bytes),
    };
  } catch (e) {
    return {
      status: 502,
      contentType: 'application/json; charset=utf-8',
      isBase64: false,
      body: JSON.stringify({ ok: false, message: 'ストリーム中継に失敗しました。' }),
    };
  }
}

function apiStreamByToken(token) {
  var decoded = decodeRelayToken_(token);
  if (!decoded) {
    return {
      status: 400,
      contentType: 'application/json; charset=utf-8',
      isBase64: false,
      body: JSON.stringify({ ok: false, message: '無効なトークンです。' }),
    };
  }
  return apiStreamProxy(decoded, true);
}

function apiExportM3u(params) {
  var p = params || {};
  var catRes = apiCatalog(false);
  if (catRes.status !== 200) {
    return { status: catRes.status, contentType: 'application/json', body: JSON.stringify(catRes.body) };
  }
  var catalog = catRes.body;
  var category = typeof p.category === 'string' ? p.category : 'all';
  var region = typeof p.region === 'string' ? p.region : 'all';
  var query = typeof p.q === 'string' ? p.q.trim().toLowerCase() : '';

  var slotByChannel = {};
  for (var i = 0; i < catalog.slots.length; i++) {
    var sl = catalog.slots[i];
    if (!slotByChannel[sl.channelId]) slotByChannel[sl.channelId] = sl;
  }

  var out = ['#EXTM3U'];
  for (var j = 0; j < catalog.channels.length; j++) {
    var ch = catalog.channels[j];
    if (category !== 'all' && ch.category !== category) continue;
    if (region === 'global' && ch.broadcastRegionPolicy !== 0) continue;
    if (region === 'japan' && ch.broadcastRegionPolicy !== 1) continue;
    var slot = slotByChannel[ch.id];
    if (query) {
      var casts = slot && slot.casts ? slot.casts.join(' ') : '';
      var hay = (ch.id + ' ' + ch.name + ' ' + (slot ? slot.title : '') + ' ' + casts).toLowerCase();
      if (hay.indexOf(query) === -1) continue;
    }
    if (!ch.playback || !ch.playback.hls) continue;
    var safeName = (slot ? ch.name + ' - ' + slot.title : ch.name).replace(/[\r\n,]+/g, ' ').trim();
    var safeGroup = (CATEGORY_LABELS_[ch.category] || 'ABEMA').replace(/["\r\n]+/g, '');
    var logoAttr = slot && slot.thumbnailUrl ? ' tvg-logo="' + slot.thumbnailUrl.replace(/"/g, '') + '"' : '';
    out.push('#EXTINF:-1 tvg-id="' + ch.id + '"' + logoAttr + ' group-title="' + safeGroup + '",' + safeName);
    out.push('#EXTVLCOPT:http-referrer=https://abema.tv/');
    out.push(ch.playback.hls);
  }
  return {
    status: 200,
    contentType: 'audio/x-mpegurl; charset=utf-8',
    body: out.join('\n') + '\n',
  };
}
