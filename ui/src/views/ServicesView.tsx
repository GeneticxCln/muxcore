import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Copy,
  Play,
  RefreshCw,
  RotateCw,
  Server,
  Square,
  Terminal,
  XCircle
} from 'lucide-react';
import type { ActivityEntry, HealthReport, SystemdServiceInfo, TunnelInfo } from '../types';
import { apiFetch, copyToClipboard, fmtBytes, fmtRelativeTime } from '../lib/api';

interface ServicesViewProps {
  activity: ActivityEntry[];
  onToast: (msg: string, level?: 'ok' | 'warn' | 'bad' | 'info') => void;
}

interface ServicesPayload {
  services: SystemdServiceInfo[];
  health: HealthReport | null;
  tunnel: TunnelInfo | null;
}

export function ServicesView({ activity, onToast }: ServicesViewProps) {
  const [data, setData] = useState<ServicesPayload | null>(null);
  const [busyUnit, setBusyUnit] = useState<string | null>(null);
  const [healthBusy, setHealthBusy] = useState(false);
  const [selectedUnit, setSelectedUnit] = useState('stremio-doc-addon.service');
  const [logLines, setLogLines] = useState<string[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const logsReqIdRef = useRef(0);

  const loadServices = useCallback(async () => {
    try {
      const res = await apiFetch<ServicesPayload>('/api/services');
      setData(res);
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  }, [onToast]);

  const loadLogs = useCallback(
    async (unit: string) => {
      const reqId = ++logsReqIdRef.current;
      setLogsLoading(true);
      try {
        const res = await apiFetch<{ lines: string[] }>(
          `/api/services/${encodeURIComponent(unit)}/logs?lines=100`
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
    []
  );

  useEffect(() => {
    loadServices();
  }, [loadServices]);

  useEffect(() => {
    loadLogs(selectedUnit);
  }, [selectedUnit, loadLogs]);

  const controlUnit = async (unit: string, action: 'start' | 'stop' | 'restart') => {
    setBusyUnit(`${unit}:${action}`);
    try {
      await apiFetch(`/api/services/${encodeURIComponent(unit)}/${action}`, { method: 'POST' });
      onToast(`Issued ${action} on ${unit}`, 'ok');
      setTimeout(() => {
        loadServices();
        if (unit === selectedUnit) loadLogs(unit);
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
      const res = await apiFetch<{ health: HealthReport | null }>('/api/health/run', { method: 'POST' });
      onToast(`Health check completed (${res.health?.overall || 'done'})`, res.health?.overall === 'ok' ? 'ok' : 'warn');
      loadServices();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setHealthBusy(false);
    }
  };

  const stateBadge = (st: string) => {
    if (st === 'active') return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
    if (st === 'activating' || st === 'reloading') return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
    return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
  };

  return (
    <div className="space-y-5">
      {/* Systemd Services Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
        {(data?.services || []).map((svc) => (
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
                className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-black px-2 py-1 text-[11px] text-emerald-300 hover:bg-zinc-900 cursor-pointer"
              >
                <Play className="w-3 h-3" /> Start
              </button>
              <button
                onClick={() => controlUnit(svc.unit, 'stop')}
                disabled={busyUnit !== null}
                className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-black px-2 py-1 text-[11px] text-rose-300 hover:bg-zinc-900 cursor-pointer"
              >
                <Square className="w-3 h-3" /> Stop
              </button>
              <button
                onClick={() => setSelectedUnit(svc.unit)}
                className="ml-auto rounded-md border border-zinc-800 bg-black px-2.5 py-1 text-[11px] text-zinc-300 hover:text-sky-300 cursor-pointer"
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
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {(data?.health?.checks || []).map((c, idx) => (
              <div
                key={idx}
                className="flex items-start gap-2.5 rounded-lg border border-zinc-900 bg-black/60 p-3 text-xs"
              >
                {c.ok ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                ) : (
                  <XCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                )}
                <div className="min-w-0">
                  <div className="font-semibold text-zinc-200">{c.name}</div>
                  {c.detail && <div className="text-[11px] text-zinc-500 truncate">{c.detail}</div>}
                </div>
              </div>
            ))}
          </div>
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
            <div className="rounded-lg border border-zinc-900 bg-black/60 p-4 text-xs text-zinc-500">
              No active public tunnel URL detected. Start <code className="text-zinc-300">stremio-doc-tunnel.service</code> above to expose Stremio over HTTPS.
            </div>
          )}
        </section>
      </div>

      {/* Live Journalctl Viewer */}
      <section className="rounded-xl border border-zinc-900 bg-[#050507] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-200">
            <Terminal className="w-4 h-4 text-sky-400" />
            <span>journalctl — {selectedUnit}</span>
          </div>
          <button
            onClick={() => loadLogs(selectedUnit)}
            disabled={logsLoading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-black px-2.5 py-1 text-xs text-zinc-300 hover:bg-zinc-900 cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${logsLoading ? 'animate-spin' : ''}`} /> Refresh Logs
          </button>
        </div>
        <pre className="max-h-72 overflow-y-auto rounded-lg border border-zinc-900 bg-black p-3 font-mono text-[11px] leading-relaxed text-zinc-300 whitespace-pre-wrap">
          {logLines.length ? logLines.join('\n') : 'No journal lines available.'}
        </pre>
      </section>

      {/* Activity Feed */}
      <section className="oled-card rounded-xl p-4">
        <h2 className="text-sm font-semibold text-zinc-100 mb-3">Persistent Control Center Activity Log</h2>
        <div className="space-y-1 max-h-56 overflow-y-auto pr-1">
          {activity.map((a, i) => (
            <div key={a.id ?? i} className="flex items-center justify-between gap-3 text-xs py-1.5 border-b border-zinc-900/60">
              <span className="text-zinc-300">{a.message}</span>
              <span className="font-mono text-[10px] text-zinc-500 shrink-0">{fmtRelativeTime(a.at)}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
