import { ArrowUpCircle, HelpCircle, KeyRound, Pause, Play, RefreshCw, Search, Square, Zap } from 'lucide-react';
import type { ScanProgress, TabId, UpdaterTick } from '../types';
import { MobileMenuButton } from './Sidebar';

const TAB_TITLES: Record<TabId, { title: string; subtitle: string }> = {
  overview: { title: 'Command Center Overview', subtitle: 'Real-time pipeline topology, KPIs & smart diagnostics' },
  analytics: { title: 'Analytics & Diagrams', subtitle: '4-stage Sankey funnel, scan telemetry, codecs & portal benchmarks' },
  livetv: { title: 'Live TV Catalog', subtitle: 'Verified channels with local EPG, favorites, HLS/FFmpeg preview & MPV/VLC launch' },
  guide: { title: 'TV Guide & XMLTV Aggregator', subtitle: '6-hour EPG timeline, XMLTV .xml/.xml.gz ingestion & unified /xmltv.php export' },
  vod: { title: 'Movies & TV Shows', subtitle: 'SQLite FTS5 instant VOD browser with episode inspector & native playback' },
  sources: { title: 'Sources & Probe Lab', subtitle: 'Inspect all indexed URLs, filter errors & run live 4-stage FFmpeg probes' },
  portals: { title: 'VOD Portals Studio', subtitle: 'Manage Xtream credentials, benchmark speeds & trigger in-app VOD imports' },
  docs: { title: 'Doc Cleaner & File Manager', subtitle: 'Upload playlists to doc/, scan raw files to clean working M3U/TXT & export' },
  scans: { title: 'Scans & Expansion', subtitle: 'Historical verification runs, provider breakdown & remote M3U expansion' },
  services: { title: 'Services, Tunnel & Logs', subtitle: 'Systemd unit lifecycle, health checks, HTTPS tunnel & live journalctl viewer' },
  clients: { title: 'Clients Hub', subtitle: 'Stremio, IPTVnator / Xtream Codes API & Kodi 20/21 native OLED add-on' },
  settings: { title: 'Settings & Auto-Updater', subtitle: 'Live-edit quality gates, relay, scanner concurrency & GitHub Release auto-updates' }
};

interface TopbarProps {
  activeTab: TabId;
  progress: ScanProgress | null;
  updater: UpdaterTick | null;
  onNavigate: (tab: TabId) => void;
  onOpenMobile: () => void;
  onOpenPalette: () => void;
  onOpenShortcuts: () => void;
  onOpenTokenModal: () => void;
  onTriggerScan: (mode: 'new' | 'smart' | 'deep') => void;
  onPauseScan: () => void;
  onResumeScan: () => void;
  onAbortScan: () => void;
}

function fmtEta(sec?: number | null): string | null {
  if (!sec || sec <= 0) return null;
  const s = Math.round(sec);
  if (s < 60) return `~${s}s left`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem > 0 ? `~${m}m ${rem}s left` : `~${m}m left`;
}

export function Topbar({
  activeTab,
  progress,
  updater,
  onNavigate,
  onOpenMobile,
  onOpenPalette,
  onOpenShortcuts,
  onOpenTokenModal,
  onTriggerScan,
  onPauseScan,
  onResumeScan,
  onAbortScan
}: TopbarProps) {
  const meta = TAB_TITLES[activeTab];
  const running = Boolean(progress?.running);
  const paused = Boolean(progress?.paused);
  const etaLabel = fmtEta(progress?.etaSec);
  const pct =
    running && progress?.total && progress.total > 0
      ? Math.min(100, Math.round(((progress.tested || 0) / progress.total) * 100))
      : 0;

  return (
    <header className="shrink-0 z-30 border-b border-white/[0.06] bg-black/90 backdrop-blur-xl">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 lg:px-6 py-3">
        <div className="flex items-center gap-3 min-w-0">
          <MobileMenuButton onClick={onOpenMobile} />
          <div className="min-w-0">
            <h1 className="text-[15px] font-bold tracking-tight text-zinc-100 truncate">{meta.title}</h1>
            <p className="text-xs text-zinc-500 truncate hidden sm:block">{meta.subtitle}</p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {(updater?.updateAvailable || updater?.updating) && (
            <button
              onClick={() => onNavigate('settings')}
              className="hidden sm:inline-flex items-center gap-1.5 rounded-lg border border-sky-400/35 bg-sky-500/15 px-2.5 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/25 transition cursor-pointer"
            >
              <ArrowUpCircle className={`w-3.5 h-3.5 text-sky-400 ${updater.updating ? 'animate-spin' : ''}`} />
              <span>{updater.updating ? 'Updating…' : `v${updater.latestVersion} Ready`}</span>
            </button>
          )}

          <button
            onClick={onOpenPalette}
            className="md:hidden rounded-lg border border-white/[0.08] bg-white/[0.03] p-2 text-zinc-400 hover:border-white/[0.16] hover:text-zinc-200 transition cursor-pointer"
            title="Search channels, VOD, EPG (Ctrl+K)"
            aria-label="Open global search"
          >
            <Search className="w-3.5 h-3.5 accent-text" />
          </button>

          <button
            onClick={onOpenPalette}
            className="hidden md:inline-flex items-center gap-2 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-1.5 text-xs text-zinc-400 hover:border-white/[0.16] hover:text-zinc-200 transition cursor-pointer min-w-[230px] justify-between"
          >
            <span className="flex items-center gap-2 truncate">
              <Search className="w-3.5 h-3.5 accent-text shrink-0" />
              <span className="truncate">Search channels, VOD, EPG…</span>
            </span>
            <kbd className="rounded border border-white/[0.08] bg-black/80 px-1.5 py-0.5 text-[10px] font-mono text-zinc-500 shrink-0">
              Ctrl K
            </kbd>
          </button>

          {running ? (
            <div className="inline-flex items-center gap-1.5">
              <button
                onClick={paused ? onResumeScan : onPauseScan}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
                  paused
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                    : 'border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                }`}
              >
                {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                {paused ? 'Resume' : 'Pause'}
              </button>
              <button
                onClick={onAbortScan}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/25 transition cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                Abort
              </button>
            </div>
          ) : (
            <div className="inline-flex items-center rounded-lg border border-white/[0.08] bg-white/[0.02] p-0.5">
              <button
                onClick={() => onTriggerScan('new')}
                className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/15 transition cursor-pointer"
                title="Only test newly added URLs from doc/"
              >
                <Zap className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">New</span>
              </button>
              <button
                onClick={() => onTriggerScan('smart')}
                className="inline-flex items-center gap-1.5 rounded-md bg-sky-500 px-3 py-1 text-xs font-semibold text-black hover:bg-sky-400 transition cursor-pointer shadow-sm shadow-sky-500/20"
                title="Smart scan (skips recently dead URLs within cooldown)"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Smart Scan</span>
              </button>
              <button
                onClick={() => onTriggerScan('deep')}
                className="hidden sm:inline-flex items-center rounded-md px-2.5 py-1 text-xs font-medium text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200 transition cursor-pointer"
                title="Deep re-scan all sources including recently dead"
              >
                Deep
              </button>
            </div>
          )}

          <button
            onClick={onOpenShortcuts}
            className="rounded-lg border border-white/[0.08] bg-white/[0.03] p-1.5 text-zinc-400 hover:text-zinc-100 hover:border-white/[0.16] transition cursor-pointer"
            title="Keyboard shortcuts (?)"
            aria-label="Keyboard shortcuts"
          >
            <HelpCircle className="w-4 h-4" />
          </button>

          <button
            onClick={onOpenTokenModal}
            className="rounded-lg border border-white/[0.08] bg-white/[0.03] p-1.5 text-zinc-400 hover:text-zinc-100 hover:border-white/[0.16] transition cursor-pointer"
            title="Configure ADMIN_TOKEN"
            aria-label="Configure Admin Token"
          >
            <KeyRound className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Live SSE scan progress bar */}
      {running && progress && (
        <div className="border-t border-amber-500/20 bg-amber-500/[0.07] px-4 lg:px-6 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs mb-1.5">
            <div className="flex items-center gap-2 text-amber-300 font-medium">
              <span
                className={`inline-block h-2 w-2 rounded-full ${
                  paused ? 'bg-zinc-400' : 'bg-amber-400 animate-ping'
                }`}
              />
              <span>
                Scan #{progress.scanId ?? '—'} · Phase: <strong className="font-mono">{progress.phase}</strong>
              </span>
              {paused && (
                <span className="rounded bg-amber-500/25 border border-amber-400/40 px-1.5 py-0.5 text-[10px] font-mono text-amber-200">
                  PAUSED
                </span>
              )}
            </div>
            <div className="flex items-center gap-4 font-mono tabular-nums text-[11px] text-zinc-300">
              <span>
                {progress.tested ?? 0} / {progress.total ?? 0} ({pct}%)
              </span>
              <span className="text-emerald-400">Playable: {progress.playable ?? 0}</span>
              <span className="text-rose-400">Dead: {progress.dead ?? 0}</span>
              {progress.linksPerSec ? <span className="text-sky-400">{progress.linksPerSec} u/s</span> : null}
              {etaLabel && <span className="text-amber-300">{etaLabel}</span>}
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
