import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';

/**
 * Transparent GAS HtmlService adapter injected strictly into gas/index.html.
 * Routes only same-origin /api/* calls to google.script.run without modifying
 * a single character of UI, wording, design, or behavior in src/.
 */
const GAS_BRIDGE_SCRIPT = `<script>
(function () {
  if (!window.google || !window.google.script || !window.google.script.run) return;

  function callGas(fnName) {
    var args = Array.prototype.slice.call(arguments, 1);
    return new Promise(function (resolve, reject) {
      var runner = window.google.script.run
        .withSuccessHandler(resolve)
        .withFailureHandler(reject);
      runner[fnName].apply(runner, args);
    });
  }

  function b64ToBytes(b64) {
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  }

  function makeJsonResponse(res) {
    var status = (res && typeof res.status === 'number') ? res.status : 200;
    var body = (res && res.body !== undefined) ? res.body : {};
    return new Response(JSON.stringify(body), {
      status: status,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }

  function parseQuery(qs) {
    var out = {};
    if (!qs) return out;
    var pairs = qs.replace(/^\\?/, '').split('&');
    for (var i = 0; i < pairs.length; i++) {
      if (!pairs[i]) continue;
      var eq = pairs[i].indexOf('=');
      var k = eq >= 0 ? decodeURIComponent(pairs[i].slice(0, eq).replace(/\\+/g, ' ')) : decodeURIComponent(pairs[i]);
      var v = eq >= 0 ? decodeURIComponent(pairs[i].slice(eq + 1).replace(/\\+/g, ' ')) : '';
      out[k] = v;
    }
    return out;
  }

  function splitApiPath(inputUrl) {
    if (typeof inputUrl !== 'string') return null;
    var pathPart = inputUrl;
    if (/^https?:/i.test(inputUrl)) {
      try {
        var u = new URL(inputUrl, location.href);
        if (u.origin !== location.origin) return null;
        pathPart = u.pathname + u.search;
      } catch (e) {
        return null;
      }
    }
    if (pathPart.indexOf('/api/') !== 0) return null;
    var qIdx = pathPart.indexOf('?');
    return {
      pathname: qIdx >= 0 ? pathPart.slice(0, qIdx) : pathPart,
      search: qIdx >= 0 ? pathPart.slice(qIdx) : '',
    };
  }

  var origFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    var urlStr = typeof input === 'string' ? input : (input && input.url ? input.url : '');
    var api = splitApiPath(urlStr);
    if (!api) return origFetch(input, init);

    var p = api.pathname;
    var q = parseQuery(api.search);
    var bodyStr = init && typeof init.body === 'string' ? init.body : '';
    var bodyJson = {};
    if (bodyStr) {
      try { bodyJson = JSON.parse(bodyStr); } catch (e) { bodyJson = {}; }
    }

    if (p === '/api/health') return callGas('apiHealth').then(makeJsonResponse);
    if (p === '/api/proxy/health') return callGas('apiProxyHealth').then(makeJsonResponse);
    if (p === '/api/catalog') return callGas('apiCatalog', q.refresh === '1').then(makeJsonResponse);
    if (p === '/api/extract') return callGas('apiExtract', bodyJson.input || '').then(makeJsonResponse);
    if (p === '/api/hls-inspect') return callGas('apiHlsInspect', bodyJson.url || '').then(makeJsonResponse);
    if (p === '/api/vod-search') return callGas('apiVodSearch', q.q || '').then(makeJsonResponse);
    if (p === '/api/thumb') return callGas('apiThumb', q.url || '', q.w || 420, q.h || 236).then(makeJsonResponse);
    if (p.indexOf('/api/t/') === 0) {
      return callGas('apiThumbByToken', decodeURIComponent(p.slice('/api/t/'.length)), q.w || 420, q.h || 236).then(makeJsonResponse);
    }
    if (p.indexOf('/api/slot/') === 0) {
      return callGas('apiSlot', decodeURIComponent(p.slice('/api/slot/'.length))).then(makeJsonResponse);
    }
    if (p.indexOf('/api/vod/check/') === 0) {
      return callGas('apiVodCheck', decodeURIComponent(p.slice('/api/vod/check/'.length))).then(makeJsonResponse);
    }
    if (p === '/api/export/m3u') {
      return callGas('apiExportM3u', q).then(function (r) {
        return new Response(r.body || '', {
          status: r.status || 200,
          headers: { 'Content-Type': r.contentType || 'audio/x-mpegurl; charset=utf-8' },
        });
      });
    }
    if (p === '/api/stream/proxy') {
      return callGas('apiStreamProxy', q.url || '').then(function (r) {
        var payload = r.isBase64 ? b64ToBytes(r.body || '') : (r.body || '');
        return new Response(payload, {
          status: r.status || 200,
          headers: { 'Content-Type': r.contentType || 'application/octet-stream' },
        });
      });
    }
    if (p.indexOf('/api/s/') === 0) {
      return callGas('apiStreamByToken', decodeURIComponent(p.slice('/api/s/'.length))).then(function (r) {
        var payload = r.isBase64 ? b64ToBytes(r.body || '') : (r.body || '');
        return new Response(payload, {
          status: r.status || 200,
          headers: { 'Content-Type': r.contentType || 'application/octet-stream' },
        });
      });
    }

    return Promise.resolve(new Response(JSON.stringify({ ok: false, message: 'APIエンドポイントが見つかりません。' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    }));
  };

  // Intercept XMLHttpRequest only for /api/stream/proxy and /api/s/<token> so hls.js works over GAS RPC
  var OrigXHR = window.XMLHttpRequest;
  function defineVal(obj, key, val) {
    try {
      Object.defineProperty(obj, key, { value: val, configurable: true, writable: true });
    } catch (e) {}
  }

  function PatchedXHR() {
    var xhr = new OrigXHR();
    var intercepted = null;
    var aborted = false;
    var origOpen = xhr.open.bind(xhr);
    var origSend = xhr.send.bind(xhr);
    var origAbort = xhr.abort.bind(xhr);

    xhr.open = function (method, url, async, user, pass) {
      var api = splitApiPath(typeof url === 'string' ? url : String(url || ''));
      if (api && api.pathname === '/api/stream/proxy') {
        intercepted = { fn: 'apiStreamProxy', arg: parseQuery(api.search).url || '', responseUrl: api.pathname + api.search };
        defineVal(xhr, 'readyState', 1);
        return;
      }
      if (api && api.pathname.indexOf('/api/s/') === 0) {
        intercepted = { fn: 'apiStreamByToken', arg: decodeURIComponent(api.pathname.slice('/api/s/'.length)), responseUrl: api.pathname };
        defineVal(xhr, 'readyState', 1);
        return;
      }
      intercepted = null;
      return origOpen(method, url, async === undefined ? true : async, user, pass);
    };

    xhr.abort = function () {
      if (intercepted !== null) {
        aborted = true;
        defineVal(xhr, 'readyState', 0);
        try { xhr.dispatchEvent(new Event('abort')); } catch (e) {}
        return;
      }
      return origAbort();
    };

    xhr.send = function (body) {
      if (intercepted === null) {
        return origSend(body);
      }
      var reqInfo = intercepted;
      aborted = false;
      callGas(reqInfo.fn, reqInfo.arg).then(function (r) {
        if (aborted) return;
        var status = r && typeof r.status === 'number' ? r.status : 502;
        var ct = (r && r.contentType) || 'application/octet-stream';
        var isB64 = Boolean(r && r.isBase64);
        var raw = (r && typeof r.body === 'string') ? r.body : '';
        var bytes = isB64 ? b64ToBytes(raw) : null;

        defineVal(xhr, 'readyState', 4);
        defineVal(xhr, 'status', status);
        defineVal(xhr, 'statusText', status >= 200 && status < 300 ? 'OK' : 'Error');
        defineVal(xhr, 'responseURL', reqInfo.responseUrl);
        xhr.getResponseHeader = function (name) {
          return String(name || '').toLowerCase() === 'content-type' ? ct : null;
        };
        xhr.getAllResponseHeaders = function () {
          return 'content-type: ' + ct + '\\r\\n';
        };

        if (xhr.responseType === 'arraybuffer') {
          var buf = bytes ? bytes.buffer : new TextEncoder().encode(raw).buffer;
          defineVal(xhr, 'response', buf);
        } else {
          defineVal(xhr, 'response', raw);
          defineVal(xhr, 'responseText', raw);
        }

        if (typeof xhr.onreadystatechange === 'function') xhr.onreadystatechange();
        if (typeof xhr.onload === 'function') xhr.onload();
        try { xhr.dispatchEvent(new ProgressEvent('load')); } catch (e) {}
        try { xhr.dispatchEvent(new ProgressEvent('loadend')); } catch (e) {}
      }).catch(function () {
        if (aborted) return;
        defineVal(xhr, 'readyState', 4);
        defineVal(xhr, 'status', 0);
        if (typeof xhr.onreadystatechange === 'function') xhr.onreadystatechange();
        if (typeof xhr.onerror === 'function') xhr.onerror();
        try { xhr.dispatchEvent(new ProgressEvent('error')); } catch (e) {}
        try { xhr.dispatchEvent(new ProgressEvent('loadend')); } catch (e) {}
      });
    };

    return xhr;
  }
  PatchedXHR.UNSENT = 0;
  PatchedXHR.OPENED = 1;
  PatchedXHR.HEADERS_RECEIVED = 2;
  PatchedXHR.LOADING = 3;
  PatchedXHR.DONE = 4;
  window.XMLHttpRequest = PatchedXHR;
})();
</script>`;

function inlineSingleFileGasPlugin() {
  return {
    name: 'inline-single-file-gas',
    apply: 'build' as const,
    closeBundle(error?: Error) {
      if (error) return;
      const outDir = path.resolve(__dirname, 'gas-dist');
      const indexPath = path.join(outDir, 'index.html');
      if (!fs.existsSync(indexPath)) return;

      let html = fs.readFileSync(indexPath, 'utf-8');

      // Inline CSS links
      html = html.replace(
        /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*\/?>/gi,
        (full, href: string) => {
          if (/^https?:\/\//i.test(href)) return full;
          const clean = href.replace(/^\.?\//, '');
          const cssPath = path.join(outDir, clean);
          if (!fs.existsSync(cssPath)) return full;
          const css = fs.readFileSync(cssPath, 'utf-8').replace(/<\/style/gi, '<\\/style');
          return `<style>${css}</style>`;
        }
      );

      // Extract & inline JS script tags (IIFE single bundle) and place before </body>
      // so <div id="root"> is always mounted before React executes.
      const inlinedScripts: string[] = [];
      html = html.replace(
        /<script\b[^>]*src=["']([^"']+)["'][^>]*><\/script>/gi,
        (full, src: string) => {
          if (/^https?:\/\//i.test(src)) return full;
          const clean = src.replace(/^\.?\//, '');
          const jsPath = path.join(outDir, clean);
          if (!fs.existsSync(jsPath)) return full;
          const js = fs.readFileSync(jsPath, 'utf-8').replace(/<\/script/gi, '<\\/script');
          inlinedScripts.push(`<script>${js}</script>`);
          return '';
        }
      );

      // Inject GAS fetch/XHR bridge right after <head> so it patches fetch/XHR before any app script runs
      html = html.replace(/<head([^>]*)>/i, (_m, attrs: string) => `<head${attrs}>\n    ${GAS_BRIDGE_SCRIPT}`);

      if (inlinedScripts.length > 0) {
        html = html.replace(/<\/body>/i, () => `${inlinedScripts.join('\n')}\n  </body>`);
      }

      const gasDir = path.resolve(__dirname, 'gas');
      fs.mkdirSync(gasDir, { recursive: true });
      fs.writeFileSync(path.join(gasDir, 'index.html'), html, 'utf-8');
      fs.rmSync(outDir, { recursive: true, force: true });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), inlineSingleFileGasPlugin()],
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
  build: {
    outDir: 'gas-dist',
    emptyOutDir: true,
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    rollupOptions: {
      output: {
        format: 'iife',
        inlineDynamicImports: true,
        entryFileNames: 'bundle.js',
        assetFileNames: 'asset.[ext]',
      },
    },
  },
});
