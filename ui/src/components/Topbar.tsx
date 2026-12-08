import { KeyRound, RefreshCw, Search, Square, Zap } from 'lucide-react';
import type { ScanProgress, TabId } from '../types';
import { MobileMenuButton } from './Sidebar';

const TAB_TITLES: Record<TabId, { title: string; subtitle: string }> = {
  overview: { title: 'Command Center Overview', subtitle: 'Real-time pipeline topology, KPIs & smart diagnostics' },
  analytics: { title: 'Analytics & Diagrams', subtitle: '4-stage Sankey funnel, scan telemetry, codecs & portal benchmarks' },
  livetv: { title: 'Live TV Catalog', subtitle: 'Verified channels with local EPG, favorites, HLS preview & MPV/VLC launch' },
  vod: { title: 'Movies & TV Shows', subtitle: 'SQLite FTS5 instant VOD browser with episode inspector & native playback' },
  sources: { title: 'Sources & Probe Lab', subtitle: 'Inspect all indexed URLs, filter errors & run live 4-stage FFmpeg probes' },
  portals: { title: 'VOD Portals Studio', subtitle: 'Manage Xtream credentials, benchmark speeds & trigger in-app VOD imports' },
  docs: { title: 'Doc Cleaner & File Manager', subtitle: 'Upload playlists to doc/, scan raw files to clean working M3U/TXT & export' },
  scans: { title: 'Scans & Expansion', subtitle: 'Historical verification runs, provider breakdown & remote M3U expansion' },
  services: { title: 'Services, Tunnel & Logs', subtitle: 'Systemd unit lifecycle, health checks, HTTPS tunnel & live journalctl viewer' },
  clients: { title: 'Clients Hub', subtitle: 'Stremio, IPTVnator / Xtream Codes API & Kodi 20/21 native OLED add-on' },
  settings: { title: 'Runtime Settings Studio', subtitle: 'Live-edit quality gates, signed relay, VOD filters & scanner concurrency' }
};

interface TopbarProps {
  activeTab: TabId;
  progress: ScanProgress | null;
  onOpenMobile: () => void;
  onOpenPalette: () => void;
  onOpenTokenModal: () => void;
  onTriggerScan: (mode: 'new' | 'smart' | 'deep') => void;
  onAbortScan: () => void;
}

export function Topbar({
  activeTab,
  progress,
  onOpenMobile,
  onOpenPalette,
  onOpenTokenModal,
  onTriggerScan,
  onAbortScan
}: TopbarProps) {
  const meta = TAB_TITLES[activeTab];
  const running = Boolean(progress?.running);
  const pct =
    running && progress?.total && progress.total > 0
      ? Math.min(100, Math.round(((progress.tested || 0) / progress.total) * 100))
      : 0;

  return (
    <header className="sticky top-0 z-30 border-b border-zinc-900 bg-black/90 backdrop-blur-md">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 lg:px-6 py-3">
        <div className="flex items-center gap-3 min-w-0">
          <MobileMenuButton onClick={onOpenMobile} />
          <div className="min-w-0">
            <h1 className="text-base font-bold tracking-tight text-zinc-100 truncate">{meta.title}</h1>
            <p className="text-xs text-zinc-500 truncate hidden sm:block">{meta.subtitle}</p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={onOpenPalette}
            className="hidden md:inline-flex items-center gap-2 rounded-lg border border-zinc-800 bg-[#090a0d] px-3 py-1.5 text-xs text-zinc-400 hover:border-zinc-700 hover:text-zinc-200 transition cursor-pointer"
          >
            <Search className="w-3.5 h-3.5" />
            <span>Commands…</span>
            <kbd className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] font-mono text-zinc-500">Ctrl K</kbd>
          </button>

          {running ? (
            <button
              onClick={onAbortScan}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/25 transition cursor-pointer"
            >
              <Square className="w-3.5 h-3.5" />
              Abort Scan
            </button>
          ) : (
            <>
              <button
                onClick={() => onTriggerScan('new')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/12 px-2.5 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20 transition cursor-pointer"
                title="Only test newly added URLs from doc/"
              >
                <Zap className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Scan New</span>
              </button>
              <button
                onClick={() => onTriggerScan('smart')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-black hover:bg-sky-400 transition cursor-pointer"
                title="Smart scan (skips recently dead URLs within cooldown)"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Smart Scan</span>
              </button>
              <button
                onClick={() => onTriggerScan('deep')}
                className="hidden sm:inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-900 transition cursor-pointer"
                title="Deep re-scan all sources including recently dead"
              >
                Deep
              </button>
            </>
          )}

          <button
            onClick={onOpenTokenModal}
            className="rounded-lg border border-zinc-800 bg-zinc-950 p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 transition cursor-pointer"
            title="Configure ADMIN_TOKEN"
            aria-label="Configure Admin Token"
          >
            <KeyRound className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Live SSE scan progress bar */}
      {running && progress && (
        <div className="border-t border-amber-500/25 bg-amber-500/8 px-4 lg:px-6 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs mb-1.5">
            <div className="flex items-center gap-2 text-amber-300 font-medium">
              <span className="inline-block h-2 w-2 rounded-full bg-amber-400 animate-ping" />
              <span>
                Scan #{progress.scanId ?? '—'} · Phase: <strong className="font-mono">{progress.phase}</strong>
              </span>
            </div>
            <div className="flex items-center gap-4 font-mono text-[11px] text-zinc-300">
              <span>
                {progress.tested ?? 0} / {progress.total ?? 0} ({pct}%)
              </span>
              <span className="text-emerald-400">Playable: {progress.playable ?? 0}</span>
              <span className="text-rose-400">Dead: {progress.dead ?? 0}</span>
              {progress.linksPerSec ? <span className="text-sky-400">{progress.linksPerSec} u/s</span> : null}
            </div>
          </div>
          <div className="h-1.5 w-full rounded-full bg-zinc-900 overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-sky-500 via-emerald-400 to-amber-400 transition-all duration-300"
              style={{ width: `${Math.max(4, pct)}%` }}
            />
          </div>
        </div>
      )}
    </header>
  );
}
