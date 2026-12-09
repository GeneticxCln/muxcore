import { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, History, KeyRound, Sliders, X } from 'lucide-react';
import type { StatusResponse, TabId, TelemetryChartsResponse, VodItem } from './types';
import {
  apiFetch,
  copyToClipboard,
  getBootstrapMeta,
  getCustomServerBase,
  getStoredToken,
  setCustomServerBase,
  setStoredToken,
  useLiveEvents
} from './lib/api';
import { useUiPreferences } from './lib/preferences';
import { Sidebar } from './components/Sidebar';
import { Topbar } from './components/Topbar';
import { CommandPalette, type PaletteAction } from './components/CommandPalette';
import { HlsPreviewModal, type PreviewTarget } from './components/HlsPreviewModal';
import { ShortcutsModal } from './components/ShortcutsModal';
import { ConfirmDialogHost, confirmAction } from './components/ConfirmModal';
import { ToastStack, type ToastItem } from './components/ToastStack';
import { OverviewView } from './views/OverviewView';
import { AnalyticsView } from './views/AnalyticsView';
import { LiveTvView } from './views/LiveTvView';
import { GuideView } from './views/GuideView';
import { VodView } from './views/VodView';
import { SourcesView } from './views/SourcesView';
import { PortalsView } from './views/PortalsView';
import { DocsToolsView } from './views/DocsToolsView';
import { ScansView } from './views/ScansView';
import { ServicesView } from './views/ServicesView';
import { ClientsView } from './views/ClientsView';
import { SettingsView } from './views/SettingsView';

const VALID_TABS = new Set<TabId>([
  'overview',
  'analytics',
  'livetv',
  'guide',
  'vod',
  'sources',
  'portals',
  'docs',
  'scans',
  'services',
  'clients',
  'settings'
]);

function readHashTab(): TabId {
  const raw = window.location.hash.replace(/^#/, '').toLowerCase() as TabId;
  return VALID_TABS.has(raw) ? raw : 'overview';
}

export function App() {
  const [activeTab, setActiveTab] = useState<TabId>(readHashTab);
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [charts, setCharts] = useState<TelemetryChartsResponse | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(
    () => localStorage.getItem('doc_iptv_sidebar_collapsed') === '1'
  );
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null);
  const [previewMinimized, setPreviewMinimized] = useState(false);
  const [pendingVodSeries, setPendingVodSeries] = useState<VodItem | null>(null);
  useUiPreferences();
  const [sourceFilter, setSourceFilter] = useState<{ stage?: string; activeOnly?: boolean; errorFilter?: string } | undefined>();
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [tokenModalOpen, setTokenModalOpen] = useState(false);
  const [tokenInput, setTokenInput] = useState(getStoredToken);
  const [serverBaseInput, setServerBaseInput] = useState(getCustomServerBase);
  const [tokenVersion, setTokenVersion] = useState(0);

  const { tick, connected } = useLiveEvents(tokenVersion);
  const closePreview = useCallback(() => {
    setPreviewTarget(null);
    setPreviewMinimized(false);
  }, []);
  const prevRunningRef = useRef<boolean>(false);
  const toastHoverRef = useRef<boolean>(false);
  const toastTimersRef = useRef<Map<number, number>>(new Map());
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const dismissToast = useCallback((id: number) => {
    const t = toastTimersRef.current.get(id);
    if (t) {
      window.clearTimeout(t);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((x) => x.id !== id));
  }, []);

  const toast = useCallback((msg: string, level: 'ok' | 'warn' | 'bad' | 'info' = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev.slice(-4), { id, msg, level }]);
    const scheduleRemove = () => {
      const handle = window.setTimeout(() => {
        if (toastHoverRef.current) {
          scheduleRemove();
        } else {
          toastTimersRef.current.delete(id);
          setToasts((prev) => prev.filter((t) => t.id !== id));
        }
      }, 4500);
      toastTimersRef.current.set(id, handle);
    };
    scheduleRemove();
  }, []);

  // Reset stuck hover flag whenever the stack empties (onMouseLeave never fires on unmount)
  useEffect(() => {
    if (toasts.length === 0) toastHoverRef.current = false;
  }, [toasts.length]);

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      for (const h of timers.values()) window.clearTimeout(h);
      timers.clear();
    };
  }, []);

  const navigate = useCallback((tab: TabId) => {
    setActiveTab(tab);
    if (window.location.hash !== `#${tab}`) {
      window.history.replaceState(null, '', `#${tab}`);
    }
    scrollContainerRef.current?.scrollTo({ top: 0 });
  }, []);

  useEffect(() => {
    const onHash = () => setActiveTab(readHashTab());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    // Which dialog is currently on top (palette / shortcuts / confirm / token / mobile nav / snapshot)
    const topLayerId = () =>
      document.querySelector('[data-modal-layer="top"]')?.getAttribute('data-modal-id') || null;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        // Toggle from the page or the palette itself, but never stack the palette over another dialog
        const layer = topLayerId();
        if (layer && layer !== 'palette') return;
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target as HTMLElement)?.isContentEditable) {
        return;
      }
      const layer = topLayerId();
      // While a dialog is up, `?` may only toggle the shortcuts overlay itself
      if (layer && !(e.key === '?' && !e.ctrlKey && !e.metaKey && layer === 'shortcuts')) return;
      if (e.key === '?' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
      } else if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setPaletteOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const fetchGlobal = useCallback(async () => {
    try {
      const [s, c] = await Promise.all([
        apiFetch<StatusResponse>('/api/status'),
        apiFetch<TelemetryChartsResponse>('/api/telemetry/charts')
      ]);
      setStatus(s);
      setCharts(c);
    } catch (err) {
      const e = err as Error & { status?: number };
      if (e.status === 401) {
        setTokenModalOpen(true);
      } else {
        toast(e.message, 'bad');
      }
    }
  }, [toast]);

  useEffect(() => {
    fetchGlobal();
  }, [fetchGlobal]);

  // Report the compiled Tauri desktop binary version to the backend updater on startup so
  // sidebar/topbar update badges notice when the desktop shell is older than the latest release.
  useEffect(() => {
    const tauri = (window as unknown as { __TAURI__?: { core?: { invoke?: (cmd: string) => Promise<unknown> } } }).__TAURI__;
    if (typeof tauri?.core?.invoke !== 'function') return;
    tauri.core
      .invoke('get_desktop_version')
      .then((v) => {
        if (typeof v === 'string' && v.trim()) {
          apiFetch(`/api/updater/status?desktopVersion=${encodeURIComponent(v.trim())}`).catch(() => {});
        }
      })
      .catch(() => {});
  }, [tokenVersion]);

  useEffect(() => {
    if (!tokenModalOpen) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[data-modal-id="confirm"]')) {
        setTokenModalOpen(false);
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [tokenModalOpen]);

  // Keep live KPIs, VOD counts & scan progress updated from SSE tick; re-fetch full charts when a scan finishes
  useEffect(() => {
    if (!tick) return;
    setStatus((prev) =>
      prev
        ? {
            ...prev,
            counts: tick.counts,
            progress: tick.progress,
            health: tick.health ?? prev.health,
            vod: tick.vod ? { ...prev.vod, ...tick.vod } : prev.vod,
            surfacing: tick.vod
              ? {
                  ...prev.surfacing,
                  liveChannels: tick.counts.active_channels,
                  liveStreams: tick.counts.active_sources,
                  // tick.vod.movies/series include adult titles; /api/status surfacing excludes them
                  movies: Math.max(0, tick.vod.movies - (tick.vod.adultMovies || 0)),
                  series: Math.max(0, tick.vod.series - (tick.vod.adultSeries || 0)),
                  nsfwMovies: tick.vod.adultMovies,
                  nsfwSeries: tick.vod.adultSeries,
                  totalItems: (tick.counts.active_channels || 0) + tick.vod.movies + tick.vod.series
                }
              : prev.surfacing
          }
        : prev
    );
    const nowRunning = Boolean(tick.progress?.running);
    if (prevRunningRef.current && !nowRunning) {
      fetchGlobal();
    }
    prevRunningRef.current = nowRunning;
  }, [tick, fetchGlobal]);

  const triggerScan = useCallback(
    async (mode: 'new' | 'smart' | 'deep') => {
      try {
        await apiFetch('/api/refresh', {
          method: 'POST',
          json: {
            onlyNew: mode === 'new',
            includeRecentlyDead: mode === 'deep'
          }
        });
        toast(`Started ${mode} scan`, 'ok');
      } catch (err) {
        toast((err as Error).message, 'bad');
      }
    },
    [toast]
  );

  const abortScan = useCallback(async () => {
    try {
      await apiFetch('/api/scan/abort', { method: 'POST' });
      toast('Abort requested for active scan', 'warn');
    } catch (err) {
      toast((err as Error).message, 'bad');
    }
  }, [toast]);

  const pauseScan = useCallback(async () => {
    try {
      await apiFetch('/api/scan/pause', { method: 'POST' });
      toast('Paused verification scan', 'info');
    } catch (err) {
      toast((err as Error).message, 'bad');
    }
  }, [toast]);

  const resumeScan = useCallback(async () => {
    try {
      await apiFetch('/api/scan/resume', { method: 'POST' });
      toast('Resumed verification scan', 'ok');
    } catch (err) {
      toast((err as Error).message, 'bad');
    }
  }, [toast]);

  const handlePaletteAction = useCallback(
    async (action: PaletteAction) => {
      if (action === 'scan_new') return triggerScan('new');
      if (action === 'scan_smart') return triggerScan('smart');
      if (action === 'scan_deep') return triggerScan('deep');
      if (action === 'scan_abort') return abortScan();
      if (action === 'copy_manifest') {
        await copyToClipboard(getBootstrapMeta().manifestHttp);
        toast('Copied Local Stremio Manifest URL', 'ok');
        return;
      }
      if (action === 'vod_refresh') {
        try {
          await apiFetch('/api/vod/import', { method: 'POST', json: { refresh: true } });
          toast('Started incremental VOD refresh', 'ok');
          navigate('portals');
        } catch (err) {
          toast((err as Error).message, 'bad');
        }
        return;
      }
      if (action === 'vod_reload') {
        try {
          await apiFetch('/api/vod/reload', { method: 'POST' });
          toast('Hot-reloaded VOD SQLite cache', 'ok');
          fetchGlobal();
        } catch (err) {
          toast((err as Error).message, 'bad');
        }
        return;
      }
      if (action === 'epg_refresh') {
        try {
          const res = await apiFetch<{
            alreadyRunning?: boolean;
            results?: Array<{ name?: string; ok?: boolean; count?: number; error?: string }>;
          }>('/api/epg/refresh', { method: 'POST' });
          if (res.alreadyRunning) {
            toast('XMLTV feed refresh is already running', 'info');
            return;
          }
          const results = res.results || [];
          const failed = results.filter((r) => r.ok === false);
          const n = results.reduce((acc, r) => acc + (r.count || 0), 0);
          if (failed.length > 0 && failed.length === results.length) {
            toast(`XMLTV refresh failed: ${failed[0].error || 'all feeds failed'}`, 'bad');
          } else if (failed.length > 0) {
            toast(`XMLTV refreshed (${n.toLocaleString()} programs, ${failed.length} feed(s) failed)`, 'warn');
          } else {
            toast(`XMLTV feeds refreshed (${n.toLocaleString()} programs)`, 'ok');
          }
        } catch (err) {
          toast((err as Error).message, 'bad');
        }
        return;
      }
      if (action === 'prune_dead') {
        const ok = await confirmAction({
          title: 'Prune Orphaned Dead Sources?',
          message: 'Removes inactive URLs that are no longer present in doc/ from SQLite.',
          confirmLabel: 'Prune Now',
          tone: 'danger'
        });
        if (!ok) return;
        try {
          const res = await apiFetch<{ deletedSources: number }>('/api/sources/prune-dead', { method: 'POST' });
          toast(`Pruned ${res.deletedSources} orphaned inactive rows`, 'ok');
          fetchGlobal();
        } catch (err) {
          toast((err as Error).message, 'bad');
        }
        return;
      }
      if (action === 'health_run') {
        try {
          const res = await apiFetch<{ ok?: boolean; error?: string; health?: { overall?: string } | null }>(
            '/api/health/run',
            { method: 'POST' }
          );
          if (res.ok === false) {
            toast(res.error || 'Health check reported errors', 'warn');
          } else {
            toast(`Health check finished (${res.health?.overall || 'ok'})`, res.health?.overall === 'down' ? 'warn' : 'ok');
          }
          fetchGlobal();
        } catch (err) {
          toast((err as Error).message, 'bad');
        }
      }
    },
    [triggerScan, abortScan, toast, navigate, fetchGlobal]
  );

  const handleInsightAction = useCallback(
    async (action: NonNullable<StatusResponse['insights'][number]['action']>) => {
      if (action.type === 'deep_scan') {
        triggerScan('deep');
      } else if (action.type === 'tab') {
        const map: Record<string, TabId> = {
          tools: 'services',
          providers: 'scans',
          sources: 'sources',
          vod: 'vod'
        };
        navigate(map[action.tab || ''] || 'overview');
      } else if (action.type === 'filter_sources') {
        setSourceFilter({ stage: action.stage, activeOnly: action.activeOnly });
        navigate('sources');
      } else if (action.type === 'prune_dead') {
        const ok = await confirmAction({
          title: 'Prune Orphaned Dead Sources?',
          message: 'Removes inactive URLs that are no longer present in doc/ from SQLite.',
          confirmLabel: 'Prune Now',
          tone: 'danger'
        });
        if (!ok) return;
        try {
          const res = await apiFetch<{ deletedSources: number }>('/api/sources/prune-dead', { method: 'POST' });
          toast(`Pruned ${res.deletedSources} orphaned inactive rows`, 'ok');
          fetchGlobal();
        } catch (err) {
          toast((err as Error).message, 'bad');
        }
      } else if (action.type === 'reload_vod') {
        try {
          await apiFetch('/api/vod/reload', { method: 'POST' });
          toast('Reloaded VOD catalog', 'ok');
          fetchGlobal();
        } catch (err) {
          toast((err as Error).message, 'bad');
        }
      }
    },
    [triggerScan, navigate, toast, fetchGlobal]
  );

  const handleErrorClick = useCallback(
    (errorText: string) => {
      setSourceFilter({ errorFilter: errorText });
      navigate('sources');
    },
    [navigate]
  );

  const handleOpenSeries = useCallback(
    (series: VodItem) => {
      setPendingVodSeries(series);
      navigate('vod');
    },
    [navigate]
  );

  const saveToken = (e: React.FormEvent) => {
    e.preventDefault();
    setStoredToken(tokenInput);
    setCustomServerBase(serverBaseInput);
    setTokenVersion((v) => v + 1);
    setTokenModalOpen(false);
    toast('Saved connection & authentication settings', 'ok');
    fetchGlobal();
  };

  const toggleSidebarCollapse = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem('doc_iptv_sidebar_collapsed', next ? '1' : '0');
      return next;
    });
  }, []);

  return (
    <div className="h-screen overflow-hidden flex bg-black text-zinc-100">
      <Sidebar
        activeTab={activeTab}
        onSelect={navigate}
        status={status}
        updater={tick?.updater || null}
        sseConnected={connected}
        collapsed={sidebarCollapsed}
        onToggleCollapse={toggleSidebarCollapse}
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
        onToast={toast}
      />

      <div className="flex-1 flex flex-col min-w-0 h-screen overflow-hidden">
        <Topbar
          activeTab={activeTab}
          progress={tick?.progress || status?.progress || null}
          updater={tick?.updater || null}
          onNavigate={navigate}
          onOpenMobile={() => setMobileOpen(true)}
          onOpenPalette={() => setPaletteOpen(true)}
          onOpenShortcuts={() => setShortcutsOpen(true)}
          onOpenTokenModal={() => setTokenModalOpen(true)}
          onTriggerScan={triggerScan}
          onPauseScan={pauseScan}
          onResumeScan={resumeScan}
          onAbortScan={abortScan}
        />

        <div ref={scrollContainerRef} data-main-scroll className="flex-1 overflow-y-auto overflow-x-hidden">
          <main key={`${activeTab}-${tokenVersion}`} className="p-4 lg:p-6 max-w-[1680px] w-full mx-auto animate-view-enter">
          {(activeTab === 'sources' || activeTab === 'docs' || activeTab === 'scans') && (
            <div className="mb-4 flex flex-wrap items-center gap-1.5 rounded-xl border border-white/[0.07] bg-[#06070b] p-1.5">
              {(
                [
                  { id: 'sources' as TabId, label: 'Sources & Probe Lab', icon: Sliders },
                  { id: 'docs' as TabId, label: 'Doc Cleaner & Files', icon: FileText },
                  { id: 'scans' as TabId, label: 'Scans & Expansion', icon: History }
                ]
              ).map((sub) => {
                const SubIcon = sub.icon;
                const active = activeTab === sub.id;
                return (
                  <button
                    key={sub.id}
                    onClick={() => navigate(sub.id)}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                      active ? 'accent-bg text-black' : 'text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100'
                    }`}
                  >
                    <SubIcon className="w-3.5 h-3.5" />
                    {sub.label}
                  </button>
                );
              })}
            </div>
          )}

          {activeTab === 'overview' && (
            <OverviewView
              status={status}
              charts={charts}
              relay={tick?.relay || null}
              onNavigate={navigate}
              onPreview={setPreviewTarget}
              onInsightAction={handleInsightAction}
              onErrorClick={handleErrorClick}
              onToast={toast}
            />
          )}
          {activeTab === 'analytics' && <AnalyticsView charts={charts} onErrorClick={handleErrorClick} />}
          {activeTab === 'livetv' && <LiveTvView onPreview={setPreviewTarget} onToast={toast} />}
          {activeTab === 'guide' && <GuideView onPreview={setPreviewTarget} onToast={toast} />}
          {activeTab === 'vod' && (
            <VodView
              status={status}
              initialSeries={pendingVodSeries}
              onClearInitialSeries={() => setPendingVodSeries(null)}
              onPreview={setPreviewTarget}
              onToast={toast}
            />
          )}
          {activeTab === 'sources' && (
            <SourcesView
              initialFilter={sourceFilter}
              onClearInitialFilter={() => setSourceFilter(undefined)}
              onPreview={setPreviewTarget}
              onToast={toast}
            />
          )}
          {activeTab === 'portals' && (
            <PortalsView sseTick={tick} onToast={toast} onRefreshGlobal={fetchGlobal} />
          )}
          {activeTab === 'docs' && (
            <DocsToolsView sseTick={tick} onToast={toast} onRefreshGlobal={fetchGlobal} />
          )}
          {activeTab === 'scans' && <ScansView status={status} onToast={toast} />}
          {activeTab === 'services' && (
            <ServicesView activity={status?.activity || []} onToast={toast} onRefreshGlobal={fetchGlobal} />
          )}
          {activeTab === 'clients' && <ClientsView status={status} onToast={toast} />}
          {activeTab === 'settings' && (
            <SettingsView sseTick={tick} onToast={toast} onRefreshGlobal={fetchGlobal} />
          )}
          </main>
        </div>
      </div>

      {/* Modals */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onNavigate={navigate}
        onAction={handlePaletteAction}
        onPreview={setPreviewTarget}
        onOpenSeries={handleOpenSeries}
      />
      <HlsPreviewModal
        target={previewTarget}
        onSelectTarget={setPreviewTarget}
        onMinimizedChange={setPreviewMinimized}
        onClose={closePreview}
        onToast={toast}
      />
      <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <ConfirmDialogHost />

      {tokenModalOpen && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
          data-modal-layer="top"
          data-modal-id="token"
          onClick={() => setTokenModalOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Connection and Admin Token Settings"
        >
          <form
            onSubmit={saveToken}
            onClick={(e) => e.stopPropagation()}
            className="oled-card w-full max-w-md rounded-2xl p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-sky-400" />
                <h3 className="text-sm font-semibold text-zinc-100">Connection &amp; Admin Token</h3>
              </div>
              <button type="button" onClick={() => setTokenModalOpen(false)} className="text-zinc-400 hover:text-zinc-100 cursor-pointer" aria-label="Close">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1">ADMIN_TOKEN (optional on localhost)</label>
                <input
                  type="password"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="Enter ADMIN_TOKEN…"
                  className="w-full rounded-lg border border-white/[0.1] bg-black px-3 py-2 text-xs font-mono text-zinc-100 outline-none focus:border-sky-500/60"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1">Custom Backend Server URL (optional)</label>
                <input
                  type="url"
                  value={serverBaseInput}
                  onChange={(e) => setServerBaseInput(e.target.value)}
                  placeholder="Default: current origin / http://127.0.0.1:7000"
                  className="w-full rounded-lg border border-white/[0.1] bg-black px-3 py-2 text-xs font-mono text-zinc-100 placeholder-zinc-600 outline-none focus:border-sky-500/60"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setTokenModalOpen(false)}
                className="rounded-lg border border-white/[0.1] bg-black px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/[0.06] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-sky-500 px-4 py-1.5 text-xs font-semibold text-black hover:bg-sky-400 cursor-pointer"
              >
                Save
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Toasts */}
      <ToastStack
        toasts={toasts}
        onDismiss={dismissToast}
        dockOffset={Boolean(previewTarget && previewMinimized)}
        onHoverChange={(h) => {
          toastHoverRef.current = h;
        }}
      />
    </div>
  );
}
export default App;
