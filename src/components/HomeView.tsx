import { ChevronLeft, ChevronRight, Grid, Play, Plus, RefreshCw, Check } from 'lucide-react';
import { useMemo, useRef } from 'react';
import {
  formatDurationRange,
  getSlotProgress,
} from '../shared/abemaParser';
import type { AbemaSlot } from '../shared/types';
import { ThumbnailImage } from './ThumbnailImage';

interface HomeViewProps {
  slots: AbemaSlot[];
  loading: boolean;
  error: string | null;
  favorites: string[];
  onToggleFavorite: (channelId: string) => void;
  onSelectSlot: (slot: AbemaSlot, source?: 'preview' | 'vod') => void;
  onOpenSchedule: () => void;
  onOpenVod: () => void;
  onRefresh: () => void;
}

interface ShelfRowProps {
  title: string;
  items: AbemaSlot[];
  source?: 'preview' | 'vod';
  nowSec: number;
  favorites: string[];
  onToggleFavorite: (channelId: string) => void;
  onSelectSlot: (slot: AbemaSlot, source?: 'preview' | 'vod') => void;
  onSeeAll?: () => void;
}

function ShelfRow({
  title,
  items,
  source = 'preview',
  nowSec,
  favorites,
  onToggleFavorite,
  onSelectSlot,
  onSeeAll,
}: ShelfRowProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  if (items.length === 0) return null;

  const scrollBy = (delta: number) => {
    scrollerRef.current?.scrollBy({ left: delta, behavior: 'smooth' });
  };

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between px-4 sm:px-6 lg:px-8">
        <h2 className="font-display text-base font-bold text-white sm:text-lg">{title}</h2>
        {onSeeAll && (
          <button
            type="button"
            onClick={onSeeAll}
            className="text-xs font-medium text-[#A3A3A3] hover:text-white transition-colors cursor-pointer"
          >
            すべて見る
          </button>
        )}
      </div>

      <div className="group/shelf relative">
        <div
          ref={scrollerRef}
          className="no-scrollbar flex gap-3 overflow-x-auto px-4 pb-2 sm:px-6 lg:px-8"
        >
          {items.map((slot) => {
            const pct = getSlotProgress(slot.startAt, slot.endAt, nowSec);
            const isFav = favorites.includes(slot.channelId);
            return (
              <article
                key={`${title}-${slot.id}`}
                onClick={() => onSelectSlot(slot, source)}
                className="group w-[170px] shrink-0 cursor-pointer space-y-2 sm:w-[210px] lg:w-[228px]"
              >
                <div className="relative aspect-video w-full overflow-hidden rounded bg-[#181818]">
                  <ThumbnailImage
                    src={slot.thumbnailUrl}
                    alt={slot.title}
                    channelName={slot.channelName}
                    width={420}
                    height={236}
                    className="h-full w-full transition-transform duration-300 group-hover:scale-[1.04]"
                  />
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-black/75 to-transparent" />
                  <div className="absolute bottom-1.5 left-2 max-w-[75%] truncate text-[10px] font-semibold text-white/95 drop-shadow">
                    {slot.channelName}
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleFavorite(slot.channelId);
                    }}
                    aria-label={isFav ? 'マイリスト解除' : 'マイリスト追加'}
                    className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-white opacity-0 transition-opacity group-hover:opacity-100 hover:bg-black/85 cursor-pointer"
                  >
                    {isFav ? (
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                  </button>
                  <div className="absolute inset-x-0 bottom-0 h-[2px] bg-white/15">
                    <div className="h-full bg-white" style={{ width: `${pct}%` }} />
                  </div>
                </div>
                <div className="space-y-0.5">
                  <h3 className="line-clamp-2 text-xs font-medium leading-snug text-[#F5F5F5] group-hover:text-white sm:text-[13px]">
                    {slot.title}
                  </h3>
                  <div className="flex items-center gap-1.5 text-[11px] text-[#8A8A8A]">
                    <span>{source === 'vod' ? '無料VOD' : '無料'}</span>
                    {slot.vodPlayable && source !== 'vod' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>VOD可</span>
                      </>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>

        {/* Left / Right shelf arrows */}
        <button
          type="button"
          onClick={() => scrollBy(-520)}
          aria-label="左へスクロール"
          className="hidden md:flex absolute left-1 top-1/3 -translate-y-1/2 h-10 w-10 items-center justify-center rounded-full bg-black/70 text-white opacity-0 transition-opacity group-hover/shelf:opacity-100 hover:bg-black/90 cursor-pointer"
        >
          <ChevronLeft className="h-6 w-6" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => scrollBy(520)}
          aria-label="右へスクロール"
          className="hidden md:flex absolute right-1 top-1/3 -translate-y-1/2 h-10 w-10 items-center justify-center rounded-full bg-black/70 text-white opacity-0 transition-opacity group-hover/shelf:opacity-100 hover:bg-black/90 cursor-pointer"
        >
          <ChevronRight className="h-6 w-6" aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}

export function HomeView({
  slots,
  loading,
  error,
  favorites,
  onToggleFavorite,
  onSelectSlot,
  onOpenSchedule,
  onOpenVod,
  onRefresh,
}: HomeViewProps) {
  const nowSec = Math.floor(Date.now() / 1000);

  const heroSlot = useMemo(() => {
    if (slots.length === 0) return null;
    const news = slots.find((s) => s.channelId === 'abema-news');
    if (news) return news;
    return [...slots].sort((a, b) => b.viewCount - a.viewCount)[0];
  }, [slots]);

  const vodSlots = useMemo(
    () => slots.filter((s) => Boolean(s.vodPlayable)).sort((a, b) => b.viewCount - a.viewCount),
    [slots]
  );

  const popularSlots = useMemo(
    () => [...slots].sort((a, b) => b.viewCount - a.viewCount).slice(0, 18),
    [slots]
  );

  const animeSlots = useMemo(
    () => slots.filter((s) => s.category === 'anime').sort((a, b) => b.viewCount - a.viewCount),
    [slots]
  );

  const newsSlots = useMemo(
    () => slots.filter((s) => s.category === 'news').sort((a, b) => b.viewCount - a.viewCount),
    [slots]
  );

  const dramaVarietySlots = useMemo(
    () =>
      slots
        .filter((s) => s.category === 'drama' || s.category === 'variety')
        .sort((a, b) => b.viewCount - a.viewCount),
    [slots]
  );

  const sportsSlots = useMemo(
    () =>
      slots
        .filter((s) => s.category === 'sports' || s.category === 'other')
        .sort((a, b) => b.viewCount - a.viewCount),
    [slots]
  );

  if (error) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-16 text-center space-y-4">
        <p className="text-sm text-[#E5E5E5]">{error}</p>
        <button
          type="button"
          onClick={onRefresh}
          className="inline-flex items-center gap-2 rounded bg-white px-5 py-2.5 text-sm font-semibold text-black hover:bg-[#E5E5E5] cursor-pointer"
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          再読み込み
        </button>
      </div>
    );
  }

  if (loading && slots.length === 0) {
    return (
      <div className="space-y-8 px-4 py-6 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-center">
          <div className="space-y-4 lg:col-span-5">
            <div className="h-4 w-32 animate-pulse rounded bg-[#1A1A1A]" />
            <div className="h-9 w-5/6 animate-pulse rounded bg-[#1A1A1A]" />
            <div className="h-10 w-36 animate-pulse rounded bg-[#1A1A1A]" />
          </div>
          <div className="aspect-video w-full animate-pulse rounded bg-[#1A1A1A] lg:col-span-7" />
        </div>
        <div className="flex gap-3 overflow-hidden">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="w-[210px] shrink-0 space-y-2">
              <div className="aspect-video w-full animate-pulse rounded bg-[#1A1A1A]" />
              <div className="h-3.5 w-4/5 animate-pulse rounded bg-[#1A1A1A]" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8 pb-12">
      {/* Split Hero ("ただいま放送中") matching Choco-Abema ss4 */}
      {heroSlot && (
        <section className="relative overflow-hidden bg-gradient-to-b from-[#141414] via-[#0A0A0A] to-[#000000] px-4 pt-6 pb-4 sm:px-6 lg:px-8 lg:pt-8">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-center">
            <div className="space-y-4 lg:col-span-5">
              <div className="flex items-center gap-2 text-sm font-bold text-white">
                <span>ただいま放送中</span>
                <span className="h-2 w-2 rounded-full bg-[#EF4444]" aria-hidden="true" />
              </div>
              <h1 className="font-display text-2xl font-bold leading-snug text-white sm:text-3xl text-balance">
                {heroSlot.title}
              </h1>
              <div className="font-mono text-xs tabular-nums text-[#BDBDBD]">
                {heroSlot.channelName}
                <span className="mx-2" aria-hidden="true">·</span>
                {formatDurationRange(heroSlot.startAt, heroSlot.endAt)}
              </div>
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => onSelectSlot(heroSlot, 'preview')}
                  className="inline-flex items-center gap-2 rounded bg-white px-6 py-2.5 text-sm font-bold text-black transition-colors hover:bg-[#E5E5E5] cursor-pointer"
                >
                  <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                  視聴する
                </button>
                {heroSlot.vodPlayable && (
                  <button
                    type="button"
                    onClick={() => onSelectSlot(heroSlot, 'vod')}
                    className="inline-flex items-center gap-2 rounded border border-[#3A3A3A] bg-[#181818] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#262626] cursor-pointer"
                  >
                    VOD(全編)
                  </button>
                )}
              </div>
            </div>

            <div className="relative lg:col-span-7">
              <button
                type="button"
                onClick={() => onSelectSlot(heroSlot, 'preview')}
                className="group relative block aspect-video w-full overflow-hidden rounded-md bg-[#121212] cursor-pointer"
              >
                <ThumbnailImage
                  src={heroSlot.thumbnailUrl}
                  alt={heroSlot.title}
                  channelName={heroSlot.channelName}
                  width={640}
                  height={360}
                  priority
                  className="h-full w-full transition-transform duration-500 group-hover:scale-[1.02]"
                />
                <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-transparent" />
                <span className="absolute right-3 bottom-3 inline-flex items-center gap-1.5 rounded bg-black/75 px-3 py-1.5 text-xs font-semibold text-white backdrop-blur-sm">
                  <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                  今すぐ再生
                </span>
              </button>
            </div>
          </div>

          <div className="mt-5 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onOpenVod}
              className="inline-flex items-center gap-1.5 rounded border border-[#2E2E2E] bg-[#141414] px-3.5 py-1.5 text-xs font-medium text-[#E5E5E5] hover:bg-[#222222] cursor-pointer"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              無料VOD ({vodSlots.length})
            </button>
            <button
              type="button"
              onClick={onOpenSchedule}
              className="inline-flex items-center gap-1.5 rounded border border-[#2E2E2E] bg-[#141414] px-3.5 py-1.5 text-xs font-medium text-[#E5E5E5] hover:bg-[#222222] cursor-pointer"
            >
              <Grid className="h-3.5 w-3.5" aria-hidden="true" />
              一覧
            </button>
          </div>
        </section>
      )}

      {/* Horizontal Shelves matching ABEMA / Choco-Abema home */}
      <ShelfRow
        title="放送中の人気チャンネル"
        items={popularSlots}
        nowSec={nowSec}
        favorites={favorites}
        onToggleFavorite={onToggleFavorite}
        onSelectSlot={onSelectSlot}
        onSeeAll={onOpenSchedule}
      />

      <ShelfRow
        title="無料VOD（全編シーク再生可）"
        items={vodSlots}
        source="vod"
        nowSec={nowSec}
        favorites={favorites}
        onToggleFavorite={onToggleFavorite}
        onSelectSlot={onSelectSlot}
        onSeeAll={onOpenVod}
      />

      <ShelfRow
        title="アニメ"
        items={animeSlots}
        nowSec={nowSec}
        favorites={favorites}
        onToggleFavorite={onToggleFavorite}
        onSelectSlot={onSelectSlot}
      />

      <ShelfRow
        title="ニュース"
        items={newsSlots}
        nowSec={nowSec}
        favorites={favorites}
        onToggleFavorite={onToggleFavorite}
        onSelectSlot={onSelectSlot}
      />

      <ShelfRow
        title="ドラマ・バラエティ"
        items={dramaVarietySlots}
        nowSec={nowSec}
        favorites={favorites}
        onToggleFavorite={onToggleFavorite}
        onSelectSlot={onSelectSlot}
      />

      <ShelfRow
        title="スポーツ・その他"
        items={sportsSlots}
        nowSec={nowSec}
        favorites={favorites}
        onToggleFavorite={onToggleFavorite}
        onSelectSlot={onSelectSlot}
      />
    </div>
  );
}
