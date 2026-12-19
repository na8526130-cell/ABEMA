import { Menu, Search } from 'lucide-react';
import type { ActiveTab } from './Sidebar';

export type { ActiveTab };

interface HeaderProps {
  searchQuery: string;
  onSearchQueryChange: (q: string) => void;
  onSubmitSearch: (q: string) => void;
  onOpenMenu: () => void;
  onGoHome: () => void;
}

export function Header({
  searchQuery,
  onSearchQueryChange,
  onSubmitSearch,
  onOpenMenu,
  onGoHome,
}: HeaderProps) {
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSubmitSearch(searchQuery);
  };

  return (
    <header className="sticky top-0 z-40 h-14 border-b border-[#1A1A1A] bg-[#000000]/95 backdrop-blur-md">
      <div className="flex h-full items-center justify-between gap-4 px-3 sm:px-5">
        {/* Left: Hamburger + crisp white ABEMA-style wordmark */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onOpenMenu}
            aria-label="メニューを開く"
            className="inline-flex h-9 w-9 items-center justify-center rounded-md text-[#D4D4D4] hover:bg-white/10 hover:text-white transition-colors md:hidden cursor-pointer"
          >
            <Menu className="h-5 w-5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onGoHome}
            className="font-display text-lg font-bold tracking-tight text-white hover:opacity-85 transition-opacity whitespace-nowrap shrink-0 cursor-pointer"
          >
            kaito-abema
          </button>
        </div>

        {/* Right: Sleek dark search bar like Choco-Abema */}
        <form onSubmit={handleSubmit} className="relative w-full max-w-[300px] sm:max-w-[340px]">
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            placeholder="タイトル、出演者、URLを検索"
            aria-label="タイトル、出演者、URLを検索"
            className="h-9 w-full rounded bg-[#141414] border border-[#2A2A2A] pl-3.5 pr-9 text-xs text-white placeholder-[#737373] transition-colors focus:border-white/50 focus:bg-[#1A1A1A] focus:outline-none"
          />
          <button
            type="submit"
            aria-label="検索"
            className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex h-6 w-6 items-center justify-center rounded text-[#A3A3A3] hover:text-white cursor-pointer"
          >
            <Search className="h-4 w-4" aria-hidden="true" />
          </button>
        </form>
      </div>
    </header>
  );
}
