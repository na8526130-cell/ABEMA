import { Check, Menu, Server } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { DEFAULT_WORKER_URL, type RelayMode, type WorkerConfig } from '../shared/workerConfig';

interface QuickRelayMenuProps {
  config: WorkerConfig;
  onSaveConfig: (next: WorkerConfig) => void;
  onOpenSettings: () => void;
}

export function QuickRelayMenu({
  config,
  onSaveConfig,
  onOpenSettings,
}: QuickRelayMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onClickOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, [open]);

  const selectMode = (mode: RelayMode) => {
    if (mode === 'worker') {
      const targetUrl = config.baseUrl || DEFAULT_WORKER_URL;
      onSaveConfig({ mode: 'worker', enabled: true, baseUrl: targetUrl });
    } else if (mode === 'builtin') {
      onSaveConfig({ mode: 'builtin', enabled: true, baseUrl: config.baseUrl || DEFAULT_WORKER_URL });
    } else {
      onSaveConfig({ mode: 'direct', enabled: false, baseUrl: config.baseUrl || DEFAULT_WORKER_URL });
    }
    setOpen(false);
  };

  const options: Array<{ id: RelayMode; label: string; sub: string }> = [
    {
      id: 'worker',
      label: 'Cloudflare Worker',
      sub: (config.baseUrl || DEFAULT_WORKER_URL).replace(/^https:\/\//, ''),
    },
    { id: 'builtin', label: '内蔵サーバー中継', sub: '/api/stream/proxy' },
    { id: 'direct', label: '直接接続', sub: '中継なし' },
  ];

  return (
    <div ref={rootRef} className="fixed bottom-16 right-4 z-40 md:bottom-5 md:right-5">
      {open && (
        <div className="mb-2 w-60 overflow-hidden rounded-lg border border-[#2E2E2E] bg-[#141414] shadow-2xl">
          <div className="divide-y divide-[#222222]">
            {options.map((opt) => {
              const active = config.mode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => selectMode(opt.id)}
                  className={`flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs transition-colors cursor-pointer ${
                    active ? 'bg-white/8 text-white' : 'text-[#BDBDBD] hover:bg-white/5 hover:text-white'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="font-medium truncate">{opt.label}</div>
                    <div className="mt-0.5 font-mono text-[10px] text-[#737373] truncate">
                      {opt.sub}
                    </div>
                  </div>
                  {active && <Check className="h-3.5 w-3.5 shrink-0 text-[#60A5FA]" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onOpenSettings();
            }}
            className="flex w-full items-center gap-2 border-t border-[#262626] px-3.5 py-2.5 text-left text-xs text-[#A3A3A3] hover:bg-white/5 hover:text-white cursor-pointer"
          >
            <Server className="h-3.5 w-3.5" aria-hidden="true" />
            中継の状態・設定を見る
          </button>
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="中継サーバー切替"
        title="中継サーバー切替"
        className="flex h-11 w-11 items-center justify-center rounded-full border border-[#333333] bg-[#1C1C1C] text-white shadow-lg transition-colors hover:bg-[#2A2A2A] cursor-pointer"
      >
        <Menu className="h-5 w-5" aria-hidden="true" />
      </button>
    </div>
  );
}
