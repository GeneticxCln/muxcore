import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  CalendarClock,
  Copy,
  Film,
  FileText,
  Globe,
  Play,
  RefreshCw,
  Scissors,
  Search,
  Server,
  Settings,
  Sliders,
  Square,
  Tv,
  Zap
} from 'lucide-react';
import type { ChannelItem, TabId, VodItem } from '../types';
import { apiFetch, cleanDisplayName } from '../lib/api';
import type { PreviewTarget } from './HlsPreviewModal';

export type PaletteAction =
  | 'scan_new'
  | 'scan_smart'
  | 'scan_deep'
  | 'scan_abort'
  | 'vod_refresh'
  | 'vod_reload'
  | 'epg_refresh'
  | 'prune_dead'
  | 'copy_manifest'
  | 'health_run';

interface CommandItem {
  id: string;
  label: string;
  sublabel?: string;
  group: string;
  keywords: string;
  icon: typeof Tv;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (tab: TabId) => void;
  onAction: (action: PaletteAction) => void;
  onPreview: (target: PreviewTarget) => void;
  onOpenSeries?: (series: VodItem) => void;
}

export function CommandPalette({ open, onClose, onNavigate, onAction, onPreview, onOpenSeries }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const [liveResults, setLiveResults] = useState<CommandItem[]>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const items = useMemo<CommandItem[]>(
    () => [
      { id: 'nav-overview', label: 'Go to Overview & Live Topology', group: 'Navigate', keywords: 'home dashboard topology kpi', icon: Activity, run: () => onNavigate('overview') },
      { id: 'nav-analytics', label: 'Go to Analytics & ECharts Diagrams', group: 'Navigate', keywords: 'charts sankey funnel graphs metrics', icon: BarChart3, run: () => onNavigate('analytics') },
      { id: 'nav-livetv', label: 'Go to Live TV Channels & EPG', group: 'Navigate', keywords: 'tv channels epg stream mpv vlc', icon: Tv, run: () => onNavigate('livetv') },
      { id: 'nav-guide', label: 'Go to TV Guide & XMLTV EPG', group: 'Navigate', keywords: 'guide xmltv schedule epg timeline', icon: CalendarClock, run: () => onNavigate('guide') },
      { id: 'nav-vod', label: 'Go to Movies & TV Shows (VOD)', group: 'Navigate', keywords: 'movies series shows cinema fts5', icon: Film, run: () => onNavigate('vod') },
      { id: 'nav-sources', label: 'Go to Sources & Probe Lab', group: 'Navigate', keywords: 'probe debug errors urls', icon: Sliders, run: () => onNavigate('sources') },
      { id: 'nav-portals', label: 'Go to VOD Portals Manager', group: 'Navigate', keywords: 'xtream portals import refresh speed', icon: Globe, run: () => onNavigate('portals') },
      { id: 'nav-docs', label: 'Go to Doc Cleaner & File Manager', group: 'Navigate', keywords: 'upload m3u working files doc backups', icon: FileText, run: () => onNavigate('docs') },
      { id: 'nav-scans', label: 'Go to Scans & Expansion Diagnostics', group: 'Navigate', keywords: 'history expansion playlists qos mute', icon: RefreshCw, run: () => onNavigate('scans') },
      { id: 'nav-services', label: 'Go to Systemd Services, Tunnel & Logs', group: 'Navigate', keywords: 'systemd journalctl restart tunnel health', icon: Server, run: () => onNavigate('services') },
      { id: 'nav-clients', label: 'Go to Clients Hub (Stremio / Kodi / Plex)', group: 'Navigate', keywords: 'stremio kodi zip iptvnator xtream plex hdhr qr', icon: Zap, run: () => onNavigate('clients') },
      { id: 'nav-settings', label: 'Go to Runtime Settings & Auto-Updater', group: 'Navigate', keywords: 'config quality relay concurrency update', icon: Settings, run: () => onNavigate('settings') },
      { id: 'act-scan-new', label: 'Trigger Fast Scan (New URLs Only)', group: 'Quick Actions', keywords: 'scan fast new incremental', icon: Zap, run: () => onAction('scan_new') },
      { id: 'act-scan-smart', label: 'Trigger Smart Scan (Skip Recently Dead)', group: 'Quick Actions', keywords: 'scan smart verify', icon: RefreshCw, run: () => onAction('scan_smart') },
      { id: 'act-scan-deep', label: 'Trigger Deep Re-scan (All Sources)', group: 'Quick Actions', keywords: 'scan deep full all', icon: RefreshCw, run: () => onAction('scan_deep') },
      { id: 'act-scan-abort', label: 'Abort Active Verification Scan', group: 'Quick Actions', keywords: 'abort cancel stop scan', icon: Square, run: () => onAction('scan_abort') },
      { id: 'act-vod-refresh', label: 'Start Incremental VOD Refresh', group: 'Quick Actions', keywords: 'vod import refresh movies series', icon: Film, run: () => onAction('vod_refresh') },
      { id: 'act-vod-reload', label: 'Hot-Reload VOD SQLite Cache', group: 'Quick Actions', keywords: 'vod reload cache sqlite', icon: RefreshCw, run: () => onAction('vod_reload') },
      { id: 'act-epg-refresh', label: 'Refresh All XMLTV EPG Feeds', group: 'Quick Actions', keywords: 'epg xmltv refresh guide', icon: CalendarClock, run: () => onAction('epg_refresh') },
      { id: 'act-prune-dead', label: 'Prune Orphaned Dead Sources', group: 'Quick Actions', keywords: 'prune clean dead database', icon: Scissors, run: () => onAction('prune_dead') },
      { id: 'act-copy-manifest', label: 'Copy Local Stremio Manifest URL', group: 'Quick Actions', keywords: 'copy manifest stremio url', icon: Copy, run: () => onAction('copy_manifest') },
      { id: 'act-health', label: 'Run On-Demand Health Check', group: 'Quick Actions', keywords: 'health check service status', icon: Activity, run: () => onAction('health_run') }
    ],
    [onNavigate, onAction]
  );

  // Live debounced search across Live TV channels, Movies, TV Shows & Live EPG when query >= 2 chars
  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (q.length < 2) {
      setLiveResults([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const [chRes, movieRes, seriesRes, epgRes] = await Promise.all([
          apiFetch<{ items: ChannelItem[] }>(`/api/channels?search=${encodeURIComponent(q)}&page=1&pageSize=5`).catch(() => ({ items: [] })),
          apiFetch<{ items: VodItem[] }>(`/api/vod/browse?catalog=movies&search=${encodeURIComponent(q)}&page=1&pageSize=4`).catch(() => ({ items: [] })),
          apiFetch<{ items: VodItem[] }>(`/api/vod/browse?catalog=series&search=${encodeURIComponent(q)}&page=1&pageSize=4`).catch(() => ({ items: [] })),
          apiFetch<{
            items: Array<{
              channelId: string;
              channelName: string;
              bestSourceId: number;
              resolution: string | null;
              logo: string | null;
              title: string;
              startMs: number;
              endMs: number;
              isLive: boolean;
            }>;
          }>(`/api/epg/search?q=${encodeURIComponent(q)}&hours=8&limit=4`).catch(() => ({ items: [] }))
        ]);
        if (cancelled) return;
        const dynamic: CommandItem[] = [];
        for (const ch of chRes.items || []) {
          if (!ch.bestSourceId) continue;
          const display = cleanDisplayName(ch.name);
          dynamic.push({
            id: `live-${ch.id}`,
            label: display,
            sublabel: `${ch.group || 'Live TV'}${ch.bestResolution ? ` · ${ch.bestResolution}` : ''}${ch.epgNow ? ` · Now: ${ch.epgNow.title}` : ''}`,
            group: 'Live TV',
            keywords: display.toLowerCase(),
            icon: Play,
            run: () =>
              onPreview({
                kind: 'live',
                id: String(ch.bestSourceId),
                channelId: ch.id,
                title: display,
                subtitle: `${ch.group || 'Live TV'}${ch.bestResolution ? ` · ${ch.bestResolution}` : ''}`,
                logo: ch.logo || null,
                mirrors: ch.streams,
                epgNow: ch.epgNow || null,
                epgNext: ch.epgNext || null
              })
          });
        }
        for (const e of epgRes.items || []) {
          const chName = cleanDisplayName(e.channelName);
          dynamic.push({
            id: `epg-${e.channelId}-${e.startMs}`,
            label: e.title,
            sublabel: `${e.isLive ? 'ON NOW · ' : ''}${chName}${e.resolution ? ` · ${e.resolution}` : ''}`,
            group: e.isLive ? 'On TV Now' : 'TV Guide',
            keywords: `${e.title} ${chName}`.toLowerCase(),
            icon: CalendarClock,
            run: () =>
              onPreview({
                kind: 'live',
                id: String(e.bestSourceId),
                channelId: e.channelId,
                title: chName,
                subtitle: `${e.title}${e.resolution ? ` · ${e.resolution}` : ''}`,
                logo: e.logo,
                epgNow: e.isLive ? { title: e.title, startMs: e.startMs, endMs: e.endMs } : null
              })
          });
        }
        for (const m of movieRes.items || []) {
          dynamic.push({
            id: `vod-${m.id}`,
            label: m.name,
            sublabel: `${m.group}${m.year ? ` · ${m.year}` : ''}`,
            group: 'Movies',
            keywords: m.name.toLowerCase(),
            icon: Film,
            run: () =>
              onPreview({
                kind: 'movie',
                id: m.id,
                title: m.name,
                subtitle: m.group,
                logo: m.poster
              })
          });
        }
        for (const s of seriesRes.items || []) {
          dynamic.push({
            id: `series-${s.id}`,
            label: s.name,
            sublabel: `${s.group}${s.year ? ` · ${s.year}` : ''} · Open in TV Shows`,
            group: 'TV Shows',
            keywords: s.name.toLowerCase(),
            icon: Tv,
            run: () => (onOpenSeries ? onOpenSeries(s) : onNavigate('vod'))
          });
        }
        setLiveResults(dynamic);
      } catch {
        if (!cancelled) setLiveResults([]);
      }
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query, onPreview, onNavigate, onOpenSeries]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    const staticHits = items.filter(
      (it) => it.label.toLowerCase().includes(q) || it.keywords.includes(q) || it.group.toLowerCase().includes(q)
    );
    return [...staticHits, ...liveResults];
  }, [items, liveResults, query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setLiveResults([]);
      setSelected(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  // Clamp selected index whenever filtered results shrink
  useEffect(() => {
    setSelected((s) => (filtered.length === 0 ? 0 : Math.min(s, filtered.length - 1)));
  }, [filtered.length]);

  // Keep the keyboard-selected row visible while arrowing through a long result list
  useEffect(() => {
    if (!open) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-palette-index="${selected}"]`);
    row?.scrollIntoView({ block: 'nearest' });
  }, [open, selected, filtered.length]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[data-modal-id="confirm"],[data-modal-id="token"]')) return;
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelected((s) => Math.min(Math.max(0, filtered.length - 1), s + 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelected((s) => Math.max(0, s - 1));
      } else if (e.key === 'Enter' && filtered[selected]) {
        e.preventDefault();
        filtered[selected].run();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, filtered, selected, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center bg-black/80 backdrop-blur-sm pt-[11vh] px-4"
      data-modal-layer="top"
      data-modal-id="palette"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Command Palette"
    >
      <div
        className="oled-card w-full max-w-xl rounded-2xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-white/[0.08] px-4 py-3">
          <Search className="w-4 h-4 text-sky-400 shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelected(0);
            }}
            placeholder="Search channels, live TV shows, movies, EPG, or commands…"
            className="w-full bg-transparent text-sm text-zinc-100 placeholder-zinc-500 outline-none"
          />
          <kbd className="rounded border border-white/[0.1] bg-black px-1.5 py-0.5 text-[10px] font-mono text-zinc-500">
            ESC
          </kbd>
        </div>

        <div ref={listRef} className="max-h-88 overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-500">No matching commands, channels, or movies</div>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              const active = idx === selected;
              return (
                <button
                  key={item.id}
                  data-palette-index={idx}
                  onMouseEnter={() => setSelected(idx)}
                  onClick={() => {
                    item.run();
                    onClose();
                  }}
                  className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs transition cursor-pointer ${
                    active ? 'bg-sky-500/15 text-sky-200' : 'text-zinc-300 hover:bg-white/[0.04]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-sky-400' : 'text-zinc-500'}`} />
                    <span className="min-w-0">
                      <span className="truncate font-medium block">{item.label}</span>
                      {item.sublabel && <span className="text-[10px] text-zinc-500 truncate block">{item.sublabel}</span>}
                    </span>
                  </span>
                  <span className="text-[10px] uppercase tracking-wider text-zinc-500 shrink-0 ml-2">
                    {item.group}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
