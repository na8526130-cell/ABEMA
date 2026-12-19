import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  RefreshCw,
  Server,
  ShieldCheck,
} from 'lucide-react';
import { useState } from 'react';
import workerScript from '../../cloudflare-worker/worker.js?raw';
import wranglerToml from '../../cloudflare-worker/wrangler.toml?raw';
import {
  normalizeWorkerBaseUrl,
  type RelayMode,
  type WorkerConfig,
} from '../shared/workerConfig';

interface WorkerSettingsProps {
  config: WorkerConfig;
  onSaveConfig: (next: WorkerConfig) => void;
  onCopy: (text: string, label: string) => void;
}

interface HealthCheckResult {
  ok: boolean;
  message: string;
}

export function WorkerSettings({
  config,
  onSaveConfig,
  onCopy,
}: WorkerSettingsProps) {
  const [mode, setMode] = useState<RelayMode>(config.mode);
  const [urlInput, setUrlInput] = useState(config.baseUrl);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [health, setHealth] = useState<HealthCheckResult | null>(null);
  const [copiedCode, setCopiedCode] = useState<'js' | 'toml' | null>(null);

  const handleSelectMode = (nextMode: RelayMode) => {
    setMode(nextMode);
    setValidationError(null);
    setHealth(null);

    if (nextMode === 'builtin') {
      onSaveConfig({ mode: 'builtin', enabled: true, baseUrl: urlInput.trim() });
    } else if (nextMode === 'direct') {
      onSaveConfig({ mode: 'direct', enabled: false, baseUrl: urlInput.trim() });
    } else {
      const normalized = normalizeWorkerBaseUrl(urlInput);
      if (normalized) {
        onSaveConfig({ mode: 'worker', enabled: true, baseUrl: normalized });
      }
    }
  };

  const handleSaveWorker = (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);
    setHealth(null);

    const normalized = normalizeWorkerBaseUrl(urlInput);
    if (!normalized) {
      setValidationError(
        '有効な HTTPS の Cloudflare Worker URL（例: https://abema-relay.your-subdomain.workers.dev）を入力してください。'
      );
      return;
    }

    setMode('worker');
    setUrlInput(normalized);
    onSaveConfig({ mode: 'worker', enabled: true, baseUrl: normalized });
  };

  const handleTestBuiltin = async () => {
    setTesting(true);
    setHealth(null);
    setValidationError(null);
    try {
      const res = await fetch('/api/proxy/health', { cache: 'no-store' });
      const data = (await res.json()) as { ok?: boolean; service?: string; externalServerUsed?: boolean };
      if (!res.ok || !data.ok) {
        setHealth({
          ok: false,
          message: `内蔵サーバー中継の応答に失敗しました（HTTP ${res.status}）。`,
        });
        return;
      }
      setHealth({
        ok: true,
        message: '内蔵サーバー中継は正常に稼働中です（外部サーバー・Choco-Abemaサーバー不使用）。',
      });
    } catch {
      setHealth({
        ok: false,
        message: '内蔵サーバー中継への接続テストに失敗しました。',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleTestWorker = async () => {
    setValidationError(null);
    setHealth(null);
    const normalized = normalizeWorkerBaseUrl(urlInput);
    if (!normalized) {
      setValidationError('接続テストを行う前に、有効な HTTPS URL を入力してください。');
      return;
    }
    setTesting(true);
    try {
      const res = await fetch(`${normalized}/health`, {
        method: 'GET',
        mode: 'cors',
        credentials: 'omit',
      });
      const data = (await res.json()) as { ok?: boolean; colo?: string; country?: string };
      if (!res.ok || !data.ok) {
        setHealth({
          ok: false,
          message: `Worker は応答しましたが正常ステータスではありません（HTTP ${res.status}）。`,
        });
        return;
      }
      const loc = [data.country, data.colo].filter((v) => v && v !== 'unknown').join(' / ');

      // Verify whether the deployed Worker also relays ABEMA's public preview key endpoint
      let previewKeySupported = false;
      try {
        const keyCheck = await fetch(
          `${normalized}/proxy?url=${encodeURIComponent('https://license.p-c3-e.abema-tv.com/abematv-hls-preview')}`,
          { method: 'GET', mode: 'cors', credentials: 'omit' }
        );
        previewKeySupported = keyCheck.status !== 400 && keyCheck.status !== 403;
      } catch {
        previewKeySupported = false;
      }

      setHealth({
        ok: true,
        message: previewKeySupported
          ? `Worker 接続成功${loc ? `（リージョン: ${loc}）` : ''}。Preview 鍵の中継にも対応しています。`
          : `Worker 接続成功${loc ? `（リージョン: ${loc}）` : ''}。現在の worker.js は Preview 鍵の中継に未対応ですが、このアプリでは鍵のみ内蔵中継（/api/stream/proxy）へ自動で補完して再生します。すべて Worker 経由にしたい場合は下の最新 worker.js を再デプロイしてください。`,
      });
    } catch {
      setHealth({
        ok: false,
        message: 'Worker へ接続できませんでした。URL・デプロイ状態・CORS設定を確認してください。',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleCopyFile = (kind: 'js' | 'toml') => {
    const content = kind === 'js' ? workerScript : wranglerToml;
    onCopy(content, kind === 'js' ? 'worker.js' : 'wrangler.toml');
    setCopiedCode(kind);
    window.setTimeout(() => setCopiedCode((prev) => (prev === kind ? null : prev)), 1500);
  };

  const handleDownloadFile = (filename: string, content: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(objUrl);
    onCopy(filename, `${filename} をダウンロード`);
  };

  const activeModeLabel =
    config.mode === 'builtin'
      ? '内蔵サーバー中継（推奨）'
      : config.mode === 'worker' && config.baseUrl
        ? `自分の Cloudflare Worker（${config.baseUrl}）`
        : '直接接続（中継なし）';

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="space-y-1.5">
        <h1 className="font-display text-2xl font-bold text-[#F1F5F9]">中継設定</h1>
        <p className="text-sm text-[#94A3B8]">
          外部の Choco-Abema サーバーや第三者 Worker を使わず、このアプリ内蔵のサーバー中継で ABEMA のライブ配信（Preview HLS）を再生できます。
        </p>
      </div>

      {/* Mode Selection */}
      <section className="rounded-lg border border-[#1F2630] bg-[#11161D] p-4 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#F1F5F9]">ストリーム中継方式</h2>
            <p className="mt-0.5 text-xs text-[#94A3B8]">
              現在の設定: <span className="text-[#00D67D] font-medium">{activeModeLabel}</span>
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <button
            type="button"
            onClick={() => handleSelectMode('builtin')}
            className={`rounded-md border p-4 text-left transition-colors cursor-pointer ${
              mode === 'builtin'
                ? 'border-[#00D67D] bg-[#00D67D]/10'
                : 'border-[#1F2630] bg-[#0B0F14] hover:border-[#2E3744]'
            }`}
          >
            <div className="flex items-center gap-2 text-xs font-semibold text-[#F1F5F9]">
              <Server className={`h-4 w-4 ${mode === 'builtin' ? 'text-[#00D67D]' : 'text-[#94A3B8]'}`} aria-hidden="true" />
              内蔵サーバー中継
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-[#94A3B8]">
              このアプリのサーバー経由で HLS と Preview 鍵を中継します。外部サーバー不要です。
            </p>
          </button>

          <button
            type="button"
            onClick={() => handleSelectMode('worker')}
            className={`rounded-md border p-4 text-left transition-colors cursor-pointer ${
              mode === 'worker'
                ? 'border-[#00D67D] bg-[#00D67D]/10'
                : 'border-[#1F2630] bg-[#0B0F14] hover:border-[#2E3744]'
            }`}
          >
            <div className="flex items-center gap-2 text-xs font-semibold text-[#F1F5F9]">
              <ShieldCheck className={`h-4 w-4 ${mode === 'worker' ? 'text-[#00D67D]' : 'text-[#94A3B8]'}`} aria-hidden="true" />
              自分の Worker
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-[#94A3B8]">
              ご自身の Cloudflare Worker にデプロイした中継 URL を使いたい場合向けです。
            </p>
          </button>

          <button
            type="button"
            onClick={() => handleSelectMode('direct')}
            className={`rounded-md border p-4 text-left transition-colors cursor-pointer ${
              mode === 'direct'
                ? 'border-[#00D67D] bg-[#00D67D]/10'
                : 'border-[#1F2630] bg-[#0B0F14] hover:border-[#2E3744]'
            }`}
          >
            <div className="text-xs font-semibold text-[#F1F5F9]">直接接続</div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-[#94A3B8]">
              中継を通さずブラウザから直接取得します（CORS制限で再生できない場合があります）。
            </p>
          </button>
        </div>

        {mode === 'builtin' && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#1F2630] bg-[#0B0F14] px-4 py-3">
            <div className="text-xs text-[#CBD5E1]">
              <span className="font-mono text-[#00D67D]">/api/stream/proxy</span> — ABEMA関連ドメイン（HTTPS）のみを許可した安全な内蔵中継です。
            </div>
            <button
              type="button"
              onClick={handleTestBuiltin}
              disabled={testing}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-[#2E3744] bg-[#171D26] px-3.5 text-xs font-medium text-[#F1F5F9] hover:bg-[#222B38] disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${testing ? 'animate-spin' : ''}`} aria-hidden="true" />
              接続テスト
            </button>
          </div>
        )}

        {mode === 'worker' && (
          <form onSubmit={handleSaveWorker} className="flex flex-col gap-2.5 sm:flex-row">
            <input
              type="url"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="https://abema-relay.<your-subdomain>.workers.dev"
              aria-label="Cloudflare Worker URL"
              className="h-11 flex-1 rounded-md border border-[#1F2630] bg-[#0B0F14] px-3.5 font-mono text-xs text-[#F1F5F9] placeholder-[#64748B] focus:border-[#00D67D] focus:outline-none"
            />
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleTestWorker}
                disabled={testing || !urlInput.trim()}
                className="inline-flex h-11 items-center gap-1.5 rounded-md border border-[#2E3744] bg-[#171D26] px-4 text-xs font-medium text-[#F1F5F9] hover:bg-[#222B38] disabled:opacity-50 whitespace-nowrap cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${testing ? 'animate-spin' : ''}`} aria-hidden="true" />
                接続テスト
              </button>
              <button
                type="submit"
                className="h-11 rounded-md bg-[#00D67D] px-5 text-xs font-semibold text-[#041A10] hover:bg-[#00BF6F] whitespace-nowrap cursor-pointer"
              >
                保存して使用
              </button>
            </div>
          </form>
        )}

        {validationError && (
          <div className="rounded-md border border-red-900/60 bg-red-950/30 px-3.5 py-2.5 text-xs text-red-200">
            {validationError}
          </div>
        )}

        {health && (
          <div
            className={`flex items-start gap-2.5 rounded-md border px-3.5 py-3 text-xs leading-relaxed ${
              health.ok
                ? 'border-[#00D67D]/40 bg-[#00D67D]/5 text-[#E2E8F0]'
                : 'border-amber-800/60 bg-amber-950/30 text-amber-100'
            }`}
          >
            {health.ok ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 text-[#00D67D] shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="mt-0.5 h-4 w-4 text-amber-400 shrink-0" aria-hidden="true" />
            )}
            <span>{health.message}</span>
          </div>
        )}
      </section>

      {/* Security / Playback transparency */}
      <section className="rounded-lg border border-[#1F2630] bg-[#11161D] p-4 sm:p-6 space-y-2.5 text-xs leading-relaxed text-[#CBD5E1]">
        <h2 className="text-sm font-semibold text-[#F1F5F9]">中継のしくみと制限事項</h2>
        <ul className="list-disc space-y-1.5 pl-5 text-[#94A3B8]">
          <li>
            既定ではこのアプリ自身のサーバー（<code className="font-mono text-[#CBD5E1]">/api/stream/proxy</code>）を使用し、Choco-Abema を含む第三者サーバーへは一切接続しません。
          </li>
          <li>
            ABEMA 公式 API が公開しているライブ Preview HLS（180p / 240p）と標準 HTTPS 鍵を中継するため、全60チャンネルをブラウザ内で即座に視聴できます。
          </li>
          <li>
            本編の高画質ストリーム（<code className="font-mono text-[#CBD5E1]">abematv-license://</code>）や DRM 回避・トークン偽造・広告除去処理は行いません。高画質視聴は ABEMA 公式または対応 CLI ツールをご利用ください。
          </li>
        </ul>
      </section>

      {/* Optional Self-hosted Cloudflare Worker */}
      <section className="rounded-lg border border-[#1F2630] bg-[#11161D] p-4 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#F1F5F9]">
              任意: 自分の Cloudflare Worker をデプロイする（worker.js）
            </h2>
            <p className="mt-0.5 text-xs text-[#64748B]">
              内蔵中継の代わりに自分の Cloudflare アカウント上で中継を動かしたい場合のみご利用ください。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleCopyFile('js')}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#00D67D] px-3 py-1.5 text-xs font-semibold text-[#041A10] hover:bg-[#00BF6F] cursor-pointer"
            >
              {copiedCode === 'js' ? (
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              コピー
            </button>
            <button
              type="button"
              onClick={() =>
                handleDownloadFile('worker.js', workerScript, 'text/javascript;charset=utf-8')
              }
              className="inline-flex items-center gap-1.5 rounded-md border border-[#2E3744] bg-[#171D26] px-3 py-1.5 text-xs font-medium text-[#F1F5F9] hover:bg-[#222B38] cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              worker.js
            </button>
            <button
              type="button"
              onClick={() =>
                handleDownloadFile('wrangler.toml', wranglerToml, 'text/plain;charset=utf-8')
              }
              className="inline-flex items-center gap-1.5 rounded-md border border-[#2E3744] bg-[#171D26] px-3 py-1.5 text-xs font-medium text-[#F1F5F9] hover:bg-[#222B38] cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              wrangler.toml
            </button>
          </div>
        </div>

        <pre className="max-h-72 overflow-auto rounded-md border border-[#1F2630] bg-[#0B0F14] p-3.5 font-mono text-[11px] leading-relaxed text-[#CBD5E1]">
          {workerScript}
        </pre>
      </section>
    </div>
  );
}
