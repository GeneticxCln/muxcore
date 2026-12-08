import { useMemo } from 'react';
import type { StatusResponse } from '../types';
import { fmtNum, fmtRelativeTime } from '../lib/api';

interface ScansViewProps {
  status: StatusResponse | null;
}

export function ScansView({ status }: ScansViewProps) {
  const scans = status?.recentScans || [];
  const providers = status?.providerBreakdown || [];

  const latestExpansion = useMemo(() => {
    const s = scans.find((r) => r.expansion_diagnostics);
    if (!s?.expansion_diagnostics) return null;
    try {
      return JSON.parse(s.expansion_diagnostics) as {
        budget?: number;
        uniqueEntriesDiscovered?: number;
        totalEntriesKept?: number;
        playlistsExpanded?: number;
        perPlaylist?: Array<{
          url?: string;
          host?: string;
          discovered?: number;
          kept?: number;
          error?: string;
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

  return (
    <div className="space-y-5">
      {/* Recent Scans */}
      <section className="rounded-xl border border-zinc-900 bg-[#090a0d] overflow-x-auto">
        <div className="border-b border-zinc-900 px-4 py-3">
          <h2 className="text-sm font-semibold text-zinc-100">Recent Verification Scans</h2>
        </div>
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-zinc-900 text-[11px] uppercase tracking-wider text-zinc-500">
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
          <tbody className="divide-y divide-zinc-900/80">
            {scans.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-zinc-500">
                  No scans recorded yet
                </td>
              </tr>
            ) : (
              scans.map((s) => (
                <tr key={s.id} className="hover:bg-zinc-950/60">
                  <td className="px-4 py-2.5 font-mono text-zinc-200">
                    #{s.id} <span className="text-zinc-500">({s.trigger})</span>
                  </td>
                  <td className="px-3 py-2.5">
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-mono ${statusTone(s.status)}`}>
                      {s.status}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 font-mono text-zinc-300">{fmtNum(s.tested_urls)}</td>
                  <td className="px-3 py-2.5 font-mono text-emerald-400">{fmtNum(s.playable_count)}</td>
                  <td className="px-3 py-2.5 font-mono text-rose-400">{fmtNum(s.dead_count)}</td>
                  <td className="px-3 py-2.5 font-mono text-sky-300">{s.links_per_sec ? `${s.links_per_sec} u/s` : '—'}</td>
                  <td className="px-3 py-2.5 font-mono text-zinc-400">{s.el_delay_p99_ms ? `${s.el_delay_p99_ms}ms` : '—'}</td>
                  <td className="px-4 py-2.5 text-right font-mono text-zinc-500">{fmtRelativeTime(s.started_at)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </section>

      {/* Providers Breakdown + Expansion Diagnostics */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <section className="xl:col-span-6 rounded-xl border border-zinc-900 bg-[#090a0d] overflow-x-auto">
          <div className="border-b border-zinc-900 px-4 py-3">
            <h2 className="text-sm font-semibold text-zinc-100">Providers by Active Channels</h2>
          </div>
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-zinc-900 text-[11px] uppercase tracking-wider text-zinc-500">
                <th className="px-4 py-2.5">Provider</th>
                <th className="px-3 py-2.5 text-right">Active Ch</th>
                <th className="px-3 py-2.5 text-right">Active Streams</th>
                <th className="px-4 py-2.5 text-right">Total Indexed</th>
              </tr>
            </thead>
            <tbody id="providersBody" className="divide-y divide-zinc-900/80">
              {providers.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-zinc-500">
                    No provider metrics yet
                  </td>
                </tr>
              ) : (
                providers.map((p, i) => (
                  <tr key={i} className="hover:bg-zinc-950/60">
                    <td className="px-4 py-2.5 font-mono text-zinc-200 truncate max-w-[220px]">{p.provider}</td>
                    <td className="px-3 py-2.5 text-right font-mono text-emerald-400">{fmtNum(p.active_channels)}</td>
                    <td className="px-3 py-2.5 text-right font-mono text-sky-300">{fmtNum(p.active_sources)}</td>
                    <td className="px-4 py-2.5 text-right font-mono text-zinc-500">{fmtNum(p.total_sources)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </section>

        <section className="xl:col-span-6 rounded-xl border border-zinc-900 bg-[#090a0d] p-4 space-y-3">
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
            <tbody id="expansionBody" className="divide-y divide-zinc-900/80">
              {latestExpansion ? (
                <>
                  <tr>
                    <td className="py-2 text-zinc-400">Playlists Expanded</td>
                    <td className="py-2 text-right font-mono text-zinc-200">{fmtNum(latestExpansion.playlistsExpanded)}</td>
                  </tr>
                  <tr>
                    <td className="py-2 text-zinc-400">Unique Discovered</td>
                    <td className="py-2 text-right font-mono text-sky-300">{fmtNum(latestExpansion.uniqueEntriesDiscovered)}</td>
                  </tr>
                  <tr>
                    <td className="py-2 text-zinc-400">Total Kept</td>
                    <td className="py-2 text-right font-mono text-emerald-400">{fmtNum(latestExpansion.totalEntriesKept)}</td>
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
          {(latestExpansion?.perPlaylist || []).length > 0 && (
            <div className="max-h-44 overflow-y-auto border-t border-zinc-900 pt-2">
              <table className="w-full text-left text-[11px] font-mono">
                <tbody id="expansionPlaylistsBody" className="divide-y divide-zinc-900/60">
                  {latestExpansion!.perPlaylist!.map((pl, idx) => (
                    <tr key={idx}>
                      <td className="py-1.5 text-zinc-300 truncate max-w-[200px]">{pl.host || pl.url || 'playlist'}</td>
                      <td className="py-1.5 text-right text-emerald-400">{fmtNum(pl.kept)} kept</td>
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
