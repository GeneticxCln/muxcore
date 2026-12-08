import { useCallback, useEffect, useMemo, useState } from 'react';
import { PauseCircle, PlayCircle, Search, ShieldAlert } from 'lucide-react';
import type { StatusResponse } from '../types';
import { apiFetch, fmtBytes, fmtNum, fmtRelativeTime } from '../lib/api';

interface ScansViewProps {
  status: StatusResponse | null;
  onToast: (msg: string, level?: 'ok' | 'warn' | 'bad' | 'info') => void;
}

interface QosRow {
  sourceId: number;
  channelName: string;
  resolution: string | null;
  host: string;
  attempts: number;
  successes: number;
  failures: number;
  failovers: number;
  successRate: number;
  totalBytes: number;
  lastPlayedAt: string | null;
  lastError: string | null;
}

interface MutedHost {
  hostname: string;
  reason: string;
  muted_at: string;
}

export function ScansView({ status, onToast }: ScansViewProps) {
  const scans = status?.recentScans || [];
  const providers = status?.providerBreakdown || [];
  const hosts = status?.hostStats || [];

  const [qosRows, setQosRows] = useState<QosRow[]>([]);
  const [mutedHosts, setMutedHosts] = useState<MutedHost[]>([]);
  const [hostSearch, setHostSearch] = useState('');
  const [showAllHosts, setShowAllHosts] = useState(false);
  const [showAllQos, setShowAllQos] = useState(false);

  const loadQos = useCallback(async () => {
    try {
      const res = await apiFetch<{ leaderboard: QosRow[]; mutedHosts: MutedHost[] }>('/api/qos');
      setQosRows(res.leaderboard || []);
      setMutedHosts(res.mutedHosts || []);
    } catch (err) {
      onToast(`QoS telemetry unavailable: ${(err as Error).message}`, 'warn');
    }
  }, [onToast]);

  useEffect(() => {
    loadQos();
  }, [loadQos]);

  const mutedSet = useMemo(() => new Set(mutedHosts.map((m) => m.hostname.toLowerCase())), [mutedHosts]);

  const toggleHostMute = async (hostname: string, currentlyMuted: boolean) => {
    try {
      const res = await apiFetch<{ mutedHosts: MutedHost[] }>('/api/providers/maintenance', {
        method: 'POST',
        json: {
          hostname,
          muted: !currentlyMuted,
          reason: !currentlyMuted ? 'Paused via Control Center' : ''
        }
      });
      setMutedHosts(res.mutedHosts || []);
      onToast(
        `${!currentlyMuted ? 'Muted (maintenance)' : 'Restored'} provider host "${hostname}"`,
        !currentlyMuted ? 'warn' : 'ok'
      );
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  };

  const latestExpansion = useMemo(() => {
    const s = scans.find((r) => r.expansion_diagnostics);
    if (!s?.expansion_diagnostics) return null;
    try {
      return JSON.parse(s.expansion_diagnostics) as {
        budget?: number;
        uniqueEntriesDiscovered?: number;
        entriesExtracted?: number;
        entriesSelected?: number;
        playlistsDiscovered?: number;
        limitedPlaylists?: Array<{
          host?: string;
          entriesSeen?: number;
          parseLimit?: number;
          truncated?: boolean;
          parseCapped?: boolean;
        }>;
      };
    } catch {
      return null;
    }
  }, [scans]);

  const statusTone = (st: string) => {
    if (st === 'committed') return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
    if (st === 'running') return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
    return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
  };

  const filteredHosts = useMemo(() => {
    const q = hostSearch.trim().toLowerCase();
    const list = q ? hosts.filter((h) => h.hostname.toLowerCase().includes(q)) : hosts;
    return showAllHosts ? list : list.slice(0, 14);
  }, [hosts, hostSearch, showAllHosts]);

  const visibleQos = showAllQos ? qosRows : qosRows.slice(0, 14);

  return (
    <div className="space-y-5">
      {/* Active Muted Hosts Banner (ensures ANY muted host outside top 14 is always restorable) */}
      {mutedHosts.length > 0 && (
        <section className="oled-card rounded-xl border-amber-500/30 bg-amber-500/[0.05] p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>{mutedHosts.length} Provider Host{mutedHosts.length === 1 ? '' : 's'} Currently in Maintenance Mode</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {mutedHosts.map((m) => (
              <div
                key={m.hostname}
                className="inline-flex items-center gap-2 rounded-lg border border-amber-500/35 bg-black/80 px-3 py-1.5 text-xs"
              >
                <span className="font-mono text-amber-200">{m.hostname}</span>
                {m.reason && <span className="text-[10px] text-zinc-500">({m.reason})</span>}
                <button
                  onClick={() => toggleHostMute(m.hostname, true)}
                  className="inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300 hover:bg-emerald-500/25 cursor-pointer"
                >
                  <PlayCircle className="w-3 h-3" /> Restore
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Provider Maintenance Mode + Runtime QoS Leaderboard */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <section className="xl:col-span-6 oled-card rounded-xl overflow-x-auto">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] px-4 py-3">
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">Provider Maintenance Mode</h2>
              <p className="text-xs text-zinc-500">Mute flaky hosts so playback &amp; scans bypass them cleanly</p>
            </div>
            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="w-3 h-3 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  value={hostSearch}
                  onChange={(e) => setHostSearch(e.target.value)}
                  placeholder="Filter host…"
                  className="w-32 rounded-md border border-white/[0.08] bg-black pl-7 pr-2 py-1 text-[11px] text-zinc-200 placeholder-zinc-600 outline-none focus:border-sky-500/60"
                />
              </div>
              {hosts.length > 14 && (
                <button
                  onClick={() => setShowAllHosts((v) => !v)}
                  className="rounded-md border border-white/[0.08] bg-black px-2 py-1 text-[10px] font-mono text-zinc-400 hover:text-sky-300 cursor-pointer"
                >
                  {showAllHosts ? 'Top 14' : `All (${hosts.length})`}
                </button>
              )}
            </div>
          </div>
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-white/[0.06] text-[11px] uppercase tracking-wider text-zinc-500">
                <th className="px-4 py-2.5">Host</th>
                <th className="px-3 py-2.5 text-right">Success %</th>
                <th className="px-3 py-2.5 text-right">Avg Latency</th>
                <th className="px-4 py-2.5 text-right">Control</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {filteredHosts.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-zinc-500">
                    No provider host telemetry recorded yet
                  </td>
                </tr>
              ) : (
                filteredHosts.map((h) => {
                  const rate = h.total_requests > 0 ? Math.round((h.success_count / h.total_requests) * 100) : 0;
                  const muted = mutedSet.has(h.hostname.toLowerCase());
                  return (
                    <tr key={h.hostname} className="hover:bg-white/[0.02]">
                      <td className="px-4 py-2 font-mono text-zinc-200 truncate max-w-[210px]">
                        {h.hostname}
                        {muted && (
                          <span className="ml-1.5 rounded bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 text-[9px] text-amber-300">
                            MUTED
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        <span className={rate >= 70 ? 'text-emerald-400' : rate >= 35 ? 'text-amber-400' : 'text-rose-400'}>
                          {rate}%
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-zinc-400">
                        {h.avg_latency_ms ? `${Math.round(h.avg_latency_ms)}ms` : '—'}
                      </td>
                      <td className="px-4 py-2 text-right">
                        <button
                          onClick={() => toggleHostMute(h.hostname, muted)}
                          className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
                            muted
                              ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-300 hover:bg-emerald-500/20'
                              : 'border-white/[0.08] bg-black text-zinc-400 hover:border-amber-500/40 hover:text-amber-300'
                          }`}
                        >
                          {muted ? <PlayCircle className="w-3 h-3" /> : <PauseCircle className="w-3 h-3" />}
                          {muted ? 'Restore' : 'Mute'}
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </section>

        <section className="xl:col-span-6 oled-card rounded-xl overflow-x-auto">
          <div className="flex items-center justify-between border-b border-white/[0.06] px-4 py-3">
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">Runtime Playback QoS Leaderboard</h2>
              <p className="text-xs text-zinc-500">Live playback reliability auto-ranks your channel mirrors over time</p>
            </div>
            {qosRows.length > 14 && (
              <button
                onClick={() => setShowAllQos((v) => !v)}
                className="rounded-md border border-white/[0.08] bg-black px-2 py-1 text-[10px] font-mono text-zinc-400 hover:text-sky-300 cursor-pointer"
              >
                {showAllQos ? 'Top 14' : `All (${qosRows.length})`}
              </button>
            )}
          </div>
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-white/[0.06] text-[11px] uppercase tracking-wider text-zinc-500">
                <th className="px-4 py-2.5">Stream</th>
                <th className="px-3 py-2.5 text-right">Plays</th>
                <th className="px-3 py-2.5 text-right">Reliability</th>
                <th className="px-4 py-2.5 text-right">Transferred</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {visibleQos.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-zinc-500">
                    No playback telemetry recorded yet — watch streams via the relay to populate QoS scores.
                  </td>
                </tr>
              ) : (
                visibleQos.map((q) => (
                  <tr key={q.sourceId} className="hover:bg-white/[0.02]">
                    <td className="px-4 py-2 max-w-[230px]">
                      <div className="text-zinc-200 font-medium truncate">
                        {q.channelName}
                        {q.resolution && <span className="ml-1.5 text-[10px] font-mono text-sky-400">{q.resolution}</span>}
                      </div>
                      <div className="text-[10px] font-mono text-zinc-500 truncate" title={q.lastError || q.host}>
                        {q.host}
                        {q.lastError ? ` · ${q.lastError}` : ''}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-zinc-300">
                      {q.attempts}
                      {q.failovers > 0 && <span className="text-amber-400 ml-1">({q.failovers}fo)</span>}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      <span className={q.successRate >= 85 ? 'text-emerald-400' : q.successRate >= 50 ? 'text-amber-400' : 'text-rose-400'}>
                        {q.successRate}%
                      </span>
                    </td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums text-zinc-400">
                      {fmtBytes(q.totalBytes)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </section>
      </div>

      {/* Recent Scans */}
      <section className="oled-card rounded-xl overflow-x-auto">
        <div className="border-b border-white/[0.06] px-4 py-3">
          <h2 className="text-sm font-semibold text-zinc-100">Recent Verification Scans</h2>
        </div>
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-white/[0.06] text-[11px] uppercase tracking-wider text-zinc-500">
              <th className="px-4 py-2.5">Scan</th>
              <th className="px-3 py-2.5">Status</th>
              <th className="px-3 py-2.5">Tested</th>
              <th className="px-3 py-2.5">Playable</th>
              <th className="px-3 py-2.5">Dead</th>
              <th className="px-3 py-2.5">Throughput</th>
              <th className="px-3 py-2.5">EL p99</th>
              <th className="px-4 py-2.5 text-right">Started</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.05]">
            {scans.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-zinc-500">
                  No scans recorded yet
                </td>
              </tr>
            ) : (
              scans.map((s) => (
                <tr key={s.id} className="hover:bg-white/[0.02]">
                  <td className="px-4 py-2.5 font-mono text-zinc-200">
                    #{s.id} <span className="text-zinc-500">({s.trigger})</span>
                  </td>
                  <td className="px-3 py-2.5">
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-mono ${statusTone(s.status)}`}>
                      {s.status}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 font-mono tabular-nums text-zinc-300">{fmtNum(s.tested_urls)}</td>
                  <td className="px-3 py-2.5 font-mono tabular-nums text-emerald-400">{fmtNum(s.playable_count)}</td>
                  <td className="px-3 py-2.5 font-mono tabular-nums text-rose-400">{fmtNum(s.dead_count)}</td>
                  <td className="px-3 py-2.5 font-mono tabular-nums text-sky-300">{s.links_per_sec ? `${s.links_per_sec} u/s` : '—'}</td>
                  <td className="px-3 py-2.5 font-mono tabular-nums text-zinc-400">{s.el_delay_p99_ms ? `${s.el_delay_p99_ms}ms` : '—'}</td>
                  <td className="px-4 py-2.5 text-right font-mono text-zinc-500">{fmtRelativeTime(s.started_at)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </section>

      {/* Providers Breakdown + Expansion Diagnostics */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <section className="xl:col-span-6 oled-card rounded-xl overflow-x-auto">
          <div className="border-b border-white/[0.06] px-4 py-3">
            <h2 className="text-sm font-semibold text-zinc-100">Providers by Active Channels</h2>
          </div>
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-white/[0.06] text-[11px] uppercase tracking-wider text-zinc-500">
                <th className="px-4 py-2.5">Provider</th>
                <th className="px-3 py-2.5 text-right">Active Ch</th>
                <th className="px-4 py-2.5 text-right">Active Streams</th>
              </tr>
            </thead>
            <tbody id="providersBody" className="divide-y divide-white/[0.05]">
              {providers.length === 0 ? (
                <tr>
                  <td colSpan={3} className="px-4 py-8 text-center text-zinc-500">
                    No provider metrics yet
                  </td>
                </tr>
              ) : (
                providers.map((p, i) => (
                  <tr key={p.hostname || i} className="hover:bg-white/[0.02]">
                    <td className="px-4 py-2.5 font-mono text-zinc-200 truncate max-w-[220px]">{p.hostname}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-400">{fmtNum(p.activeChannels)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-sky-300">{fmtNum(p.activeStreams)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </section>

        <section className="xl:col-span-6 oled-card rounded-xl p-4 space-y-3">
          <h2 className="text-sm font-semibold text-zinc-100">Expansion Diagnostics (Latest Scan)</h2>
          <div id="expansionWarning" className="text-xs text-amber-300">
            {latestExpansion &&
            latestExpansion.budget &&
            (latestExpansion.uniqueEntriesDiscovered || 0) > latestExpansion.budget
              ? `Capped at ${fmtNum(latestExpansion.budget)} entries out of ${fmtNum(
                  latestExpansion.uniqueEntriesDiscovered
                )} discovered.`
              : ''}
          </div>
          <table className="w-full text-left text-xs">
            <tbody id="expansionBody" className="divide-y divide-white/[0.05]">
              {latestExpansion ? (
                <>
                  <tr>
                    <td className="py-2 text-zinc-400">Playlists Discovered</td>
                    <td className="py-2 text-right font-mono text-zinc-200">{fmtNum(latestExpansion.playlistsDiscovered)}</td>
                  </tr>
                  <tr>
                    <td className="py-2 text-zinc-400">Unique Discovered</td>
                    <td className="py-2 text-right font-mono text-sky-300">{fmtNum(latestExpansion.uniqueEntriesDiscovered)}</td>
                  </tr>
                  <tr>
                    <td className="py-2 text-zinc-400">Total Extracted</td>
                    <td className="py-2 text-right font-mono text-emerald-400">{fmtNum(latestExpansion.entriesExtracted)}</td>
                  </tr>
                </>
              ) : (
                <tr>
                  <td colSpan={2} className="py-6 text-center text-zinc-500">
                    No remote M3U expansion diagnostics in latest scan
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          {(latestExpansion?.limitedPlaylists || []).length > 0 && (
            <div className="max-h-44 overflow-y-auto border-t border-white/[0.06] pt-2">
              <table className="w-full text-left text-[11px] font-mono">
                <tbody id="expansionPlaylistsBody" className="divide-y divide-white/[0.04]">
                  {latestExpansion!.limitedPlaylists!.map((pl, idx) => (
                    <tr key={idx}>
                      <td className="py-1.5 text-zinc-300 truncate max-w-[200px]">{pl.host || 'playlist'}</td>
                      <td className="py-1.5 text-right text-amber-300">
                        {fmtNum(pl.entriesSeen)} seen
                        {pl.parseLimit ? ` / cap ${fmtNum(pl.parseLimit)}` : ''}
                        {pl.truncated ? ' · truncated' : pl.parseCapped ? ' · capped' : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
