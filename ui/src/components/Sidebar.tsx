import {
  Activity,
  BarChart3,
  Copy,
  FileText,
  Film,
  Globe,
  History,
  Menu,
  Radio,
  Server,
  Settings,
  Sliders,
  Tv,
  X,
  Zap
} from 'lucide-react';
import type { StatusResponse, TabId } from '../types';
import { copyToClipboard, fmtNum, getBootstrapMeta } from '../lib/api';

interface SidebarProps {
  activeTab: TabId;
  onSelect: (tab: TabId) => void;
  status: StatusResponse | null;
  sseConnected: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onToast: (msg: string, level?: 'ok' | 'warn' | 'bad' | 'info') => void;
}

interface NavGroup {
  label: string;
  items: Array<{
    id: TabId;
    label: string;
    icon: typeof Tv;
    badge?: string;
    badgeTone?: 'sky' | 'emerald' | 'zinc' | 'amber';
  }>;
}

export function Sidebar({
  activeTab,
  onSelect,
  status,
  sseConnected,
  mobileOpen,
  onCloseMobile,
  onToast
}: SidebarProps) {
  const meta = getBootstrapMeta();
  const liveCh = status?.counts?.active_channels ?? 0;
  const vodTotal = (status?.vod?.movies ?? 0) + (status?.vod?.series ?? 0);
  const portalsCount = status?.vod?.portals ?? 0;
  const sourcesTotal = status?.counts?.total_sources ?? 0;
  const healthOverall = status?.health?.overall;

  const groups: NavGroup[] = [
    {
      label: 'Monitor',
      items: [
        { id: 'overview', label: 'Overview', icon: Activity },
        { id: 'analytics', label: 'Analytics & Diagrams', icon: BarChart3 }
      ]
    },
    {
      label: 'Catalogs',
      items: [
        { id: 'livetv', label: 'Live TV', icon: Tv, badge: fmtNum(liveCh), badgeTone: 'emerald' },
        { id: 'vod', label: 'Movies & Shows', icon: Film, badge: vodTotal > 999 ? `${Math.round(vodTotal / 1000)}k` : fmtNum(vodTotal), badgeTone: 'sky' }
      ]
    },
    {
      label: 'Operations',
      items: [
        { id: 'sources', label: 'Sources & Probe Lab', icon: Sliders, badge: fmtNum(sourcesTotal), badgeTone: 'zinc' },
        { id: 'portals', label: 'VOD Portals', icon: Globe, badge: String(portalsCount), badgeTone: 'sky' },
        { id: 'docs', label: 'Doc Cleaner & Files', icon: FileText },
        { id: 'scans', label: 'Scans & Expansion', icon: History }
      ]
    },
    {
      label: 'System',
      items: [
        {
          id: 'services',
          label: 'Services & Logs',
          icon: Server,
          badge: healthOverall === 'down' ? 'DOWN' : healthOverall === 'ok' ? 'OK' : undefined,
          badgeTone: healthOverall === 'down' ? 'amber' : 'emerald'
        },
        { id: 'clients', label: 'Clients Hub', icon: Zap },
        { id: 'settings', label: 'Settings Studio', icon: Settings }
      ]
    }
  ];

  const badgeClass = (tone?: string) => {
    switch (tone) {
      case 'emerald':
        return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
      case 'sky':
        return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
      case 'amber':
        return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
      default:
        return 'bg-zinc-900 text-zinc-400 border-zinc-800';
    }
  };

  const handleCopy = async (text: string, label: string) => {
    await copyToClipboard(text);
    onToast(`Copied ${label}`, 'ok');
  };

  const content = (
    <aside className="flex h-full w-64 flex-col border-r border-zinc-900 bg-[#050507] select-none">
      {/* Brand header */}
      <div className="flex items-center justify-between border-b border-zinc-900 px-4 py-4">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-sky-500 to-emerald-500 text-black font-black text-xs shadow-lg shadow-sky-500/20">
            IP
          </div>
          <div className="min-w-0">
            <div className="truncate text-sm font-bold tracking-tight text-zinc-100">
              {meta.addonName}
            </div>
            <div className="flex items-center gap-1.5 text-[10px] font-mono text-zinc-400">
              <span
                className={`inline-block h-1.5 w-1.5 rounded-full ${
                  sseConnected ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'
                }`}
              />
              <span>{sseConnected ? 'LIVE SSE · v2.0.0' : 'RECONNECTING'}</span>
            </div>
          </div>
        </div>
        <button
          onClick={onCloseMobile}
          className="lg:hidden rounded-lg p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 cursor-pointer"
          aria-label="Close navigation"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-5">
        {groups.map((g) => (
          <div key={g.label}>
            <div className="px-2.5 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-500">
              {g.label}
            </div>
            <div className="space-y-0.5">
              {g.items.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => {
                      onSelect(item.id);
                      onCloseMobile();
                    }}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs font-medium transition cursor-pointer ${
                      active
                        ? 'bg-sky-500/12 text-sky-300 border border-sky-500/25 shadow-sm'
                        : 'text-zinc-400 border border-transparent hover:bg-zinc-900/70 hover:text-zinc-100'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-sky-400' : 'text-zinc-500'}`} />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.badge !== undefined && (
                      <span
                        className={`ml-2 shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-mono leading-none ${badgeClass(
                          item.badgeTone
                        )}`}
                      >
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* Pinned Stremio & Tunnel quick footer */}
      <div className="border-t border-zinc-900 p-3 space-y-2 bg-[#030305]">
        <div className="flex items-center justify-between text-[10px] text-zinc-500 uppercase tracking-wider px-1">
          <span className="flex items-center gap-1">
            <Radio className="w-3 h-3 text-emerald-400" />
            Quick Endpoints
          </span>
          <span className="font-mono text-zinc-600">:7000</span>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <a
            href={meta.manifestStremio}
            className="flex items-center justify-center gap-1 rounded-lg bg-sky-500/15 border border-sky-500/30 px-2 py-1.5 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25 transition"
          >
            Install Stremio
          </a>
          <button
            onClick={() => handleCopy(meta.manifestHttp, 'Local Manifest URL')}
            className="flex items-center justify-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-1.5 text-[11px] font-medium text-zinc-300 hover:bg-zinc-900 transition cursor-pointer"
          >
            <Copy className="w-3 h-3" />
            Manifest
          </button>
        </div>
        {status?.tunnel?.manifestUrl && (
          <button
            onClick={() => handleCopy(status.tunnel!.manifestUrl, 'Public HTTPS Tunnel URL')}
            className="flex w-full items-center justify-between rounded-lg border border-emerald-500/25 bg-emerald-500/8 px-2.5 py-1.5 text-[10px] text-emerald-300 hover:bg-emerald-500/15 transition cursor-pointer"
            title={status.tunnel.maskedUrl}
          >
            <span className="truncate font-mono">HTTPS: {status.tunnel.host}</span>
            <Copy className="w-3 h-3 shrink-0 ml-1.5" />
          </button>
        )}
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden lg:block shrink-0 h-screen sticky top-0">{content}</div>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div className="fixed inset-0 bg-black/80" onClick={onCloseMobile} />
          <div className="relative z-50 h-full">{content}</div>
        </div>
      )}
    </>
  );
}

export function MobileMenuButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="lg:hidden rounded-lg border border-zinc-800 bg-zinc-950 p-2 text-zinc-300 hover:bg-zinc-900 cursor-pointer"
      aria-label="Open menu"
    >
      <Menu className="w-4 h-4" />
    </button>
  );
}
