import { useEffect, useState } from 'react';
import { Activity, Layers, Radio, Users, XCircle } from 'lucide-react';
import type { RelayTelemetry } from '../types';
import { apiFetch, fmtBytes } from '../lib/api';
import { confirmAction } from './ConfirmModal';

interface ActiveStreamsPanelProps {
  relay: RelayTelemetry | null;
  onToast: (msg: string, level?: 'ok' | 'warn' | 'bad' | 'info') => void;
}

function fmtDur(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function ActiveStreamsPanel({ relay, onToast }: ActiveStreamsPanelProps) {
  const [fallbackRelay, setFallbackRelay] = useState<RelayTelemetry | null>(null);

  useEffect(() => {
    if (relay) return;
    apiFetch<RelayTelemetry>('/api/relay/sessions')
      .then((res) => setFallbackRelay(res))
      .catch(() => {});
  }, [relay]);

  const data = relay || fallbackRelay || {
    activeUpstream: 0,
    maxConcurrent: 8,
    totalViewers: 0,
    totalBitrateKbps: 0,
    multiplexedSaves: 0,
    sessions: []
  };

  const totalMbps = (data.totalBitrateKbps / 1000).toFixed(2);

  const disconnect = async (id: string, name: string, viewers: number) => {
    const ok = await confirmAction({
      title: 'Disconnect Live Stream?',
      message: `This will immediately terminate "${name}" for ${viewers} active viewer${viewers === 1 ? '' : 's'}.`,
      confirmLabel: 'Disconnect',
      tone: 'danger'
    });
    if (!ok) return;
    try {
      await apiFetch(`/api/relay/sessions/${encodeURIComponent(id)}/kill`, { method: 'POST' });
      onToast(`Disconnected stream "${name}"`, 'warn');
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  };

  return (
    <section className="oled-card rounded-xl p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span
            className={`inline-flex h-2.5 w-2.5 rounded-full ${
              data.sessions.length > 0 ? 'bg-emerald-400 animate-pulse' : 'bg-zinc-700'
            }`}
          />
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Live Active Streams &amp; Multiplex Relay</h2>
            <p className="text-xs text-zinc-500">
              Real-time viewer telemetry, bandwidth &amp; shared 1→N upstream multiplexing
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums text-[11px]">
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-black/70 px-2.5 py-1 text-zinc-300">
            <Radio className="w-3.5 h-3.5 text-sky-400" />
            Upstream: <strong className="text-sky-300">{data.activeUpstream}/{data.maxConcurrent}</strong>
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-black/70 px-2.5 py-1 text-zinc-300">
            <Users className="w-3.5 h-3.5 text-emerald-400" />
            Viewers: <strong className="text-emerald-300">{data.totalViewers}</strong>
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-black/70 px-2.5 py-1 text-zinc-300">
            <Activity className="w-3.5 h-3.5 text-amber-400" />
            <strong className="text-amber-300">{totalMbps} Mbps</strong>
          </span>
          {data.multiplexedSaves > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-emerald-300">
              <Layers className="w-3.5 h-3.5" />
              {data.multiplexedSaves} slots saved
            </span>
          )}
        </div>
      </div>

      {data.sessions.length === 0 ? (
        <div className="rounded-lg border border-white/[0.05] bg-black/40 px-4 py-4 text-xs text-zinc-500 flex items-center justify-between">
          <span>No active streams playing right now. Launch a channel in Live TV, Stremio, Kodi, or Plex to see live telemetry here.</span>
          <span className="font-mono text-[10px] text-zinc-600 hidden sm:inline">MULTIPLEX READY</span>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
          {data.sessions.map((s) => (
            <div
              key={s.id}
              className="flex items-center justify-between gap-3 rounded-lg border border-emerald-500/25 bg-black/70 px-3.5 py-2.5"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-semibold text-zinc-100 truncate">{s.channelName}</span>
                  {s.multiplexed && (
                    <span className="shrink-0 rounded bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 text-[9px] font-mono text-emerald-300">
                      MUX ×{s.viewers}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 mt-1 text-[10px] font-mono tabular-nums text-zinc-400">
                  <span className="text-sky-300">{(s.bitrateKbps / 1000).toFixed(2)} Mbps</span>
                  <span>{fmtBytes(s.bytesSent)}</span>
                  <span>{fmtDur(s.durationSec)}</span>
                  <span className="text-zinc-500">{s.clients.join(', ')}</span>
                  {s.failovers > 0 && <span className="text-amber-400">{s.failovers} failover</span>}
                </div>
              </div>
              <button
                onClick={() => disconnect(s.id, s.channelName, s.viewers)}
                className="shrink-0 rounded-md border border-rose-500/30 bg-rose-500/10 p-1.5 text-rose-300 hover:bg-rose-500/20 transition cursor-pointer"
                title="Disconnect stream"
                aria-label={`Disconnect ${s.channelName}`}
              >
                <XCircle className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
