import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Plus,
  Search,
  Terminal,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  buildCliCommands,
  CATEGORY_LABELS,
  formatCompactNumber,
  formatDurationRange,
  formatRemainingMinutes,
  formatTimestampJst,
  getSlotProgress,
  isValidHttpsUrl,
} from '../shared/abemaParser';
import type { AbemaSlot, ChannelCategory } from '../shared/types';
import { HlsPlayer } from './HlsPlayer';
import { ThumbnailImage } from './ThumbnailImage';

interface WatchViewProps {
  slots: AbemaSlot[];
  activeSlot: AbemaSlot | null;
  preferredSource?: 'preview' | 'vod';
  favorites: string[];
  workerBaseUrl?: string;
  onToggleFavorite: (channelId: string) => void;
  onSelectSlot: (slot: AbemaSlot, source?: 'preview' | 'vod') => void;
  onCopy: (text: string, label: string) => void;
  onOpenAnalyzer: (url: string) => void;
  onGoHome: () => void;
}

type CliTool = 'ytdlp' | 'ffmpeg' | 'streamlink';

export function WatchView({
  slots,
  activeSlot,
  preferredSource = 'preview',
  favorites,
  workerBaseUrl,
  onToggleFavorite,
  onSelectSlot,
  onCopy,
  onOpenAnalyzer,
  onGoHome,
}: WatchViewProps) {
  const [channelQuery, setChannelQuery] = useState('');
  const [railCategory, setRailCategory] = useState<ChannelCategory | 'fav' | 'vod'>('all');
  const [activeTool, setActiveTool] = useState<CliTool>('ytdlp');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [theaterMode, setTheaterMode] = useState(false);
  const [showDetails, setShowDetails] = useState(false);

  const nowSec = Math.floor(Date.now() / 1000);
  const current = activeSlot ?? slots[0] ?? null;

  const filteredRailSlots = useMemo(() => {
    const q = channelQuery.trim().toLowerCase();
    return slots.filter((s) => {
      if (railCategory === 'fav' && !favorites.includes(s.channelId)) return false;
      if (railCategory === 'vod' && !s.vodPlayable) return false;
      if (
        railCategory !== 'all' &&
        railCategory !== 'fav' &&
        railCategory !== 'vod' &&
        s.category !== railCategory
      ) {
        return false;
      }
      if (q) {
        const hay = `${s.channelName} ${s.channelId} ${s.title}`.toLowerCase();
        return hay.includes(q);
      }
      return true;
    });
  }, [slots, railCategory, favorites, channelQuery]);

  const currentIndex = useMemo(() => {
    if (!current) return -1;
    return slots.findIndex((s) => s.id === current.id);
  }, [slots, current]);

  const prevSlot =
    currentIndex > 0 ? slots[currentIndex - 1] : slots.length > 1 ? slots[slots.length - 1] : null;
  const nextSlot =
    currentIndex >= 0 && currentIndex < slots.length - 1
      ? slots[currentIndex + 1]
      : slots.length > 1
        ? slots[0]
        : null;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }
      if ((e.key === '[' || (e.altKey && e.key === 'ArrowUp')) && prevSlot) {
        e.preventDefault();
        onSelectSlot(prevSlot);
      } else if ((e.key === ']' || (e.altKey && e.key === 'ArrowDown')) && nextSlot) {
        e.preventDefault();
        onSelectSlot(nextSlot);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [nextSlot, onSelectSlot, prevSlot]);

  const handleCopy = (value: string, key: string, label: string) => {
    onCopy(value, label);
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1500);
  };

  if (!current) {
    return (
      <div className="px-6 py-20 text-center text-sm text-[#A3A3A3]">
        現在配信中のチャンネルを読み込んでいます...
      </div>
    );
  }

  const isFav = favorites.includes(current.channelId);
  const progress = getSlotProgress(current.startAt, current.endAt, nowSec);
  const remaining = formatRemainingMinutes(current.endAt, nowSec);

  const commands = buildCliCommands({
    abemaUrl: current.abemaUrl,
    hlsUrl: current.playback.hls,
    outputName: `${current.channelId}_${current.id}`,
  });

  const streamRows = [
    { key: 'hlsPreview', label: 'HLS Live Preview（視聴可）', url: current.playback.hlsPreview },
    { key: 'vodPreview', label: 'HLS VOD 全編（視聴可）', url: current.playback.vodPreview },
    { key: 'hls', label: 'HLS 本編（独自キー保護）', url: current.playback.hls },
    { key: 'dash', label: 'DASH (MPD)', url: current.playback.dash },
  ].filter((r): r is { key: string; label: string; url: string } => Boolean(r.url));

  const handleDownloadJson = () => {
    const blob = new Blob([JSON.stringify(current, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = `abema_${current.channelId}_${current.id}.json`;
    a.click();
    URL.revokeObjectURL(objUrl);
    onCopy('JSONメタデータ', 'JSONを書き出しました');
  };

  return (
    <div className="mx-auto max-w-[1440px] px-3.5 py-4 sm:px-6 lg:px-8 space-y-4">
      {/* Breadcrumb matching Choco-Abema ss3 */}
      <nav
        aria-label="パンくずリスト"
        className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#8A8A8A]"
      >
        <button
          type="button"
          onClick={onGoHome}
          className="hover:text-white transition-colors cursor-pointer"
        >
          ホーム
        </button>
        <span aria-hidden="true">&gt;</span>
        <span>{CATEGORY_LABELS[current.category]}</span>
        <span aria-hidden="true">&gt;</span>
        <span>{current.channelName}</span>
        <span aria-hidden="true">&gt;</span>
        <span className="text-[#D4D4D4] truncate max-w-[260px] sm:max-w-md">{current.title}</span>
      </nav>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        {/* Main Player Column */}
        <div className={`space-y-5 ${theaterMode ? 'lg:col-span-12' : 'lg:col-span-8'}`}>
          {current.playback.hls || current.playback.hlsPreview || current.playback.vodPreview ? (
            <HlsPlayer
              url={current.playback.hls || current.playback.hlsPreview || current.playback.vodPreview!}
              previewUrl={current.playback.hlsPreview}
              vodPreviewUrl={current.playback.vodPreview}
              defaultSource={preferredSource}
              abemaUrl={current.abemaUrl}
              thumbnailUrl={current.thumbnailUrl}
              channelName={current.channelName}
              title={current.title}
              workerBaseUrl={workerBaseUrl}
              autoPlay
              theaterMode={theaterMode}
              onToggleTheater={() => setTheaterMode((prev) => !prev)}
              onInspectUrl={onOpenAnalyzer}
              onCopy={onCopy}
            />
          ) : (
            <div className="overflow-hidden rounded-md bg-[#121212]">
              <ThumbnailImage
                src={current.thumbnailUrl}
                alt={current.title}
                channelName={current.channelName}
                width={640}
                height={360}
                priority
                className="aspect-video w-full"
              />
            </div>
          )}

          {/* Title & Metadata matching ss3 */}
          <section className="space-y-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#A3A3A3]">
                <span className="font-medium text-[#E5E5E5]">{current.channelName}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {formatDurationRange(current.startAt, current.endAt)}
                </span>
                {remaining && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{remaining}</span>
                  </>
                )}
                {current.vodPlayable && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-white font-medium">無料VOD再生可</span>
                  </>
                )}
              </div>
              <h1 className="font-display text-xl font-bold leading-snug text-white sm:text-2xl">
                {current.title}
              </h1>
            </div>

            {/* Circular icon action row matching Choco-Abema ss2 */}
            <div className="flex flex-wrap items-center gap-5 pt-1">
              <button
                type="button"
                onClick={() => onToggleFavorite(current.channelId)}
                className="group flex flex-col items-center gap-1.5 text-[11px] text-[#BDBDBD] hover:text-white cursor-pointer"
              >
                <span
                  className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors ${
                    isFav
                      ? 'bg-[#262626] text-white border border-white/50'
                      : 'bg-white text-black group-hover:bg-[#E5E5E5]'
                  }`}
                >
                  {isFav ? (
                    <Check className="h-5 w-5" aria-hidden="true" />
                  ) : (
                    <Plus className="h-5 w-5" aria-hidden="true" />
                  )}
                </span>
                <span>{isFav ? '追加済み' : 'マイリスト'}</span>
              </button>

              <button
                type="button"
                onClick={() => handleCopy(current.abemaUrl, 'copy_url', '番組URL')}
                className="group flex flex-col items-center gap-1.5 text-[11px] text-[#BDBDBD] hover:text-white cursor-pointer"
              >
                <span className="flex h-11 w-11 items-center justify-center rounded-full bg-white text-black group-hover:bg-[#E5E5E5] transition-colors">
                  {copiedKey === 'copy_url' ? (
                    <Check className="h-5 w-5" aria-hidden="true" />
                  ) : (
                    <Copy className="h-4 w-4" aria-hidden="true" />
                  )}
                </span>
                <span>URLをコピー</span>
              </button>

              {isValidHttpsUrl(current.abemaUrl) && (
                <a
                  href={current.abemaUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group flex flex-col items-center gap-1.5 text-[11px] text-[#BDBDBD] hover:text-white"
                >
                  <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[#1F1F1F] text-white border border-[#333333] group-hover:bg-[#2A2A2A] transition-colors">
                    <ExternalLink className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <span>ABEMA公式</span>
                </a>
              )}

              {prevSlot && nextSlot && (
                <div className="ml-auto inline-flex items-center rounded border border-[#2A2A2A] bg-[#141414] overflow-hidden">
                  <button
                    type="button"
                    onClick={() => onSelectSlot(prevSlot)}
                    title={`前: ${prevSlot.channelName} ([ キー)`}
                    className="inline-flex h-9 items-center gap-1 px-3 text-xs text-[#D4D4D4] hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
                  >
                    <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                    <span className="hidden sm:inline">前CH</span>
                  </button>
                  <span className="h-4 w-px bg-[#262626]" aria-hidden="true" />
                  <button
                    type="button"
                    onClick={() => onSelectSlot(nextSlot)}
                    title={`次: ${nextSlot.channelName} (] キー)`}
                    className="inline-flex h-9 items-center gap-1 px-3 text-xs text-[#D4D4D4] hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
                  >
                    <span className="hidden sm:inline">次CH</span>
                    <ChevronRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>

            {/* Live progress bar */}
            <div className="space-y-1.5 pt-1">
              <div className="h-[3px] w-full overflow-hidden rounded-full bg-[#262626]">
                <div
                  className="h-full bg-white transition-all duration-300"
                  style={{ width: `${progress}%` }}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[#8A8A8A]">
                <span>
                  視聴 {formatCompactNumber(current.viewCount)} · コメント{' '}
                  {formatCompactNumber(current.commentCount)}
                </span>
                {current.timeshiftFreeEndAt && current.timeshiftFreeEndAt > nowSec && (
                  <span className="text-[#D4D4D4]">
                    無料見逃し 〜{formatTimestampJst(current.timeshiftFreeEndAt)}
                  </span>
                )}
              </div>
            </div>

            {/* Expandable program info (matching ss2 "詳細情報をみる") */}
            {(current.highlight || current.content || current.casts.length > 0) && (
              <div className="border-t border-[#1F1F1F] pt-3 space-y-2">
                {current.highlight && (
                  <p className="text-sm font-medium text-[#E5E5E5]">{current.highlight}</p>
                )}
                {showDetails && (
                  <div className="space-y-2 text-xs leading-relaxed text-[#A3A3A3]">
                    {current.content && <p className="whitespace-pre-line">{current.content}</p>}
                    {current.casts.length > 0 && (
                      <p>
                        <span className="text-[#D4D4D4] font-medium">出演: </span>
                        {current.casts.join(' / ')}
                      </p>
                    )}
                    {current.copyrights.length > 0 && (
                      <p className="text-[11px] text-[#737373]">
                        {current.copyrights.join(' ')}
                      </p>
                    )}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setShowDetails((v) => !v)}
                  className="text-xs font-medium text-[#A3A3A3] hover:text-white cursor-pointer"
                >
                  {showDetails ? '▲ 詳細を閉じる' : '▼ 詳細情報をみる'}
                </button>
              </div>
            )}
          </section>

          {/* Compact Stream URLs & CLI section */}
          <details className="rounded-md border border-[#1F1F1F] bg-[#0D0D0D] text-xs">
            <summary className="cursor-pointer px-4 py-3 font-medium text-[#D4D4D4] hover:text-white flex items-center justify-between">
              <span className="inline-flex items-center gap-2">
                <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
                ストリームURL / CLIコマンドを表示
              </span>
            </summary>
            <div className="border-t border-[#1F1F1F] p-4 space-y-4">
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleDownloadJson}
                  className="inline-flex items-center gap-1 rounded border border-[#2E2E2E] bg-[#181818] px-2.5 py-1 text-[11px] text-[#E5E5E5] hover:bg-[#242424] cursor-pointer"
                >
                  <Download className="h-3 w-3" aria-hidden="true" />
                  JSON保存
                </button>
              </div>

              <div className="divide-y divide-[#1F1F1F]">
                {streamRows.map((row) => (
                  <div key={row.key} className="flex items-center justify-between gap-3 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] text-[#8A8A8A]">{row.label}</div>
                      <div className="truncate font-mono text-[11px] text-[#D4D4D4]">
                        {row.url}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onOpenAnalyzer(row.url)}
                        className="rounded border border-[#2E2E2E] bg-[#181818] px-2 py-1 text-[11px] text-[#E5E5E5] hover:bg-[#242424] cursor-pointer"
                      >
                        解析
                      </button>
                      <button
                        type="button"
                        onClick={() => handleCopy(row.url, `url_${row.key}`, row.label)}
                        className="rounded border border-[#2E2E2E] bg-[#181818] px-2 py-1 text-[11px] text-[#E5E5E5] hover:bg-[#242424] cursor-pointer"
                      >
                        {copiedKey === `url_${row.key}` ? '済' : 'コピー'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="space-y-2">
                <div className="inline-flex rounded border border-[#262626] bg-black p-0.5">
                  {(['ytdlp', 'ffmpeg', 'streamlink'] as const).map((tool) => (
                    <button
                      key={tool}
                      type="button"
                      onClick={() => setActiveTool(tool)}
                      className={`rounded px-2.5 py-1 font-mono text-[11px] cursor-pointer ${
                        activeTool === tool
                          ? 'bg-white text-black font-semibold'
                          : 'text-[#9E9E9E] hover:text-white'
                      }`}
                    >
                      {tool === 'ytdlp' ? 'yt-dlp' : tool}
                    </button>
                  ))}
                </div>
                <div className="relative rounded border border-[#1F1F1F] bg-black p-3 pr-20">
                  <pre className="font-mono text-[11px] text-[#D4D4D4] whitespace-pre-wrap break-all">
                    {commands[activeTool]}
                  </pre>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy(commands[activeTool], `cli_${activeTool}`, `${activeTool} コマンド`)
                    }
                    className="absolute right-2.5 top-2.5 rounded border border-[#2E2E2E] bg-[#181818] px-2 py-1 text-[11px] text-white hover:bg-[#262626] cursor-pointer"
                  >
                    {copiedKey === `cli_${activeTool}` ? 'コピー済' : 'コピー'}
                  </button>
                </div>
              </div>
            </div>
          </details>
        </div>

        {/* Right Rail: "こちらもオススメ" matching Choco-Abema ss3 */}
        <aside
          aria-label="チャンネル切替"
          className={`space-y-3 ${theaterMode ? 'lg:col-span-12' : 'lg:col-span-4 lg:sticky lg:top-16'}`}
        >
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-bold text-white">こちらもオススメ</h2>
            <span className="font-mono text-[11px] tabular-nums text-[#8A8A8A]">
              {filteredRailSlots.length} ch
            </span>
          </div>

          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#737373]"
              aria-hidden="true"
            />
            <input
              type="text"
              value={channelQuery}
              onChange={(e) => setChannelQuery(e.target.value)}
              placeholder="チャンネル・番組を検索..."
              aria-label="チャンネル絞り込み"
              className="h-8 w-full rounded bg-[#141414] border border-[#262626] pl-8 pr-3 text-xs text-white placeholder-[#737373] focus:border-white/40 focus:outline-none"
            />
          </div>

          <div className="no-scrollbar flex items-center gap-1 overflow-x-auto pb-0.5 text-[11px]">
            {(
              [
                { id: 'all', label: 'すべて' },
                { id: 'vod', label: 'VOD可' },
                { id: 'fav', label: `マイリスト` },
                { id: 'anime', label: 'アニメ' },
                { id: 'news', label: 'ニュース' },
                { id: 'drama', label: 'ドラマ' },
                { id: 'variety', label: 'バラエティ' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setRailCategory(tab.id)}
                className={`rounded-full px-2.5 py-1 font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  railCategory === tab.id
                    ? 'bg-white text-black'
                    : 'bg-[#181818] text-[#BDBDBD] hover:bg-[#262626] hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <ul className="max-h-[620px] space-y-2.5 overflow-y-auto pr-1">
            {filteredRailSlots.length === 0 ? (
              <li className="py-10 text-center text-xs text-[#737373]">
                該当するチャンネルが見つかりません
              </li>
            ) : (
              filteredRailSlots.map((slot) => {
                const selected = slot.id === current.id;
                const fav = favorites.includes(slot.channelId);
                return (
                  <li key={slot.id} className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        onSelectSlot(slot, railCategory === 'vod' && slot.vodPlayable ? 'vod' : 'preview');
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                      className={`group flex flex-1 min-w-0 items-center gap-3 rounded-md p-1.5 text-left transition-colors cursor-pointer ${
                        selected ? 'bg-white/10' : 'hover:bg-white/5'
                      }`}
                    >
                      <div className="relative aspect-video w-[120px] shrink-0 overflow-hidden rounded bg-[#181818]">
                        <ThumbnailImage
                          src={slot.thumbnailUrl}
                          alt={slot.title}
                          channelName={slot.channelName}
                          width={240}
                          height={135}
                          className="h-full w-full transition-transform duration-300 group-hover:scale-[1.04]"
                        />
                        <div className="absolute inset-x-0 bottom-0 h-[2px] bg-white/15">
                          <div
                            className="h-full bg-white"
                            style={{ width: `${getSlotProgress(slot.startAt, slot.endAt, nowSec)}%` }}
                          />
                        </div>
                      </div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="line-clamp-2 text-xs font-medium leading-snug text-[#F5F5F5] group-hover:text-white">
                          {slot.title}
                        </div>
                        <div className="truncate text-[11px] text-[#8A8A8A]">
                          {slot.channelName}
                          {slot.vodPlayable ? ' · VOD可' : ''}
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => onToggleFavorite(slot.channelId)}
                      aria-label={fav ? 'マイリスト解除' : 'マイリスト追加'}
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#A3A3A3] hover:bg-white/10 hover:text-white cursor-pointer"
                    >
                      {fav ? (
                        <Check className="h-4 w-4 text-white" aria-hidden="true" />
                      ) : (
                        <Plus className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </li>
                );
              })
            )}
          </ul>
        </aside>
      </div>
    </div>
  );
}
