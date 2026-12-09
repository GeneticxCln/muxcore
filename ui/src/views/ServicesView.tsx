import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Copy,
  KeyRound,
  Play,
  Radio,
  RefreshCw,
  RotateCw,
  Search,
  Server,
  Square,
  Terminal,
  XCircle
} from 'lucide-react';
import type { ActivityEntry, HealthCheck, HealthReport, SystemdServiceInfo, TunnelInfo } from '../types';
import { apiFetch, copyToClipboard, fmtBytes, fmtRelativeTime } from '../lib/api';
import { confirmAction } from '../components/ConfirmModal';

interface ServicesViewProps {
  activity: ActivityEntry[];
  onToast: (msg: string, level?: 'ok' | 'warn' | 'bad' | 'info') => void;
  onRefreshGlobal?: () => void;
}

interface ServicesPayload {
  services: SystemdServiceInfo[];
  health: HealthReport | null;
  tunnel: TunnelInfo | null;
}

function formatHealthDetail(c: HealthCheck): string {
  if (c.detail) return c.detail;
  const parts: string[] = [];
  if (c.statusCode) parts.push(`HTTP ${c.statusCode}`);
  if (c.latencyMs != null) parts.push(`${c.latencyMs}ms`);
  if (c.error) parts.push(c.error);
  return parts.join(' · ');
}

export function ServicesView({ activity, onToast, onRefreshGlobal }: ServicesViewProps) {
  const [data, setData] = useState<ServicesPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyUnit, setBusyUnit] = useState<string | null>(null);
  const [healthBusy, setHealthBusy] = useState(false);
  const [tunnelSetupBusy, setTunnelSetupBusy] = useState(false);
  const [selectedUnit, setSelectedUnit] = useState('stremio-doc-addon.service');
  const [logLines, setLogLines] = useState<string[]>([]);
  const [logCount, setLogCount] = useState<number>(100);
  const [logFilter, setLogFilter] = useState('');
  const [liveTail, setLiveTail] = useState(false);
  const [logsLoading, setLogsLoading] = useState(false);
  const logsReqIdRef = useRef(0);
  const logPreRef = useRef<HTMLPreElement | null>(null);
  const actionTimerRef = useRef<number | null>(null);
  const selectedUnitRef = useRef(selectedUnit);
  const logCountRef = useRef(logCount);
  selectedUnitRef.current = selectedUnit;
  logCountRef.current = logCount;

  useEffect(() => {
    return () => {
      if (actionTimerRef.current !== null) {
        window.clearTimeout(actionTimerRef.current);
        actionTimerRef.current = null;
      }
    };
  }, []);

  const loadServices = useCallback(async () => {
    try {
      const res = await apiFetch<ServicesPayload>('/api/services');
      setData(res);
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  const loadLogs = useCallback(
    async (unit: string, count = logCount) => {
      const reqId = ++logsReqIdRef.current;
      setLogsLoading(true);
      try {
        const res = await apiFetch<{ lines: string[] }>(
          `/api/services/${encodeURIComponent(unit)}/logs?lines=${count}`
        );
        if (logsReqIdRef.current !== reqId) return;
        setLogLines(res.lines || []);
      } catch (err) {
        if (logsReqIdRef.current !== reqId) return;
        setLogLines([`Error fetching logs: ${(err as Error).message}`]);
      } finally {
        if (logsReqIdRef.current === reqId) setLogsLoading(false);
      }
    },
    [logCount]
  );

  useEffect(() => {
    loadServices();
  }, [loadServices]);

  useEffect(() => {
    loadLogs(selectedUnit, logCount);
  }, [selectedUnit, logCount, loadLogs]);

  useEffect(() => {
    if (!liveTail) return;
    const id = window.setInterval(() => {
      loadLogs(selectedUnit, logCount);
    }, 3000);
    return () => window.clearInterval(id);
  }, [liveTail, selectedUnit, logCount, loadLogs]);

  useEffect(() => {
    if (liveTail && logPreRef.current) {
      logPreRef.current.scrollTop = logPreRef.current.scrollHeight;
    }
  }, [logLines, liveTail]);

  const controlUnit = async (unit: string, action: 'start' | 'stop' | 'restart') => {
    if (unit === 'stremio-doc-addon.service' && (action === 'stop' || action === 'restart')) {
      const ok = await confirmAction({
        title: `${action === 'stop' ? 'Stop' : 'Restart'} Main Addon Server?`,
        message:
          action === 'stop'
            ? 'Stopping stremio-doc-addon.service will disconnect this Control Center UI and all Stremio/Kodi/Plex clients.'
            : 'Restarting stremio-doc-addon.service will briefly interrupt active streams while the server reloads.',
        confirmLabel: action === 'stop' ? 'Stop Server' : 'Restart Server',
        tone: action === 'stop' ? 'danger' : 'warn'
      });
      if (!ok) return;
    }
    setBusyUnit(`${unit}:${action}`);
    try {
      await apiFetch(`/api/services/${encodeURIComponent(unit)}/${action}`, { method: 'POST' });
      onToast(`Issued ${action} on ${unit}`, 'ok');
      if (actionTimerRef.current !== null) window.clearTimeout(actionTimerRef.current);
      actionTimerRef.current = window.setTimeout(() => {
        actionTimerRef.current = null;
        loadServices();
        onRefreshGlobal?.();
        if (unit === selectedUnitRef.current) loadLogs(unit, logCountRef.current);
      }, unit === 'stremio-doc-addon.service' ? 1800 : 500);
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setBusyUnit(null);
    }
  };

  const runHealth = async () => {
    setHealthBusy(true);
    try {
      const res = await apiFetch<{ ok?: boolean; error?: string; health: HealthReport | null }>(
        '/api/health/run',
        { method: 'POST' }
      );
      if (res.ok === false) {
        onToast(res.error || `Health check reported ${res.health?.overall || 'error'}`, 'warn');
      } else {
        onToast(`Health check completed (${res.health?.overall || 'done'})`, res.health?.overall === 'ok' ? 'ok' : 'warn');
      }
      loadServices();
      onRefreshGlobal?.();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setHealthBusy(false);
    }
  };

  const setupTunnelPrereqs = async () => {
    setTunnelSetupBusy(true);
    try {
      const res = await apiFetch<{ createdSecret: boolean; createdKey: boolean }>('/api/tunnel/setup', {
        method: 'POST'
      });
      onToast(
        `Tunnel keys ready (${res.createdSecret ? 'new secret' : 'existing secret'}, ${res.createdKey ? 'new ed25519 key' : 'existing key'}). You can now start proxy & tunnel.`,
        'ok'
      );
      loadServices();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setTunnelSetupBusy(false);
    }
  };

  const filteredLogLines = useMemo(() => {
    const q = logFilter.trim().toLowerCase();
    if (!q) return logLines;
    return logLines.filter((l) => l.toLowerCase().includes(q));
  }, [logLines, logFilter]);

  const stateBadge = (st: string) => {
    if (st === 'active') return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
    if (st === 'activating' || st === 'reloading') return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
    return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
  };

  return (
    <div className="space-y-5">
      {/* Systemd Services Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
        {loading
          ? Array.from({ length: 5 }).map((_, i) => <div key={i} className="oled-card h-32 rounded-xl animate-pulse" />)
          : (data?.services || []).map((svc) => (
              <div
                key={svc.unit}
                className={`oled-card rounded-xl p-4 transition ${
                  selectedUnit === svc.unit ? '!border-sky-500/45' : ''
                }`}
              >
                <div className="flex items-start justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Server className="w-4 h-4 text-sky-400 shrink-0" />
                    <span className="font-mono text-xs font-semibold text-zinc-100 truncate">{svc.unit}</span>
                  </div>
                  <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-mono ${stateBadge(svc.activeState)}`}>
                    {svc.activeState}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono text-zinc-500 mb-3">
                  <span>sub: {svc.subState}</span>
                  {svc.pid ? <span>PID: {svc.pid}</span> : null}
                  {svc.memoryBytes ? <span>RAM: {fmtBytes(svc.memoryBytes)}</span> : null}
                  {svc.nextElapse && svc.nextElapse !== 'n/a' && svc.nextElapse !== 'infinity' && (
                    <span className="text-sky-400/80 truncate" title={svc.nextElapse}>
                      next: {svc.nextElapse}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    onClick={() => controlUnit(svc.unit, 'restart')}
                    disabled={busyUnit !== null}
                    className="inline-flex items-center gap-1 rounded-md bg-sky-500/15 border border-sky-500/35 px-2.5 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25 cursor-pointer"
                  >
                    <RotateCw className="w-3 h-3" /> Restart
                  </button>
                  <button
                    onClick={() => controlUnit(svc.unit, 'start')}
                    disabled={busyUnit !== null}
                    className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-black px-2 py-1 text-[11px] text-emerald-300 hover:bg-white/[0.06] cursor-pointer"
                  >
                    <Play className="w-3 h-3" /> Start
                  </button>
                  <button
                    onClick={() => controlUnit(svc.unit, 'stop')}
                    disabled={busyUnit !== null}
                    className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-black px-2 py-1 text-[11px] text-rose-300 hover:bg-white/[0.06] cursor-pointer"
                  >
                    <Square className="w-3 h-3" /> Stop
                  </button>
                  <button
                    onClick={() => setSelectedUnit(svc.unit)}
                    className="ml-auto rounded-md border border-white/[0.08] bg-black px-2.5 py-1 text-[11px] text-zinc-300 hover:text-sky-300 cursor-pointer"
                  >
                    Logs
                  </button>
                </div>
              </div>
            ))}
      </div>

      {/* Health Checks + Public Tunnel */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <section className="xl:col-span-7 oled-card rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-emerald-400" />
              <h2 className="text-sm font-semibold text-zinc-100">System Health Checks</h2>
            </div>
            <button
              onClick={runHealth}
              disabled={healthBusy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-black hover:bg-emerald-400 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${healthBusy ? 'animate-spin' : ''}`} />
              Run Health Check
            </button>
          </div>
          {(data?.health?.checks || []).length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-500">
              No health snapshot yet — click "Run Health Check" above.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {(data?.health?.checks || []).map((c, idx) => {
                const detail = formatHealthDetail(c);
                return (
                  <div
                    key={idx}
                    className="flex items-start gap-2.5 rounded-lg border border-white/[0.06] bg-black/60 p-3 text-xs"
                  >
                    {c.ok ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    ) : (
                      <XCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0">
                      <div className="font-semibold text-zinc-200">{c.name}</div>
                      {detail && (
                        <div className={`text-[11px] font-mono truncate ${c.ok ? 'text-zinc-500' : 'text-rose-300'}`} title={detail}>
                          {detail}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="xl:col-span-5 oled-card rounded-xl p-4 space-y-3">
          <h2 className="text-sm font-semibold text-zinc-100">Public HTTPS Tunnel</h2>
          {data?.tunnel ? (
            <div className="space-y-3">
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/8 p-3">
                <div className="text-[11px] font-mono text-emerald-400 mb-1">ACTIVE HOST</div>
                <div className="text-sm font-mono font-semibold text-zinc-100">{data.tunnel.host}</div>
                <div className="text-[11px] font-mono text-zinc-400 mt-1 truncate">{data.tunnel.maskedUrl}</div>
              </div>
              <button
                onClick={async () => {
                  await copyToClipboard(data.tunnel!.manifestUrl);
                  onToast('Copied Public HTTPS Manifest URL', 'ok');
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-semibold text-black hover:bg-sky-400 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" /> Copy Full Public Manifest URL
              </button>
            </div>
          ) : (
            <div className="rounded-lg border border-white/[0.06] bg-black/60 p-4 space-y-3 text-xs text-zinc-400">
              <p>
                No active public tunnel URL detected. Generate your local SSH tunnel key &amp; secret below, then start{' '}
                <code className="text-zinc-200">stremio-doc-proxy</code> and{' '}
                <code className="text-zinc-200">stremio-doc-tunnel</code>.
              </p>
              <button
                onClick={setupTunnelPrereqs}
                disabled={tunnelSetupBusy}
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-300 hover:bg-sky-500/25 disabled:opacity-50 cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5" />
                {tunnelSetupBusy ? 'Generating Keys…' : 'Bootstrap Tunnel Secret & SSH Key'}
              </button>
            </div>
          )}
        </section>
      </div>

      {/* Live Journalctl Viewer */}
      <section className="oled-card rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-200">
            <Terminal className="w-4 h-4 text-sky-400" />
            <span>journalctl — {selectedUnit}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3 h-3 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                value={logFilter}
                onChange={(e) => setLogFilter(e.target.value)}
                placeholder="Filter logs…"
                className="w-36 rounded-lg border border-white/[0.08] bg-black pl-7 pr-2 py-1 text-xs text-zinc-200 placeholder-zinc-600 outline-none focus:border-sky-500/60"
              />
            </div>
            <select
              value={logCount}
              onChange={(e) => setLogCount(Number(e.target.value))}
              className="rounded-lg border border-white/[0.08] bg-black px-2 py-1 text-xs font-mono text-zinc-300 outline-none"
              aria-label="Log line count"
            >
              <option value={50}>50 lines</option>
              <option value={100}>100 lines</option>
              <option value={250}>250 lines</option>
            </select>
            <button
              onClick={() => setLiveTail((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold transition cursor-pointer ${
                liveTail
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-white/[0.08] bg-black text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Radio className={`w-3 h-3 ${liveTail ? 'animate-pulse' : ''}`} />
              {liveTail ? 'Live Tail: ON' : 'Live Tail'}
            </button>
            <button
              onClick={async () => {
                await copyToClipboard(filteredLogLines.join('\n'));
                onToast(`Copied ${filteredLogLines.length} log line(s)`, 'ok');
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-black px-2.5 py-1 text-xs text-zinc-300 hover:bg-white/[0.06] cursor-pointer"
            >
              <Copy className="w-3 h-3" /> Copy
            </button>
            <button
              onClick={() => loadLogs(selectedUnit, logCount)}
              disabled={logsLoading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-black px-2.5 py-1 text-xs text-zinc-300 hover:bg-white/[0.06] cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${logsLoading ? 'animate-spin' : ''}`} /> Refresh
            </button>
          </div>
        </div>
        <pre
          ref={logPreRef}
          className="max-h-72 overflow-y-auto rounded-lg border border-white/[0.06] bg-black p-3 font-mono text-[11px] leading-relaxed text-zinc-300 whitespace-pre-wrap"
        >
          {filteredLogLines.length ? filteredLogLines.join('\n') : 'No matching journal lines available.'}
        </pre>
      </section>

      {/* Activity Feed */}
      <section className="oled-card rounded-xl p-4">
        <h2 className="text-sm font-semibold text-zinc-100 mb-3">Persistent Control Center Activity Log</h2>
        <div className="space-y-1 max-h-56 overflow-y-auto pr-1">
          {activity.length === 0 ? (
            <div className="py-6 text-center text-xs text-zinc-500">No activity recorded yet.</div>
          ) : (
            activity.map((a, i) => (
              <div key={a.id ?? i} className="flex items-center justify-between gap-3 text-xs py-1.5 border-b border-white/[0.05]">
                <span className="text-zinc-300">{a.message}</span>
                <span className="font-mono text-[10px] text-zinc-500 shrink-0">{fmtRelativeTime(a.at)}</span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
