import {
  Bookmark,
  Calendar,
  Clapperboard,
  Code2,
  Home,
  Link2,
  Server,
  X,
} from 'lucide-react';
import type { ComponentType } from 'react';

export type ActiveTab = 'home' | 'search' | 'vod' | 'mylist' | 'watch' | 'extract' | 'analyzer' | 'worker';

interface SidebarProps {
  activeTab: ActiveTab;
  onChangeTab: (tab: ActiveTab) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  favoriteCount: number;
  vodCount: number;
}

const RAIL_ITEMS: Array<{
  id: ActiveTab;
  label: string;
  icon: ComponentType<{ className?: string }>;
}> = [
  { id: 'home', label: 'ホーム', icon: Home },
  { id: 'search', label: '番組表', icon: Calendar },
  { id: 'vod', label: '無料VOD', icon: Clapperboard },
  { id: 'mylist', label: 'マイリスト', icon: Bookmark },
  { id: 'extract', label: 'URL抽出', icon: Link2 },
  { id: 'analyzer', label: 'M3U8', icon: Code2 },
  { id: 'worker', label: '中継', icon: Server },
];

export function Sidebar({
  activeTab,
  onChangeTab,
  mobileOpen,
  onCloseMobile,
  favoriteCount,
  vodCount,
}: SidebarProps) {
  const handlePick = (tab: ActiveTab) => {
    onChangeTab(tab);
    onCloseMobile();
  };

  return (
    <>
      {/* Desktop narrow ABEMA-style left icon rail */}
      <aside
        aria-label="サイドナビゲーション"
        className="hidden md:flex fixed left-0 top-14 bottom-0 z-30 w-[76px] flex-col items-center gap-1 border-r border-[#1F1F1F] bg-[#0B0B0B] py-3"
      >
        {RAIL_ITEMS.map((item) => {
          const Icon = item.icon;
          const active =
            activeTab === item.id || (item.id === 'home' && activeTab === 'watch');
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handlePick(item.id)}
              className={`relative flex w-16 flex-col items-center justify-center gap-1 rounded-md py-2.5 text-[10px] font-medium transition-colors cursor-pointer ${
                active
                  ? 'bg-white/10 text-white'
                  : 'text-[#9E9E9E] hover:bg-white/5 hover:text-white'
              }`}
            >
              <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
              <span className="whitespace-nowrap">{item.label}</span>
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute left-0 top-2.5 bottom-2.5 w-[2px] rounded-r bg-white"
                />
              )}
            </button>
          );
        })}
      </aside>

      {/* Mobile slide-in drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 md:hidden">
          <div
            className="absolute inset-0 bg-black/75 backdrop-blur-[2px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative flex h-full w-64 flex-col bg-[#0F0F0F] border-r border-[#262626] p-4">
            <div className="flex items-center justify-between pb-4 border-b border-[#262626]">
              <span className="font-display text-base font-bold tracking-tight text-white">
                kaito-abema
              </span>
              <button
                type="button"
                onClick={onCloseMobile}
                aria-label="メニューを閉じる"
                className="rounded-md p-1.5 text-[#A3A3A3] hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            <nav className="mt-3 flex flex-col gap-1">
              {RAIL_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                const meta =
                  item.id === 'mylist' && favoriteCount > 0
                    ? String(favoriteCount)
                    : item.id === 'vod' && vodCount > 0
                      ? String(vodCount)
                      : null;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handlePick(item.id)}
                    className={`flex items-center justify-between rounded-md px-3 py-2.5 text-sm font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-white/12 text-white'
                        : 'text-[#BDBDBD] hover:bg-white/5 hover:text-white'
                    }`}
                  >
                    <span className="flex items-center gap-3">
                      <Icon className="h-4 w-4" aria-hidden="true" />
                      {item.label}
                    </span>
                    {meta && (
                      <span className="font-mono text-xs tabular-nums text-[#8A8A8A]">
                        {meta}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </aside>
        </div>
      )}

      {/* Mobile bottom compact nav (<= 56px, well under 15% cap) */}
      <nav
        aria-label="モバイルナビゲーション"
        className="fixed bottom-0 inset-x-0 z-30 flex h-14 items-center justify-around border-t border-[#1F1F1F] bg-[#0B0B0B]/95 backdrop-blur-md md:hidden"
      >
        {RAIL_ITEMS.slice(0, 5).map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handlePick(item.id)}
              className={`flex flex-col items-center justify-center gap-0.5 px-2 py-1 text-[10px] font-medium cursor-pointer ${
                active ? 'text-white' : 'text-[#8A8A8A]'
              }`}
            >
              <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
              <span className="whitespace-nowrap">{item.label}</span>
            </button>
          );
        })}
      </nav>
    </>
  );
}
