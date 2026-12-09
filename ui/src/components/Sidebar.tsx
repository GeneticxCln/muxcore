import { useEffect } from 'react';
import {
  Activity,
  ArrowUpCircle,
  BarChart3,
  CalendarClock,
  Copy,
  Film,
  Globe,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  PinOff,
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
import { useUiPreferences } from '../lib/preferences';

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
  const [prefs, updatePrefs] = useUiPreferences();

  // The mobile drawer behaves like a dialog: Escape closes it
  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseMobile();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileOpen, onCloseMobile]);
  const liveCh = status?.counts?.active_channels ?? 0;
  const vodTotal = (status?.vod?.movies ?? 0) + (status?.vod?.series ?? 0);
  const portalsCount = status?.vod?.portals ?? 0;
  const sourcesTotal = status?.counts?.total_sources ?? 0;
  const healthOverall = status?.health?.overall;
  const versionLabel = updater?.currentVersion ? `v${updater.currentVersion}` : 'v2.4.2';
  const hasUpdate = Boolean(updater?.updateAvailable);

  const isPipelineTab = (t: TabId) => t === 'sources' || t === 'docs' || t === 'scans';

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
        { id: 'sources', label: 'Pipeline Studio', icon: Sliders, badge: fmtNum(sourcesTotal), badgeTone: 'zinc' },
        { id: 'portals', label: 'VOD Portals', icon: Globe, badge: String(portalsCount), badgeTone: 'sky' }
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

  const allItems = groups.flatMap((g) => g.items);
  const pinnedItems = prefs.pinnedTabs
    .map((id) => allItems.find((it) => it.id === id))
    .filter((x): x is NavGroup['items'][number] => Boolean(x));

  const togglePin = (id: TabId, e: React.MouseEvent) => {
    e.stopPropagation();
    const exists = prefs.pinnedTabs.includes(id);
    const next = exists ? prefs.pinnedTabs.filter((x) => x !== id) : [...prefs.pinnedTabs, id].slice(0, 6);
    updatePrefs({ pinnedTabs: next });
  };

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
      <nav className={`flex-1 overflow-y-auto py-3 ${isSlim ? 'px-2 space-y-2' : 'px-3 space-y-4'}`}>
        {pinnedItems.length > 0 && (
          <div>
            {!isSlim && (
              <div className="px-2.5 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] accent-text flex items-center gap-1">
                <Pin className="w-2.5 h-2.5" /> Pinned
              </div>
            )}
            <div className="space-y-0.5">
              {pinnedItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id || (item.id === 'sources' && isPipelineTab(activeTab));
                return (
                  <div
                    key={`pin-${item.id}`}
                    onClick={() => {
                      onSelect(item.id);
                      onCloseMobile();
                    }}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelect(item.id);
                        onCloseMobile();
                      }
                    }}
                    title={isSlim ? item.label : undefined}
                    className={`group relative flex w-full items-center rounded-lg text-xs font-medium transition cursor-pointer ${
                      isSlim ? 'justify-center p-2.5' : 'justify-between px-2.5 py-2'
                    } ${
                      active
                        ? 'accent-soft-bg accent-border border text-zinc-100'
                        : 'text-zinc-300 border border-transparent hover:bg-white/[0.04] hover:text-zinc-100'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Icon className={`w-4 h-4 shrink-0 ${active ? 'accent-text' : 'text-zinc-400'}`} />
                      {!isSlim && <span className="truncate">{item.label}</span>}
                    </span>
                    {!isSlim && (
                      <button
                        type="button"
                        onClick={(e) => togglePin(item.id, e)}
                        className="opacity-0 group-hover:opacity-100 p-0.5 text-zinc-500 hover:text-amber-300 transition cursor-pointer"
                        title="Unpin tab"
                        aria-label={`Unpin ${item.label}`}
                      >
                        <PinOff className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {groups.map((g, gIdx) => {
          // In collapsed rail mode, anchor Settings cleanly at the bottom dock instead of mid-rail
          const visibleGroupItems = isSlim ? g.items.filter((it) => it.id !== 'settings') : g.items;
          if (visibleGroupItems.length === 0) return null;
          return (
          <div key={g.label} className={isSlim && gIdx > 0 ? 'border-t border-white/[0.06] pt-2' : ''}>
            {!isSlim && (
              <div className="px-2.5 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-600">
                {g.label}
              </div>
            )}
            <div className="space-y-0.5">
              {visibleGroupItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id || (item.id === 'sources' && isPipelineTab(activeTab));
                const isPinned = prefs.pinnedTabs.includes(item.id);
                return (
                  <div
                    key={item.id}
                    onClick={() => {
                      onSelect(item.id);
                      onCloseMobile();
                    }}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelect(item.id);
                        onCloseMobile();
                      }
                    }}
                    title={isSlim ? item.label : undefined}
                    className={`group relative flex w-full items-center rounded-lg text-xs font-medium transition cursor-pointer ${
                      isSlim ? 'justify-center p-2.5' : 'justify-between px-2.5 py-2'
                    } ${
                      active
                        ? 'accent-soft-bg accent-border border text-zinc-100'
                        : 'text-zinc-400 border border-transparent hover:bg-white/[0.04] hover:text-zinc-100'
                    }`}
                  >
                    {active && (
                      <span
                        className="absolute left-0 top-1.5 bottom-1.5 w-[2.5px] rounded-r-full"
                        style={{ backgroundColor: 'var(--accent)' }}
                      />
                    )}
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Icon className={`w-4 h-4 shrink-0 ${active ? 'accent-text' : 'text-zinc-500'}`} />
                      {!isSlim && <span className="truncate">{item.label}</span>}
                    </span>
                    {!isSlim && (
                      <span className="flex items-center gap-1 shrink-0 ml-2">
                        <button
                          type="button"
                          onClick={(e) => togglePin(item.id, e)}
                          className={`p-0.5 transition cursor-pointer ${
                            isPinned ? 'text-amber-400 opacity-70 hover:opacity-100' : 'text-zinc-600 opacity-0 group-hover:opacity-100 hover:text-zinc-200'
                          }`}
                          title={isPinned ? 'Unpin from top' : 'Pin tab to top'}
                          aria-label={isPinned ? `Unpin ${item.label}` : `Pin ${item.label}`}
                        >
                          <Pin className="w-3 h-3" />
                        </button>
                        {item.badge !== undefined && (
                          <span
                            className={`rounded-full border px-1.5 py-0.5 text-[10px] font-mono tabular-nums leading-none ${badgeClass(
                              item.badgeTone
                            )}`}
                          >
                            {item.badge}
                          </span>
                        )}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          );
        })}
      </nav>

      {/* Bottom Dock when Collapsed (Settings + Quick Copy anchored cleanly at bottom) */}
      {isSlim && (
        <div className="mt-auto border-t border-white/[0.06] p-2 flex flex-col items-center gap-1.5 bg-[#020204]">
          <button
            onClick={() => handleCopy(meta.manifestHttp, 'Local Manifest URL')}
            className="flex w-full items-center justify-center rounded-lg p-2.5 text-zinc-400 hover:bg-white/[0.05] hover:text-sky-300 transition cursor-pointer"
            title="Copy Local Stremio Manifest URL"
            aria-label="Copy Local Stremio Manifest URL"
          >
            <Copy className="w-4 h-4" />
          </button>
          <button
            onClick={() => {
              onSelect('settings');
              onCloseMobile();
            }}
            title="Settings Studio"
            aria-label="Settings Studio"
            className={`relative flex w-full items-center justify-center rounded-lg p-2.5 transition cursor-pointer ${
              activeTab === 'settings'
                ? 'accent-soft-bg accent-border border accent-text'
                : 'text-zinc-400 border border-transparent hover:bg-white/[0.05] hover:text-zinc-100'
            }`}
          >
            <Settings className="w-4 h-4" />
            {hasUpdate && (
              <span className="absolute top-1.5 right-2 h-2 w-2 rounded-full bg-sky-400 ring-2 ring-[#020204]" />
            )}
          </button>
        </div>
      )}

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
                  const u = new URL(meta.serverBase);
                  return u.port || (u.protocol === 'https:' ? '443' : '80');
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
      <div className="hidden lg:block shrink-0 h-full">{renderContent(collapsed)}</div>
      {mobileOpen && (
        <div className="fixed inset-0 z-[55] flex lg:hidden" data-modal-layer="top" data-modal-id="mobile-nav">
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
