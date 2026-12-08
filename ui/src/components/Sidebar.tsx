import {
  Activity,
  ArrowUpCircle,
  BarChart3,
  CalendarClock,
  Copy,
  FileText,
  Film,
  Globe,
  History,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Radio,
  Server,
  Settings,
  Sliders,
  Tv,
  X,
  Zap
} from 'lucide-react';
import type { StatusResponse, TabId, UpdaterTick } from '../types';
import { copyToClipboard, fmtNum, getBootstrapMeta } from '../lib/api';

interface SidebarProps {
  activeTab: TabId;
  onSelect: (tab: TabId) => void;
  status: StatusResponse | null;
  updater: UpdaterTick | null;
  sseConnected: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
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
  updater,
  sseConnected,
  collapsed,
  onToggleCollapse,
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
  const versionLabel = updater?.currentVersion ? `v${updater.currentVersion}` : 'v2.3.0';
  const hasUpdate = Boolean(updater?.updateAvailable);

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
        { id: 'guide', label: 'TV Guide (EPG)', icon: CalendarClock },
        {
          id: 'vod',
          label: 'Movies & Shows',
          icon: Film,
          badge: vodTotal > 999 ? `${Math.round(vodTotal / 1000)}k` : fmtNum(vodTotal),
          badgeTone: 'sky'
        }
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
        {
          id: 'settings',
          label: 'Settings Studio',
          icon: Settings,
          badge: hasUpdate ? 'UPD' : undefined,
          badgeTone: 'sky'
        }
      ]
    }
  ];

  const badgeClass = (tone?: string) => {
    switch (tone) {
      case 'emerald':
        return 'bg-emerald-500/12 text-emerald-300 border-emerald-500/25';
      case 'sky':
        return 'bg-sky-500/12 text-sky-300 border-sky-500/25';
      case 'amber':
        return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
      default:
        return 'bg-white/[0.04] text-zinc-400 border-white/[0.08]';
    }
  };

  const handleCopy = async (text: string, label: string) => {
    await copyToClipboard(text);
    onToast(`Copied ${label}`, 'ok');
  };

  const renderContent = (isSlim: boolean) => (
    <aside
      className={`flex h-full flex-col border-r border-white/[0.06] bg-[#040507] select-none transition-[width] duration-200 ${
        isSlim ? 'w-[72px]' : 'w-64'
      }`}
    >
      {/* Brand header */}
      <div className={`flex items-center justify-between border-b border-white/[0.06] py-3.5 ${isSlim ? 'px-3 justify-center' : 'px-4'}`}>
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-sky-400 via-cyan-400 to-emerald-400 text-black font-black text-xs shadow-lg shadow-sky-500/20">
            IP
            <span
              className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-[#040507] ${
                sseConnected ? 'bg-emerald-400' : 'bg-amber-400'
              }`}
            />
          </div>
          {!isSlim && (
            <div className="min-w-0">
              <div className="truncate text-sm font-bold tracking-tight text-zinc-100">{meta.addonName}</div>
              <div className="flex items-center gap-1.5 text-[10px] font-mono text-zinc-500">
                <span className={sseConnected ? 'text-emerald-400/90' : 'text-amber-400'}>
                  {sseConnected ? 'LIVE' : 'SYNC'}
                </span>
                <span>·</span>
                <span>{versionLabel}</span>
              </div>
            </div>
          )}
        </div>

        {!isSlim && (
          <div className="flex items-center gap-1">
            <button
              onClick={onToggleCollapse}
              className="hidden lg:inline-flex rounded-lg p-1.5 text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-200 transition cursor-pointer"
              title="Collapse sidebar"
              aria-label="Collapse sidebar"
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
            <button
              onClick={onCloseMobile}
              className="lg:hidden rounded-lg p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 cursor-pointer"
              aria-label="Close navigation"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      {isSlim && (
        <div className="flex justify-center pt-2">
          <button
            onClick={onToggleCollapse}
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-200 transition cursor-pointer"
            title="Expand sidebar"
            aria-label="Expand sidebar"
          >
            <PanelLeftOpen className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Update callout pill inside sidebar when new release detected */}
      {hasUpdate && !isSlim && (
        <div className="px-3 pt-3">
          <button
            onClick={() => {
              onSelect('settings');
              onCloseMobile();
            }}
            className="flex w-full items-center justify-between gap-2 rounded-lg border border-sky-400/35 bg-gradient-to-r from-sky-500/15 to-emerald-500/10 px-3 py-2 text-left text-xs text-sky-200 hover:from-sky-500/25 hover:to-emerald-500/20 transition cursor-pointer"
          >
            <span className="flex items-center gap-2 min-w-0">
              <ArrowUpCircle className="w-4 h-4 text-sky-400 shrink-0 animate-pulse" />
              <span className="truncate font-semibold">Update v{updater?.latestVersion}</span>
            </span>
            <span className="text-[10px] font-mono text-emerald-300 shrink-0">Install</span>
          </button>
        </div>
      )}

      {/* Navigation */}
      <nav className={`flex-1 overflow-y-auto py-3 space-y-5 ${isSlim ? 'px-2' : 'px-3'}`}>
        {groups.map((g) => (
          <div key={g.label}>
            {!isSlim && (
              <div className="px-2.5 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-600">
                {g.label}
              </div>
            )}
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
                    title={isSlim ? item.label : undefined}
                    className={`relative flex w-full items-center rounded-lg text-xs font-medium transition cursor-pointer ${
                      isSlim ? 'justify-center p-2.5' : 'justify-between px-2.5 py-2'
                    } ${
                      active
                        ? 'bg-gradient-to-r from-sky-500/15 via-sky-500/8 to-transparent text-sky-200 border border-sky-500/25'
                        : 'text-zinc-400 border border-transparent hover:bg-white/[0.04] hover:text-zinc-100'
                    }`}
                  >
                    {active && (
                      <span className="absolute left-0 top-1.5 bottom-1.5 w-[2.5px] rounded-r-full bg-sky-400" />
                    )}
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-sky-400' : 'text-zinc-500'}`} />
                      {!isSlim && <span className="truncate">{item.label}</span>}
                    </span>
                    {!isSlim && item.badge !== undefined && (
                      <span
                        className={`ml-2 shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-mono tabular-nums leading-none ${badgeClass(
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
      {!isSlim && (
        <div className="border-t border-white/[0.06] p-3 space-y-2 bg-[#020204]">
          <div className="flex items-center justify-between text-[10px] text-zinc-500 uppercase tracking-wider px-1">
            <span className="flex items-center gap-1.5">
              <Radio className="w-3 h-3 text-emerald-400" />
              Quick Endpoints
            </span>
            <span className="font-mono text-zinc-600">
              :{(() => {
                try {
                  return new URL(meta.serverBase).port || '7000';
                } catch {
                  return '7000';
                }
              })()}
            </span>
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
              className="flex items-center justify-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.02] px-2 py-1.5 text-[11px] font-medium text-zinc-300 hover:bg-white/[0.06] transition cursor-pointer"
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
      )}
    </aside>
  );

  return (
    <>
      <div className="hidden lg:block shrink-0 h-screen sticky top-0">{renderContent(collapsed)}</div>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div className="fixed inset-0 bg-black/80 backdrop-blur-xs" onClick={onCloseMobile} />
          <div className="relative z-50 h-full">{renderContent(false)}</div>
        </div>
      )}
    </>
  );
}

export function MobileMenuButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="lg:hidden rounded-lg border border-white/[0.08] bg-white/[0.03] p-2 text-zinc-300 hover:bg-white/[0.08] cursor-pointer"
      aria-label="Open menu"
    >
      <Menu className="w-4 h-4" />
    </button>
  );
}
