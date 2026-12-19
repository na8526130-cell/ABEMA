/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { ExtractorView } from './components/ExtractorView';
import { Header } from './components/Header';
import { HomeView } from './components/HomeView';
import { M3u8Analyzer } from './components/M3u8Analyzer';
import { QuickRelayMenu } from './components/QuickRelayMenu';
import { SearchCatalog } from './components/SearchCatalog';
import { Sidebar, type ActiveTab } from './components/Sidebar';
import { Toast } from './components/Toast';
import { WatchView } from './components/WatchView';
import { WorkerSettings } from './components/WorkerSettings';
import { buildCliCommands } from './shared/abemaParser';
import {
  getEffectiveRelayTarget,
  loadWorkerConfig,
  saveWorkerConfig,
  type WorkerConfig,
} from './shared/workerConfig';
import type {
  AbemaChannel,
  AbemaSlot,
  CatalogResponse,
  ChannelCategory,
  ExtractedStreamItem,
} from './shared/types';

const HISTORY_STORAGE_KEY = 'abema_stream_extract_history_v1';
const FAVORITES_STORAGE_KEY = 'abema_favorite_channels_v1';
const MAX_HISTORY_ITEMS = 25;

function loadJsonArray<T>(key: string, maxItems?: number): T[] {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return maxItems ? parsed.slice(0, maxItems) : parsed;
  } catch {
    return [];
  }
}

function saveJsonArray<T>(key: string, items: T[]) {
  try {
    window.localStorage.setItem(key, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors
  }
}

function slotToExtractedItem(slot: AbemaSlot): ExtractedStreamItem {
  return {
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
    extractedAt: new Date().toISOString(),
  };
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('home');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Live catalog state
  const [channels, setChannels] = useState<AbemaChannel[]>([]);
  const [slots, setSlots] = useState<AbemaSlot[]>([]);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [hasVodToken, setHasVodToken] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  // Shared search/filter state
  const [searchQuery, setSearchQuery] = useState('');
  const [category, setCategory] = useState<ChannelCategory>('all');
  const [regionFilter, setRegionFilter] = useState<'all' | 'global' | 'japan'>('all');

  // Watch / Favorites / Extractor / Analyzer state
  const [activeWatchSlot, setActiveWatchSlot] = useState<AbemaSlot | null>(null);
  const [watchSource, setWatchSource] = useState<'preview' | 'vod'>('preview');
  const [favorites, setFavorites] = useState<string[]>(() =>
    loadJsonArray<string>(FAVORITES_STORAGE_KEY)
  );
  const [extractedItem, setExtractedItem] = useState<ExtractedStreamItem | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [history, setHistory] = useState<ExtractedStreamItem[]>(() =>
    loadJsonArray<ExtractedStreamItem>(HISTORY_STORAGE_KEY, MAX_HISTORY_ITEMS)
  );
  const [analyzerUrl, setAnalyzerUrl] = useState('');
  const [workerConfig, setWorkerConfig] = useState<WorkerConfig>(() => loadWorkerConfig());

  const effectiveWorkerUrl = getEffectiveRelayTarget(workerConfig);
  const vodCount = slots.filter((s) => Boolean(s.vodPlayable)).length;

  // Toast notification
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string) => {
    setToastMessage(message);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
    }, 2600);
  }, []);

  const handleCopy = useCallback(
    async (text: string, label: string) => {
      try {
        await navigator.clipboard.writeText(text);
        showToast(`${label} をコピーしました`);
      } catch {
        showToast('クリップボードへのコピーに失敗しました');
      }
    },
    [showToast]
  );

  const handleToggleFavorite = useCallback(
    (channelId: string) => {
      setFavorites((prev) => {
        const exists = prev.includes(channelId);
        const next = exists ? prev.filter((id) => id !== channelId) : [channelId, ...prev];
        saveJsonArray(FAVORITES_STORAGE_KEY, next);
        showToast(exists ? 'マイリストから削除しました' : 'マイリストに追加しました');
        return next;
      });
    },
    [showToast]
  );

  const fetchCatalog = useCallback(async (force = false) => {
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const res = await fetch(force ? '/api/catalog?refresh=1' : '/api/catalog');
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.message || `取得エラー (HTTP ${res.status})`);
      }
      const catalog = data as CatalogResponse;
      const nextSlots = catalog.slots || [];
      setChannels(catalog.channels || []);
      setSlots(nextSlots);
      setUpdatedAt(catalog.updatedAt || null);
      setHasVodToken(Boolean(catalog.hasVodToken));
      setActiveWatchSlot((prev) => {
        if (!prev) return nextSlots[0] || null;
        return nextSlots.find((s) => s.channelId === prev.channelId) || prev;
      });
    } catch (err) {
      setCatalogError(
        err instanceof Error ? err.message : 'ABEMAデータの取得に失敗しました。'
      );
    } finally {
      setCatalogLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchCatalog(false);
    return () => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, [fetchCatalog]);

  const pushHistory = useCallback((item: ExtractedStreamItem) => {
    setHistory((prev) => {
      const filtered = prev.filter(
        (existing) => !(existing.id === item.id && existing.abemaUrl === item.abemaUrl)
      );
      const next = [item, ...filtered].slice(0, MAX_HISTORY_ITEMS);
      saveJsonArray(HISTORY_STORAGE_KEY, next);
      return next;
    });
  }, []);

  const handleSelectSlot = useCallback(
    (slot: AbemaSlot, source: 'preview' | 'vod' = 'preview') => {
      setActiveWatchSlot(slot);
      setWatchSource(source === 'vod' && slot.vodPlayable ? 'vod' : 'preview');
      setExtractedItem(slotToExtractedItem(slot));
      pushHistory(slotToExtractedItem(slot));
      setActiveTab('watch');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [pushHistory]
  );

  const handleExtract = useCallback(
    async (input: string): Promise<ExtractedStreamItem | null> => {
      setExtracting(true);
      setExtractError(null);
      try {
        const res = await fetch('/api/extract', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ input }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          setExtractError(data.message || 'ストリームの抽出に失敗しました。');
          return null;
        }
        const item = data.item as ExtractedStreamItem;
        setExtractedItem(item);
        pushHistory(item);
        showToast('ストリーム情報を抽出しました');
        return item;
      } catch {
        setExtractError('抽出APIへの接続に失敗しました。');
        return null;
      } finally {
        setExtracting(false);
      }
    },
    [pushHistory, showToast]
  );

  const handleExtractFromSearch = useCallback(
    async (input: string) => {
      setActiveTab('extract');
      await handleExtract(input);
    },
    [handleExtract]
  );

  const handleSubmitHeaderSearch = useCallback(
    (raw: string) => {
      const q = raw.trim();
      if (/^https?:\/\/abema\.tv\//i.test(q) || /^[a-z0-9-]+_s\d+_p\d+$/i.test(q)) {
        void handleExtractFromSearch(q);
        return;
      }
      setActiveTab('search');
    },
    [handleExtractFromSearch]
  );

  const handleOpenAnalyzer = useCallback((url: string) => {
    setAnalyzerUrl(url);
    setActiveTab('analyzer');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const handleClearHistory = useCallback(() => {
    setHistory([]);
    saveJsonArray(HISTORY_STORAGE_KEY, []);
    showToast('抽出履歴を消去しました');
  }, [showToast]);

  const handleSaveWorkerConfig = useCallback(
    (next: WorkerConfig) => {
      setWorkerConfig(next);
      saveWorkerConfig(next);
      if (next.mode === 'builtin') {
        showToast('内蔵サーバー中継に切り替えました');
      } else if (next.mode === 'worker' && next.baseUrl) {
        showToast('Cloudflare Worker 中継に切り替えました');
      } else {
        showToast('直接接続モードに切り替えました');
      }
    },
    [showToast]
  );

  const isCatalogView = activeTab === 'search' || activeTab === 'vod' || activeTab === 'mylist';

  return (
    <div className="min-h-screen bg-[#000000] text-[#F5F5F5] flex flex-col">
      <Header
        searchQuery={searchQuery}
        onSearchQueryChange={setSearchQuery}
        onSubmitSearch={handleSubmitHeaderSearch}
        onOpenMenu={() => setMobileMenuOpen(true)}
        onGoHome={() => setActiveTab('home')}
      />

      <Sidebar
        activeTab={activeTab}
        onChangeTab={(tab) => {
          setActiveTab(tab);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        favoriteCount={favorites.length}
        vodCount={vodCount}
      />

      <main className="flex-1 pb-16 md:pl-[76px] md:pb-8">
        {activeTab === 'home' && (
          <HomeView
            slots={slots}
            loading={catalogLoading}
            error={catalogError}
            favorites={favorites}
            onToggleFavorite={handleToggleFavorite}
            onSelectSlot={handleSelectSlot}
            onOpenSchedule={() => setActiveTab('search')}
            onOpenVod={() => setActiveTab('vod')}
            onRefresh={() => fetchCatalog(true)}
          />
        )}

        {isCatalogView && (
          <div className="mx-auto max-w-[1440px] px-3.5 py-5 sm:px-6 lg:px-8">
            <SearchCatalog
              slots={slots}
              loading={catalogLoading}
              error={catalogError}
              updatedAt={updatedAt}
              hasVodToken={hasVodToken}
              favorites={favorites}
              onToggleFavorite={handleToggleFavorite}
              searchQuery={searchQuery}
              onSearchQueryChange={setSearchQuery}
              category={category}
              onCategoryChange={setCategory}
              regionFilter={regionFilter}
              onRegionFilterChange={setRegionFilter}
              onRefresh={() => fetchCatalog(true)}
              onSelectSlot={handleSelectSlot}
              onCopy={handleCopy}
              onExtractDirect={handleExtractFromSearch}
              defaultVodOnly={activeTab === 'vod'}
              defaultFavOnly={activeTab === 'mylist'}
            />
          </div>
        )}

        {activeTab === 'watch' && (
          <WatchView
            slots={slots}
            activeSlot={activeWatchSlot}
            preferredSource={watchSource}
            favorites={favorites}
            workerBaseUrl={effectiveWorkerUrl}
            onToggleFavorite={handleToggleFavorite}
            onSelectSlot={handleSelectSlot}
            onCopy={handleCopy}
            onOpenAnalyzer={handleOpenAnalyzer}
            onGoHome={() => setActiveTab('home')}
          />
        )}

        {activeTab === 'extract' && (
          <div className="mx-auto max-w-[1440px] px-3.5 py-5 sm:px-6 lg:px-8">
            <ExtractorView
              sampleChannels={channels}
              history={history}
              workerBaseUrl={effectiveWorkerUrl}
              onClearHistory={handleClearHistory}
              onExtract={handleExtract}
              extracting={extracting}
              extractError={extractError}
              currentItem={extractedItem}
              onSelectHistoryItem={(item) => {
                setExtractedItem(item);
                setExtractError(null);
              }}
              onCopy={handleCopy}
              onOpenAnalyzer={handleOpenAnalyzer}
            />
          </div>
        )}

        {activeTab === 'analyzer' && (
          <div className="mx-auto max-w-[1440px] px-3.5 py-5 sm:px-6 lg:px-8">
            <M3u8Analyzer
              initialUrl={analyzerUrl}
              workerBaseUrl={effectiveWorkerUrl}
              onCopy={handleCopy}
            />
          </div>
        )}

        {activeTab === 'worker' && (
          <div className="mx-auto max-w-[1440px] px-3.5 py-5 sm:px-6 lg:px-8">
            <WorkerSettings
              config={workerConfig}
              onSaveConfig={handleSaveWorkerConfig}
              onCopy={handleCopy}
            />
          </div>
        )}
      </main>

      <footer className="border-t border-[#1A1A1A] bg-[#000000] md:pl-[76px]">
        <div className="mx-auto flex max-w-[1440px] flex-col gap-2 px-4 py-5 pb-20 text-xs text-[#737373] sm:flex-row sm:items-center sm:justify-between md:pb-5 sm:px-6 lg:px-8">
          <span>Cloudflare Worker または内蔵サーバー中継で配信（Choco-Abema サーバーは不使用）。</span>
          <span>非公式ツールです。ABEMAの利用規約・各配信条件を遵守してご利用ください。</span>
        </div>
      </footer>

      <QuickRelayMenu
        config={workerConfig}
        onSaveConfig={handleSaveWorkerConfig}
        onOpenSettings={() => setActiveTab('worker')}
      />

      <Toast message={toastMessage} onDismiss={() => setToastMessage(null)} />
    </div>
  );
}
