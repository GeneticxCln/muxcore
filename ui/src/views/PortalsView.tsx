import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, Download, Globe, Plus, RefreshCw, Square, Terminal, Trash2 } from 'lucide-react';
import type { PortalEntry, SseTickPayload } from '../types';
import { apiFetch, fmtNum } from '../lib/api';
import { confirmAction } from '../components/ConfirmModal';

interface PortalsViewProps {
  sseTick: SseTickPayload | null;
  onToast: (msg: string, level?: 'ok' | 'warn' | 'bad' | 'info') => void;
  onRefreshGlobal: () => void;
}

interface PortalsPayload {
  portals: PortalEntry[];
  job: {
    running: boolean;
    mode: string | null;
    startedAt: string | null;
    finishedAt: string | null;
    exitCode: number | null;
    logs: string[];
  };
}

export function PortalsView({ sseTick, onToast, onRefreshGlobal }: PortalsViewProps) {
  const [data, setData] = useState<PortalsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [newUrl, setNewUrl] = useState('');
  const [probeFirst, setProbeFirst] = useState(true);
  const [adding, setAdding] = useState(false);
  const [probingPortalId, setProbingPortalId] = useState<string | null>(null);

  const prevRunningRef = useRef<boolean>(false);
  const logEndRef = useRef<HTMLPreElement | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<PortalsPayload>('/api/portals');
      setData(res);
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    load();
  }, [load]);

  // Auto-refresh portal list when SSE reports VOD import log changes or completion
  const sseJobRunning = Boolean(sseTick?.vodImportJob?.running);
  const sseLastTailLine = sseTick?.vodImportJob?.tail?.[sseTick.vodImportJob.tail.length - 1] ?? '';
  useEffect(() => {
    if (sseTick?.vodImportJob) {
      load();
    }
    if (prevRunningRef.current && !sseJobRunning) {
      onRefreshGlobal();
    }
    prevRunningRef.current = sseJobRunning;
  }, [sseJobRunning, sseLastTailLine, load, onRefreshGlobal]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUrl.trim()) return;
    setAdding(true);
    try {
      const res = await apiFetch<{ portal: { host: string }; account?: { status?: string; max_connections?: string } }>(
        '/api/portals',
        { method: 'POST', json: { url: newUrl.trim(), probe: probeFirst } }
      );
      onToast(
        `Added portal ${res.portal.host}${res.account?.status ? ` (${res.account.status})` : ''}`,
        'ok'
      );
      setNewUrl('');
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setAdding(false);
    }
  };

  const handleDelete = async (p: PortalEntry) => {
    const ok = await confirmAction({
      title: 'Remove Xtream VOD Portal?',
      message: `Remove "${p.host}" from data/portals.txt? Existing cached titles stay until the next import.`,
      confirmLabel: 'Remove Portal',
      tone: 'danger'
    });
    if (!ok) return;
    try {
      await apiFetch(`/api/portals/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
      onToast(`Removed portal ${p.host}`, 'warn');
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  };

  const handleProbePortal = async (p: PortalEntry) => {
    setProbingPortalId(p.id);
    try {
      const res = await apiFetch<{
        host: string;
        latencyMs: number;
        account?: { status?: string; active_cons?: string; max_connections?: string };
      }>(`/api/portals/${encodeURIComponent(p.id)}/probe`, { method: 'POST' });
      onToast(
        `${res.host}: ${res.account?.status || 'Active'} (${res.latencyMs}ms · ${res.account?.active_cons ?? '?'}/${res.account?.max_connections ?? '?'} cons)`,
        'ok'
      );
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setProbingPortalId(null);
    }
  };

  const abortImport = async () => {
    try {
      await apiFetch('/api/vod/import/abort', { method: 'POST' });
      onToast('Abort requested for active VOD import', 'warn');
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  };

  const triggerImport = async (refresh: boolean) => {
    try {
      await apiFetch('/api/vod/import', { method: 'POST', json: { refresh } });
      onToast(`Started VOD ${refresh ? 'incremental refresh' : 'full import'}`, 'ok');
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  };

  const reloadCache = async () => {
    try {
      const res = await apiFetch<{ counts?: { movies: number; series: number } }>('/api/vod/reload', { method: 'POST' });
      onToast(`Hot-reloaded VOD SQLite cache (${fmtNum(res.counts?.movies)} movies, ${fmtNum(res.counts?.series)} shows)`, 'ok');
      onRefreshGlobal();
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  };

  const job = data?.job;
  const running = Boolean(job?.running || sseTick?.vodImportJob?.running);
  const logs = job?.logs?.length ? job.logs : sseTick?.vodImportJob?.tail || [];

  const lastLogLine = logs[logs.length - 1] ?? '';
  useEffect(() => {
    if (logEndRef.current) {
      logEndRef.current.scrollTop = logEndRef.current.scrollHeight;
    }
  }, [logs.length, lastLogLine]);

  return (
    <div className="space-y-5">
      {/* Top Action Bar */}
      <div className="oled-card flex flex-wrap items-center justify-between gap-3 rounded-xl p-4">
        <div>
          <h2 className="text-sm font-semibold text-zinc-100">Xtream VOD Import & Cache Control</h2>
          <p className="text-xs text-zinc-500">
            Benchmarks portal speeds, fetches Movies + Series catalogs, and rebuilds SQLite FTS5 index automatically
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => triggerImport(true)}
            disabled={running}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-semibold text-black hover:bg-sky-400 disabled:opacity-50 transition cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${running ? 'animate-spin' : ''}`} />
            Incremental Refresh
          </button>
          <button
            onClick={() => triggerImport(false)}
            disabled={running}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-black px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-900 disabled:opacity-50 transition cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Full Import
          </button>
          {running && (
            <button
              onClick={abortImport}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-500/25 transition cursor-pointer"
            >
              <Square className="w-3.5 h-3.5" />
              Abort Import
            </button>
          )}
          <button
            onClick={reloadCache}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/12 px-3 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20 transition cursor-pointer"
          >
            Hot-Reload Cache
          </button>
        </div>
      </div>

      {/* Add Portal Form */}
      <form onSubmit={handleAdd} className="oled-card rounded-xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Add Xtream VOD Portal</h3>
          <label className="flex items-center gap-2 text-xs text-zinc-400 cursor-pointer">
            <input
              type="checkbox"
              checked={probeFirst}
              onChange={(e) => setProbeFirst(e.target.checked)}
              className="accent-sky-500"
            />
            Probe Xtream account before saving
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          <input
            value={newUrl}
            onChange={(e) => setNewUrl(e.target.value)}
            placeholder="http://host:port/get.php?username=USER&password=PASS&type=m3u_plus"
            className="flex-1 min-w-[260px] rounded-lg border border-zinc-800 bg-black px-3 py-2 text-xs font-mono text-zinc-100 placeholder-zinc-600 focus:border-sky-500/60 outline-none"
          />
          <button
            type="submit"
            disabled={adding || !newUrl.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-black hover:bg-emerald-400 disabled:opacity-50 transition cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            {adding ? 'Probing…' : 'Add Portal'}
          </button>
        </div>
      </form>

      {/* Portal List */}
      <div className="oled-card rounded-xl overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-zinc-900 text-[11px] uppercase tracking-wider text-zinc-500">
              <th className="px-4 py-3">Host & Masked Endpoint</th>
              <th className="px-3 py-3">Throughput</th>
              <th className="px-3 py-3">Connections</th>
              <th className="px-3 py-3">Status / Expiry</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.05]">
            {loading ? (
              <tr>
                <td colSpan={5} className="px-4 py-10 text-center text-zinc-500">
                  Loading configured portals…
                </td>
              </tr>
            ) : (data?.portals || []).length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-10 text-center text-zinc-500">
                  No portals configured in data/portals.txt yet
                </td>
              </tr>
            ) : (
              (data?.portals || []).map((p) => (
                <tr key={p.id} className="hover:bg-zinc-950/60">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2 font-semibold text-zinc-100">
                      <Globe className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                      <span>{p.host}</span>
                      {p.inCache && (
                        <span className="rounded bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 text-[10px] font-mono text-emerald-300">
                          INDEXED
                        </span>
                      )}
                    </div>
                    <div className="font-mono text-[10px] text-zinc-500 mt-0.5 truncate max-w-[420px]">
                      {p.maskedUrl}
                    </div>
                  </td>
                  <td className="px-3 py-3 font-mono whitespace-nowrap">
                    {p.kbPerSec ? (
                      <span className={p.kbPerSec >= 1000 ? 'text-emerald-400' : 'text-sky-300'}>
                        {fmtNum(p.kbPerSec)} KB/s
                      </span>
                    ) : (
                      <span className="text-zinc-600">—</span>
                    )}
                  </td>
                  <td className="px-3 py-3 font-mono text-zinc-300 whitespace-nowrap">
                    {p.maxConnections !== null ? `${p.activeCons ?? 0} / ${p.maxConnections}` : '—'}
                  </td>
                  <td className="px-3 py-3 whitespace-nowrap">
                    <span className="text-zinc-300">{p.status || 'Not probed'}</span>
                    {p.expDate && <div className="text-[10px] font-mono text-zinc-500">Exp: {p.expDate}</div>}
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        onClick={() => handleProbePortal(p)}
                        disabled={probingPortalId === p.id}
                        className="inline-flex items-center gap-1 rounded-md border border-sky-500/35 bg-sky-500/12 px-2 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/20 disabled:opacity-50 transition cursor-pointer"
                        title="Test portal health & account info"
                      >
                        <Activity className={`w-3 h-3 ${probingPortalId === p.id ? 'animate-pulse' : ''}`} />
                        Test
                      </button>
                      <button
                        onClick={() => handleDelete(p)}
                        className="rounded-md border border-white/[0.08] bg-black p-1.5 text-zinc-400 hover:border-rose-500/40 hover:text-rose-400 transition cursor-pointer"
                        title="Remove portal from data/portals.txt"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Live Import Log Stream */}
      {(running || logs.length > 0) && (
        <section className="oled-card rounded-xl p-4">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-zinc-200">
              <Terminal className="w-4 h-4 text-sky-400" />
              <span>VOD Import Console</span>
              {running && (
                <span className="rounded-full bg-amber-500/15 border border-amber-500/35 px-2 py-0.5 text-[10px] font-mono text-amber-300 animate-pulse">
                  RUNNING ({job?.mode || sseTick?.vodImportJob?.mode})
                </span>
              )}
              {!running && job?.exitCode !== null && job?.exitCode !== undefined && (
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-mono ${
                    job.exitCode === 0
                      ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                      : 'bg-rose-500/15 border-rose-500/35 text-rose-300'
                  }`}
                >
                  EXIT {job.exitCode}
                </span>
              )}
            </div>
          </div>
          <pre
            ref={logEndRef}
            className="max-h-64 overflow-y-auto rounded-lg bg-black border border-white/[0.06] p-3 font-mono text-[11px] leading-relaxed text-zinc-300 whitespace-pre-wrap"
          >
            {logs.join('\n')}
          </pre>
        </section>
      )}
    </div>
  );
}
