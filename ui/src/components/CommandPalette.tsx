import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  Film,
  FileText,
  Globe,
  RefreshCw,
  Search,
  Server,
  Settings,
  Sliders,
  Tv,
  Zap
} from 'lucide-react';
import type { TabId } from '../types';

interface CommandItem {
  id: string;
  label: string;
  group: string;
  keywords: string;
  icon: typeof Tv;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (tab: TabId) => void;
  onAction: (action: 'scan_new' | 'scan_smart' | 'scan_deep' | 'vod_refresh' | 'health_run') => void;
}

export function CommandPalette({ open, onClose, onNavigate, onAction }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const items = useMemo<CommandItem[]>(
    () => [
      { id: 'nav-overview', label: 'Go to Overview & Live Topology', group: 'Navigate', keywords: 'home dashboard topology kpi', icon: Activity, run: () => onNavigate('overview') },
      { id: 'nav-analytics', label: 'Go to Analytics & ECharts Diagrams', group: 'Navigate', keywords: 'charts sankey funnel graphs metrics', icon: BarChart3, run: () => onNavigate('analytics') },
      { id: 'nav-livetv', label: 'Go to Live TV Channels & EPG', group: 'Navigate', keywords: 'tv channels epg stream mpv vlc', icon: Tv, run: () => onNavigate('livetv') },
      { id: 'nav-guide', label: 'Go to TV Guide & XMLTV EPG', group: 'Navigate', keywords: 'guide xmltv schedule epg timeline', icon: Activity, run: () => onNavigate('guide') },
      { id: 'nav-vod', label: 'Go to Movies & TV Shows (VOD)', group: 'Navigate', keywords: 'movies series shows cinema fts5', icon: Film, run: () => onNavigate('vod') },
      { id: 'nav-sources', label: 'Go to Sources & Probe Lab', group: 'Navigate', keywords: 'probe debug errors urls', icon: Sliders, run: () => onNavigate('sources') },
      { id: 'nav-portals', label: 'Go to VOD Portals Manager', group: 'Navigate', keywords: 'xtream portals import refresh speed', icon: Globe, run: () => onNavigate('portals') },
      { id: 'nav-docs', label: 'Go to Doc Cleaner & File Manager', group: 'Navigate', keywords: 'upload m3u working files doc', icon: FileText, run: () => onNavigate('docs') },
      { id: 'nav-scans', label: 'Go to Scans & Expansion Diagnostics', group: 'Navigate', keywords: 'history expansion playlists', icon: RefreshCw, run: () => onNavigate('scans') },
      { id: 'nav-services', label: 'Go to Systemd Services, Tunnel & Logs', group: 'Navigate', keywords: 'systemd journalctl restart tunnel health', icon: Server, run: () => onNavigate('services') },
      { id: 'nav-clients', label: 'Go to Clients Hub (Stremio / Kodi / IPTVnator)', group: 'Navigate', keywords: 'stremio kodi zip iptvnator xtream', icon: Zap, run: () => onNavigate('clients') },
      { id: 'nav-settings', label: 'Go to Runtime Settings Studio', group: 'Navigate', keywords: 'config quality relay concurrency', icon: Settings, run: () => onNavigate('settings') },
      { id: 'act-scan-new', label: 'Trigger Fast Scan (New URLs Only)', group: 'Quick Actions', keywords: 'scan fast new incremental', icon: Zap, run: () => onAction('scan_new') },
      { id: 'act-scan-smart', label: 'Trigger Smart Scan (Skip Recently Dead)', group: 'Quick Actions', keywords: 'scan smart verify', icon: RefreshCw, run: () => onAction('scan_smart') },
      { id: 'act-scan-deep', label: 'Trigger Deep Re-scan (All Sources)', group: 'Quick Actions', keywords: 'scan deep full all', icon: RefreshCw, run: () => onAction('scan_deep') },
      { id: 'act-vod-refresh', label: 'Start Incremental VOD Refresh', group: 'Quick Actions', keywords: 'vod import refresh movies series', icon: Film, run: () => onAction('vod_refresh') },
      { id: 'act-health', label: 'Run On-Demand Health Check', group: 'Quick Actions', keywords: 'health check service status', icon: Activity, run: () => onAction('health_run') }
    ],
    [onNavigate, onAction]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (it) => it.label.toLowerCase().includes(q) || it.keywords.includes(q) || it.group.toLowerCase().includes(q)
    );
  }, [items, query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelected(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelected((s) => Math.min(filtered.length - 1, s + 1));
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
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/80 backdrop-blur-sm pt-[12vh] px-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-xl border border-zinc-800 bg-[#090a0d] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-zinc-800/80 px-4 py-3">
          <Search className="w-4 h-4 text-sky-400 shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelected(0);
            }}
            placeholder="Jump to view or trigger an action…"
            className="w-full bg-transparent text-sm text-zinc-100 placeholder-zinc-500 outline-none"
          />
          <kbd className="rounded border border-zinc-800 bg-zinc-950 px-1.5 py-0.5 text-[10px] font-mono text-zinc-500">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-500">No matching commands</div>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              const active = idx === selected;
              return (
                <button
                  key={item.id}
                  onMouseEnter={() => setSelected(idx)}
                  onClick={() => {
                    item.run();
                    onClose();
                  }}
                  className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs transition cursor-pointer ${
                    active ? 'bg-sky-500/15 text-sky-200' : 'text-zinc-300 hover:bg-zinc-900'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-sky-400' : 'text-zinc-500'}`} />
                    <span className="truncate font-medium">{item.label}</span>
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
