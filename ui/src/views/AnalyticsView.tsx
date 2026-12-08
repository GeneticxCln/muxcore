import { useMemo } from 'react';
import type { TelemetryChartsResponse } from '../types';
import { EChart } from '../components/EChart';

interface AnalyticsViewProps {
  charts: TelemetryChartsResponse | null;
  onErrorClick: (errorText: string) => void;
}

const PALETTE = ['#38bdf8', '#10b981', '#818cf8', '#f59e0b', '#ec4899', '#14b8a6', '#a855f7', '#ef4444'];

export function AnalyticsView({ charts, onErrorClick }: AnalyticsViewProps) {
  // 1. 4-Stage Verification Sankey Diagram
  const sankeyOption = useMemo(() => {
    const f = charts?.funnel;
    if (!f || f.total === 0) {
      return {
        title: { text: 'No source telemetry yet', left: 'center', top: 'middle', textStyle: { color: '#71717a', fontSize: 13 } }
      };
    }
    const dead = Math.max(0, f.dead);
    const playlists = Math.max(0, f.playlists);
    const validOnly = Math.max(0, f.validMediaPlus - f.playable);
    const playable = Math.max(0, f.playable);
    const active = Math.max(0, f.active);
    const filtered = Math.max(0, f.filteredOut);
    const otherReachable = Math.max(0, f.reachablePlus - playlists - f.validMediaPlus);

    const links = [
      { source: 'Ingested URLs', target: 'Reachable', value: Math.max(0, f.reachablePlus) },
      { source: 'Ingested URLs', target: 'Dead / Timeout', value: dead },
      { source: 'Reachable', target: 'IPTV Playlists', value: playlists },
      { source: 'Reachable', target: 'Valid Media', value: Math.max(0, f.validMediaPlus) },
      { source: 'Reachable', target: 'Non-Media', value: otherReachable },
      { source: 'Valid Media', target: 'Playable (FFmpeg)', value: playable },
      { source: 'Valid Media', target: 'Failed Stage 4', value: validOnly },
      { source: 'Playable (FFmpeg)', target: 'Active Served', value: active },
      { source: 'Playable (FFmpeg)', target: 'Filtered / Hidden', value: filtered }
    ].filter((l) => l.value > 0);

    const usedNames = new Set<string>();
    links.forEach((l) => {
      usedNames.add(l.source);
      usedNames.add(l.target);
    });

    const colorMap: Record<string, string> = {
      'Ingested URLs': '#52525b',
      Reachable: '#38bdf8',
      'Dead / Timeout': '#ef4444',
      'IPTV Playlists': '#a855f7',
      'Valid Media': '#6366f1',
      'Non-Media': '#71717a',
      'Playable (FFmpeg)': '#10b981',
      'Failed Stage 4': '#f59e0b',
      'Active Served': '#22c55e',
      'Filtered / Hidden': '#fb923c'
    };

    const terminalNames = new Set([
      'Dead / Timeout',
      'IPTV Playlists',
      'Non-Media',
      'Failed Stage 4',
      'Active Served',
      'Filtered / Hidden'
    ]);

    return {
      tooltip: { trigger: 'item' as const, triggerOn: 'mousemove' as const },
      series: [
        {
          type: 'sankey' as const,
          emphasis: { focus: 'adjacency' as const },
          nodeAlign: 'justify' as const,
          left: 16,
          right: 24,
          top: 16,
          bottom: 16,
          nodeWidth: 16,
          nodeGap: 14,
          label: { color: '#e4e4e7', fontSize: 11.5 },
          lineStyle: { color: 'gradient' as const, curveness: 0.45, opacity: 0.48 },
          data: [...usedNames].map((name) => ({
            name,
            itemStyle: { color: colorMap[name] || '#38bdf8' },
            ...(terminalNames.has(name) ? { label: { position: 'left' as const, color: '#f4f4f5', distance: 8 } } : {})
          })),
          links
        }
      ]
    };
  }, [charts]);

  // 2. Scan History Time-Series
  const scanHistoryOption = useMemo(() => {
    const hist = charts?.scanHistory || [];
    return {
      tooltip: { trigger: 'axis' as const },
      legend: { top: 0, textStyle: { color: '#a1a1aa', fontSize: 11 } },
      grid: { left: 48, right: 48, top: 36, bottom: 28 },
      xAxis: {
        type: 'category' as const,
        data: hist.map((s) => `#${s.id}`),
        axisLine: { lineStyle: { color: '#27272a' } },
        axisLabel: { color: '#a1a1aa', fontSize: 11 }
      },
      yAxis: [
        {
          type: 'value' as const,
          name: 'Playable',
          nameTextStyle: { color: '#71717a', fontSize: 10 },
          splitLine: { lineStyle: { color: '#181a20' } },
          axisLabel: { color: '#a1a1aa', fontSize: 10 }
        },
        {
          type: 'value' as const,
          name: 'URLs/s',
          nameTextStyle: { color: '#71717a', fontSize: 10 },
          splitLine: { show: false },
          axisLabel: { color: '#38bdf8', fontSize: 10 }
        }
      ],
      series: [
        {
          name: 'Playable Streams',
          type: 'line' as const,
          smooth: true,
          symbolSize: 6,
          itemStyle: { color: '#10b981' },
          areaStyle: {
            color: {
              type: 'linear' as const,
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: 'rgba(16,185,129,0.28)' },
                { offset: 1, color: 'rgba(16,185,129,0.01)' }
              ]
            }
          },
          data: hist.map((s) => s.playable)
        },
        {
          name: 'Throughput (URLs/s)',
          type: 'bar' as const,
          yAxisIndex: 1,
          barMaxWidth: 18,
          itemStyle: { color: 'rgba(56,189,248,0.45)', borderRadius: [4, 4, 0, 0] },
          data: hist.map((s) => s.linksPerSec)
        }
      ]
    };
  }, [charts]);

  // 3. Resolution Donut
  const qualityOption = useMemo(() => {
    const items = (charts?.qualities || []).map((q) => ({ name: q.label || q.quality || 'Unknown', value: q.count }));
    return {
      color: PALETTE,
      tooltip: { trigger: 'item' as const, formatter: '{b}: {c} ({d}%)' },
      legend: { bottom: 0, textStyle: { color: '#a1a1aa', fontSize: 11 } },
      series: [
        {
          type: 'pie' as const,
          radius: ['46%', '70%'],
          center: ['50%', '41%'],
          itemStyle: { borderColor: '#090a0d', borderWidth: 2, borderRadius: 4 },
          label: { show: false },
          data: items
        }
      ]
    };
  }, [charts]);

  // 4. Video Codecs & Protocols Donut
  const codecOption = useMemo(() => {
    const codecs = (charts?.videoCodecs || []).map((c) => ({ name: (c.label || c.codec || 'unknown').toUpperCase(), value: c.count }));
    const protos = (charts?.protocols || []).map((p) => ({
      name: (p.label || p.protocol || 'unknown').replace('direct_media', 'Direct TS/MP4').replace('hls', 'HLS'),
      value: p.count
    }));
    return {
      color: ['#38bdf8', '#10b981', '#a855f7', '#f59e0b', '#ec4899', '#6366f1'],
      tooltip: { trigger: 'item' as const, formatter: '{a}<br/>{b}: {c} ({d}%)' },
      legend: { bottom: 0, textStyle: { color: '#a1a1aa', fontSize: 11 } },
      series: [
        {
          name: 'Protocol',
          type: 'pie' as const,
          radius: [0, '36%'],
          center: ['50%', '41%'],
          label: { position: 'inner' as const, fontSize: 9.5, color: '#000', fontWeight: 'bold' as const },
          data: protos
        },
        {
          name: 'Video Codec',
          type: 'pie' as const,
          radius: ['48%', '70%'],
          center: ['50%', '41%'],
          itemStyle: { borderColor: '#090a0d', borderWidth: 2 },
          label: { show: false },
          data: codecs
        }
      ]
    };
  }, [charts]);

  // 5. VOD Portal Speed & Capacity Bar Chart
  const portalOption = useMemo(() => {
    const portals = (charts?.portalScatter || []).slice(0, 12);
    return {
      tooltip: { trigger: 'axis' as const },
      grid: { left: 135, right: 32, top: 14, bottom: 24 },
      xAxis: {
        type: 'value' as const,
        name: 'KB/s',
        splitLine: { lineStyle: { color: '#181a20' } },
        axisLabel: { color: '#a1a1aa', fontSize: 10 }
      },
      yAxis: {
        type: 'category' as const,
        inverse: true,
        data: portals.map((p) => (p.host.length > 20 ? `${p.host.slice(0, 19)}…` : p.host)),
        axisLine: { lineStyle: { color: '#27272a' } },
        axisLabel: { color: '#d4d4d8', fontSize: 11, fontFamily: 'JetBrains Mono' }
      },
      series: [
        {
          name: 'Speed (KB/s)',
          type: 'bar' as const,
          barWidth: 16,
          itemStyle: {
            borderRadius: [0, 6, 6, 0],
            color: {
              type: 'linear' as const,
              x: 0,
              y: 0,
              x2: 1,
              y2: 0,
              colorStops: [
                { offset: 0, color: '#0284c7' },
                { offset: 1, color: '#10b981' }
              ]
            }
          },
          label: { show: true, position: 'right' as const, color: '#e4e4e7', fontSize: 10, formatter: '{c}' },
          data: portals.map((p) => p.kbPerSec)
        }
      ]
    };
  }, [charts]);

  // 6. Host Reliability Bar Chart
  const hostOption = useMemo(() => {
    const hosts = (charts?.hostReliability || []).slice(0, 12);
    return {
      tooltip: { trigger: 'axis' as const },
      grid: { left: 135, right: 34, top: 14, bottom: 24 },
      xAxis: {
        type: 'value' as const,
        max: 100,
        splitLine: { lineStyle: { color: '#181a20' } },
        axisLabel: { color: '#a1a1aa', fontSize: 10, formatter: '{value}%' }
      },
      yAxis: {
        type: 'category' as const,
        inverse: true,
        data: hosts.map((h) => (h.hostname.length > 20 ? `${h.hostname.slice(0, 19)}…` : h.hostname)),
        axisLine: { lineStyle: { color: '#27272a' } },
        axisLabel: { color: '#d4d4d8', fontSize: 11, fontFamily: 'JetBrains Mono' }
      },
      series: [
        {
          name: 'Success Rate %',
          type: 'bar' as const,
          barWidth: 15,
          data: hosts.map((h) => ({
            value: h.successRate,
            itemStyle: {
              borderRadius: [0, 5, 5, 0],
              color: h.successRate >= 70 ? '#10b981' : h.successRate >= 35 ? '#f59e0b' : '#ef4444'
            }
          })),
          label: { show: true, position: 'right' as const, color: '#d4d4d8', fontSize: 10, formatter: '{c}%' }
        }
      ]
    };
  }, [charts]);

  // 7. Top Genres (Live TV + Movies)
  const liveGenresOption = useMemo(() => {
    const items = (charts?.topLiveGenres || []).slice(0, 10);
    return {
      tooltip: { trigger: 'axis' as const },
      grid: { left: 120, right: 30, top: 10, bottom: 20 },
      xAxis: { type: 'value' as const, splitLine: { lineStyle: { color: '#181a20' } }, axisLabel: { color: '#71717a', fontSize: 10 } },
      yAxis: {
        type: 'category' as const,
        inverse: true,
        data: items.map((g) => (g.genre.length > 18 ? `${g.genre.slice(0, 17)}…` : g.genre)),
        axisLabel: { color: '#d4d4d8', fontSize: 11 }
      },
      series: [
        {
          type: 'bar' as const,
          barWidth: 14,
          itemStyle: { color: '#38bdf8', borderRadius: [0, 5, 5, 0] },
          data: items.map((g) => g.channels ?? g.count ?? g.streams ?? 0)
        }
      ]
    };
  }, [charts]);

  const movieGenresOption = useMemo(() => {
    const items = (charts?.vodTopMovieGenres || []).slice(0, 10);
    return {
      tooltip: { trigger: 'axis' as const },
      grid: { left: 130, right: 34, top: 10, bottom: 20 },
      xAxis: { type: 'value' as const, splitLine: { lineStyle: { color: '#181a20' } }, axisLabel: { color: '#71717a', fontSize: 10 } },
      yAxis: {
        type: 'category' as const,
        inverse: true,
        data: items.map((g) => (g.genre.length > 19 ? `${g.genre.slice(0, 18)}…` : g.genre)),
        axisLabel: { color: '#d4d4d8', fontSize: 11 }
      },
      series: [
        {
          type: 'bar' as const,
          barWidth: 14,
          itemStyle: { color: '#a855f7', borderRadius: [0, 5, 5, 0] },
          data: items.map((g) => g.count)
        }
      ]
    };
  }, [charts]);

  const seriesGenresOption = useMemo(() => {
    const items = (charts?.vodTopSeriesGenres || []).slice(0, 10);
    return {
      tooltip: { trigger: 'axis' as const },
      grid: { left: 130, right: 34, top: 10, bottom: 20 },
      xAxis: { type: 'value' as const, splitLine: { lineStyle: { color: '#181a20' } }, axisLabel: { color: '#71717a', fontSize: 10 } },
      yAxis: {
        type: 'category' as const,
        inverse: true,
        data: items.map((g) => (g.genre.length > 19 ? `${g.genre.slice(0, 18)}…` : g.genre)),
        axisLabel: { color: '#d4d4d8', fontSize: 11 }
      },
      series: [
        {
          type: 'bar' as const,
          barWidth: 14,
          itemStyle: { color: '#6366f1', borderRadius: [0, 5, 5, 0] },
          data: items.map((g) => g.count)
        }
      ]
    };
  }, [charts]);

  if (!charts) {
    return (
      <div className="space-y-5">
        <div className="oled-card h-72 rounded-xl animate-pulse" />
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          <div className="xl:col-span-6 oled-card h-64 rounded-xl animate-pulse" />
          <div className="xl:col-span-6 oled-card h-64 rounded-xl animate-pulse" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Row 1: Sankey Funnel */}
      <section className="oled-card rounded-xl p-4">
        <div className="flex items-center justify-between mb-2">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">4-Stage Stream Verification Sankey Flow</h2>
            <p className="text-xs text-zinc-500">End-to-end dropoff from doc/ ingestion to active Stremio/Kodi playback</p>
          </div>
        </div>
        <EChart option={sankeyOption} height={290} />
      </section>

      {/* Row 2: Scan History + Quality + Codecs */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <section className="xl:col-span-6 oled-card rounded-xl p-4">
          <h2 className="text-sm font-semibold text-zinc-100 mb-1">Scan History & Throughput</h2>
          <p className="text-xs text-zinc-500 mb-2">Playable channels vs. verification speed (URLs/sec) over recent runs</p>
          <EChart option={scanHistoryOption} height={260} />
        </section>

        <section className="xl:col-span-3 oled-card rounded-xl p-4">
          <h2 className="text-sm font-semibold text-zinc-100 mb-1">Resolution Breakdown</h2>
          <p className="text-xs text-zinc-500 mb-2">Active stream video tiers</p>
          {(charts.qualities || []).length === 0 ? (
            <div className="h-[260px] flex items-center justify-center text-xs text-zinc-500">No active stream data yet</div>
          ) : (
            <EChart option={qualityOption} height={260} />
          )}
        </section>

        <section className="xl:col-span-3 oled-card rounded-xl p-4">
          <h2 className="text-sm font-semibold text-zinc-100 mb-1">Protocols & Codecs</h2>
          <p className="text-xs text-zinc-500 mb-2">Inner: Protocol · Outer: Codec</p>
          <EChart option={codecOption} height={260} />
        </section>
      </div>

      {/* Row 3: VOD Portal Speeds + Host Reliability */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <section className="xl:col-span-6 oled-card rounded-xl p-4">
          <h2 className="text-sm font-semibold text-zinc-100 mb-1">VOD Portal Throughput Benchmark</h2>
          <p className="text-xs text-zinc-500 mb-2">Measured download throughput (KB/s) per configured Xtream portal</p>
          <EChart option={portalOption} height={270} />
        </section>

        <section className="xl:col-span-6 oled-card rounded-xl p-4">
          <h2 className="text-sm font-semibold text-zinc-100 mb-1">Live TV Host Reliability</h2>
          <p className="text-xs text-zinc-500 mb-2">HTTP probe success rate (%) across active source hosts</p>
          <EChart option={hostOption} height={270} />
        </section>
      </div>

      {/* Row 4: Top Genres (Live TV + Movies + TV Shows) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <section className="xl:col-span-4 oled-card rounded-xl p-4">
          <h2 className="text-sm font-semibold text-zinc-100 mb-2">Top Live TV Categories</h2>
          <EChart option={liveGenresOption} height={260} />
        </section>

        <section className="xl:col-span-4 oled-card rounded-xl p-4">
          <h2 className="text-sm font-semibold text-zinc-100 mb-2">Top VOD Movie Genres</h2>
          <EChart option={movieGenresOption} height={260} />
        </section>

        <section className="xl:col-span-4 oled-card rounded-xl p-4">
          <h2 className="text-sm font-semibold text-zinc-100 mb-2">Top TV Show Genres</h2>
          {(charts.vodTopSeriesGenres || []).length === 0 ? (
            <div className="h-[260px] flex items-center justify-center text-xs text-zinc-500">No TV Show genre data yet</div>
          ) : (
            <EChart option={seriesGenresOption} height={260} />
          )}
        </section>
      </div>

      {/* Row 5: 0–10 Provider & Group Health Scorecard */}
      {((charts?.providerScores || []).length > 0 || (charts?.groupScores || []).length > 0) && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          {[
            { title: 'Provider Health Scorecard (0–10)', sub: '25% Latency · 40% Alive Ratio · 35% HD/HEVC Quality', rows: charts.providerScores || [] },
            { title: 'Channel Group Health Scorecard (0–10)', sub: 'Composite quality & reliability per live category', rows: charts.groupScores || [] }
          ].map((panel) => (
            <section key={panel.title} className="xl:col-span-6 oled-card rounded-xl p-4">
              <div className="mb-3">
                <h2 className="text-sm font-semibold text-zinc-100">{panel.title}</h2>
                <p className="text-xs text-zinc-500">{panel.sub}</p>
              </div>
              {panel.rows.length === 0 ? (
                <div className="py-8 text-center text-xs text-zinc-500">Not enough source data yet</div>
              ) : (
                <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
                  {panel.rows.slice(0, 12).map((row) => {
                    const gradeColor =
                      row.score >= 8
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                        : row.score >= 6
                          ? 'border-sky-500/40 bg-sky-500/15 text-sky-300'
                          : row.score >= 4.5
                            ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                            : 'border-rose-500/40 bg-rose-500/15 text-rose-300';
                    return (
                      <div
                        key={row.key}
                        className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.06] bg-black/60 px-3 py-2 text-xs"
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <span className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border font-mono text-[11px] font-bold ${gradeColor}`}>
                            {row.grade}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="font-medium text-zinc-200 truncate">{row.key}</div>
                            <div className="text-[10px] font-mono text-zinc-500 truncate">
                              {row.alive}/{row.total} alive ({row.alivePct}%) · {row.hdPct}% HD+
                              {row.medianLatencyMs ? ` · ${row.medianLatencyMs}ms` : ''}
                              {row.mismatches > 0 ? ` · ${row.mismatches} mismatch` : ''}
                            </div>
                          </div>
                        </div>
                        <div className="shrink-0 flex items-center gap-2">
                          <div className="hidden sm:block h-1.5 w-16 rounded-full bg-zinc-900 overflow-hidden">
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${Math.min(100, row.score * 10)}%`,
                                backgroundColor: row.score >= 8 ? '#34d399' : row.score >= 6 ? '#38bdf8' : row.score >= 4.5 ? '#fbbf24' : '#f43f5e'
                              }}
                            />
                          </div>
                          <span className="font-mono font-bold tabular-nums text-zinc-100 w-8 text-right">
                            {row.score.toFixed(1)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          ))}
        </div>
      )}

      {(charts?.topErrors || []).length > 0 && (
        <section className="oled-card rounded-xl p-4">
          <h2 className="text-sm font-semibold text-zinc-100 mb-2">Failure Signature Distribution (Click to Filter Probe Lab)</h2>
          <div className="flex flex-wrap gap-2">
            {charts!.topErrors.slice(0, 12).map((e, i) => (
              <button
                key={i}
                onClick={() => onErrorClick(e.error)}
                className="inline-flex items-center gap-2 rounded-lg border border-white/[0.08] bg-black px-3 py-1.5 text-xs text-zinc-300 hover:border-rose-500/40 hover:text-rose-200 transition cursor-pointer"
              >
                <span className="font-mono max-w-[260px] truncate">{e.error}</span>
                <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-mono text-rose-300">{e.count}</span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
