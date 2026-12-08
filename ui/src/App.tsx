import { useCallback, useEffect, useRef, useState } from 'react';
import { KeyRound, X } from 'lucide-react';
import type { StatusResponse, TabId, TelemetryChartsResponse } from './types';
import { apiFetch, getStoredToken, setStoredToken, useLiveEvents } from './lib/api';
import { Sidebar } from './components/Sidebar';
import { Topbar } from './components/Topbar';
import { CommandPalette } from './components/CommandPalette';
import { HlsPreviewModal, type PreviewTarget } from './components/HlsPreviewModal';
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

interface ToastItem {
  id: number;
  msg: string;
  level: 'ok' | 'warn' | 'bad' | 'info';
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
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null);
  const [sourceFilter, setSourceFilter] = useState<{ stage?: string; activeOnly?: boolean; errorFilter?: string } | undefined>();
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [tokenModalOpen, setTokenModalOpen] = useState(false);
  const [tokenInput, setTokenInput] = useState(getStoredToken);
  const [tokenVersion, setTokenVersion] = useState(0);

  const { tick, connected } = useLiveEvents(tokenVersion);
  const closePreview = useCallback(() => setPreviewTarget(null), []);
  const prevRunningRef = useRef<boolean>(false);

  const toast = useCallback((msg: string, level: 'ok' | 'warn' | 'bad' | 'info' = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev.slice(-3), { id, msg, level }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const navigate = useCallback((tab: TabId) => {
    setActiveTab(tab);
    if (window.location.hash !== `#${tab}`) {
      window.history.replaceState(null, '', `#${tab}`);
    }
  }, []);

  useEffect(() => {
    const onHash = () => setActiveTab(readHashTab());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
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

  // Keep live KPIs & scan progress updated from SSE tick; re-fetch full charts when a scan finishes
  useEffect(() => {
    if (!tick) return;
    setStatus((prev) =>
      prev
        ? {
            ...prev,
            counts: tick.counts,
            progress: tick.progress,
            health: tick.health ?? prev.health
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

  const handlePaletteAction = useCallback(
    async (action: 'scan_new' | 'scan_smart' | 'scan_deep' | 'vod_refresh' | 'health_run') => {
      if (action === 'scan_new') return triggerScan('new');
      if (action === 'scan_smart') return triggerScan('smart');
      if (action === 'scan_deep') return triggerScan('deep');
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
      if (action === 'health_run') {
        try {
          await apiFetch('/api/health/run', { method: 'POST' });
          toast('Health check finished', 'ok');
          fetchGlobal();
        } catch (err) {
          toast((err as Error).message, 'bad');
        }
      }
    },
    [triggerScan, toast, navigate, fetchGlobal]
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

  const saveToken = (e: React.FormEvent) => {
    e.preventDefault();
    setStoredToken(tokenInput);
    setTokenVersion((v) => v + 1);
    setTokenModalOpen(false);
    toast('Saved ADMIN_TOKEN', 'ok');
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
    <div className="min-h-screen flex bg-black text-zinc-100 overflow-x-hidden">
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

      <div className="flex-1 flex flex-col min-w-0">
        <Topbar
          activeTab={activeTab}
          progress={tick?.progress || status?.progress || null}
          updater={tick?.updater || null}
          onNavigate={navigate}
          onOpenMobile={() => setMobileOpen(true)}
          onOpenPalette={() => setPaletteOpen(true)}
          onOpenTokenModal={() => setTokenModalOpen(true)}
          onTriggerScan={triggerScan}
          onAbortScan={abortScan}
        />

        <main key={activeTab} className="flex-1 p-4 lg:p-6 max-w-[1680px] w-full mx-auto animate-view-enter">
          {activeTab === 'overview' && (
            <OverviewView
              status={status}
              charts={charts}
              relay={tick?.relay || null}
              onNavigate={navigate}
              onInsightAction={handleInsightAction}
              onErrorClick={handleErrorClick}
              onToast={toast}
            />
          )}
          {activeTab === 'analytics' && <AnalyticsView charts={charts} onErrorClick={handleErrorClick} />}
          {activeTab === 'livetv' && <LiveTvView onPreview={setPreviewTarget} onToast={toast} />}
          {activeTab === 'guide' && <GuideView onPreview={setPreviewTarget} onToast={toast} />}
          {activeTab === 'vod' && <VodView onPreview={setPreviewTarget} onToast={toast} />}
          {activeTab === 'sources' && (
            <SourcesView
              initialFilter={sourceFilter}
              onClearInitialFilter={() => setSourceFilter(undefined)}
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
          {activeTab === 'services' && <ServicesView activity={status?.activity || []} onToast={toast} />}
          {activeTab === 'clients' && <ClientsView status={status} onToast={toast} />}
          {activeTab === 'settings' && (
            <SettingsView sseTick={tick} onToast={toast} onRefreshGlobal={fetchGlobal} />
          )}
        </main>
      </div>

      {/* Modals */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onNavigate={navigate}
        onAction={handlePaletteAction}
      />
      <HlsPreviewModal target={previewTarget} onClose={closePreview} onToast={toast} />

      {tokenModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={() => setTokenModalOpen(false)}
        >
          <form
            onSubmit={saveToken}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-xl border border-zinc-800 bg-[#090a0d] p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-sky-400" />
                <h3 className="text-sm font-semibold text-zinc-100">Admin Token Authentication</h3>
              </div>
              <button type="button" onClick={() => setTokenModalOpen(false)} className="text-zinc-400 hover:text-zinc-100 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-zinc-400">
              Leave blank for standard localhost mode. If <code className="text-zinc-200">ADMIN_TOKEN</code> is set in your
              environment, enter it below to authorize API calls.
            </p>
            <input
              type="password"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="Enter ADMIN_TOKEN…"
              className="w-full rounded-lg border border-zinc-800 bg-black px-3 py-2 text-xs font-mono text-zinc-100 outline-none focus:border-sky-500/60"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setTokenModalOpen(false)}
                className="rounded-lg border border-zinc-800 bg-black px-3 py-1.5 text-xs text-zinc-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-sky-500 px-4 py-1.5 text-xs font-semibold text-black hover:bg-sky-400 cursor-pointer"
              >
                Save Token
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Toasts */}
      <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto rounded-lg border px-3.5 py-2.5 text-xs shadow-xl backdrop-blur-md ${
              t.level === 'ok'
                ? 'border-emerald-500/40 bg-emerald-950/90 text-emerald-200'
                : t.level === 'bad'
                  ? 'border-rose-500/40 bg-rose-950/90 text-rose-200'
                  : t.level === 'warn'
                    ? 'border-amber-500/40 bg-amber-950/90 text-amber-200'
                    : 'border-sky-500/40 bg-zinc-950/95 text-sky-200'
            }`}
          >
            {t.msg}
          </div>
        ))}
      </div>
    </div>
  );
}
export default App;
