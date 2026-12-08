import { useMemo } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Film,
  Globe,
  Info,
  Layers,
  Radio,
  ShieldCheck,
  Tv
} from 'lucide-react';
import type { RelayTelemetry, StatusResponse, TabId, TelemetryChartsResponse } from '../types';
import { fmtNum, fmtRelativeTime } from '../lib/api';
import { TopologyDiagram } from '../components/TopologyDiagram';
import { ActiveStreamsPanel } from '../components/ActiveStreamsPanel';
import { EChart } from '../components/EChart';

interface OverviewViewProps {
  status: StatusResponse | null;
  charts: TelemetryChartsResponse | null;
  relay: RelayTelemetry | null;
  onNavigate: (tab: TabId) => void;
  onInsightAction: (action: NonNullable<StatusResponse['insights'][number]['action']>) => void;
  onErrorClick: (errorText: string) => void;
  onToast: (msg: string, level?: 'ok' | 'warn' | 'bad' | 'info') => void;
}

export function OverviewView({
  status,
  charts,
  relay,
  onNavigate,
  onInsightAction,
  onErrorClick,
  onToast
}: OverviewViewProps) {
  const counts = status?.counts;
  const vod = status?.vod;
  const funnel = charts?.funnel;

  const kpis = [
    {
      label: 'Live Channels',
      value: fmtNum(counts?.active_channels ?? 0),
      sub: `${fmtNum(counts?.active_sources ?? 0)} verified mirrors`,
      accent: 'text-emerald-400',
      icon: Tv,
      tab: 'livetv' as TabId
    },
    {
      label: 'Movies',
      value: fmtNum(status?.surfacing?.movies ?? 0),
      sub: status?.surfacing?.nsfwMovies ? `+ ${fmtNum(status.surfacing.nsfwMovies)} adult` : 'SQLite FTS5',
      accent: 'text-sky-400',
      icon: Film,
      tab: 'vod' as TabId
    },
    {
      label: 'TV Shows',
      value: fmtNum(status?.surfacing?.series ?? 0),
      sub: `${fmtNum(vod?.portals ?? 0)} fast VOD portals`,
      accent: 'text-indigo-400',
      icon: Layers,
      tab: 'vod' as TabId
    },
    {
      label: 'Total Indexed',
      value: fmtNum(counts?.total_sources ?? 0),
      sub: `${fmtNum(counts?.playable_sources ?? 0)} playable`,
      accent: 'text-zinc-100',
      icon: Radio,
      tab: 'sources' as TabId
    },
    {
      label: 'VOD Portals',
      value: fmtNum(vod?.portals ?? 0),
      sub: vod?.portalTelemetry?.[0]?.kbPerSec
        ? `Top ${fmtNum(vod.portalTelemetry[0].kbPerSec)} KB/s`
        : 'Xtream API',
      accent: 'text-fuchsia-400',
      icon: Globe,
      tab: 'portals' as TabId
    },
    {
      label: 'System Health',
      value: (status?.health?.overall || 'OK').toUpperCase(),
      sub: status?.tunnel?.host ? `Tunnel active` : 'Local loopback',
      accent: status?.health?.overall === 'down' ? 'text-rose-400' : 'text-emerald-400',
      icon: ShieldCheck,
      tab: 'services' as TabId
    }
  ];

  const funnelOption = useMemo(() => {
    const f = funnel || { total: 0, reachablePlus: 0, validMediaPlus: 0, playable: 0, active: 0 };
    return {
      grid: { left: 108, right: 48, top: 10, bottom: 10 },
      xAxis: { type: 'value' as const, show: false },
      yAxis: {
        type: 'category' as const,
        inverse: true,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: '#d4d4d8', fontSize: 12 },
        data: ['Ingested', 'Reachable', 'Valid Media', 'Playable', 'Active Served']
      },
      series: [
        {
          type: 'bar' as const,
          barWidth: 18,
          showBackground: true,
          backgroundStyle: { color: '#111217', borderRadius: 6 },
          itemStyle: { borderRadius: 6 },
          label: { show: true, position: 'right' as const, color: '#e4e4e7', fontSize: 11, fontFamily: 'JetBrains Mono' },
          data: [
            { value: f.total, itemStyle: { color: '#52525b' } },
            { value: f.reachablePlus, itemStyle: { color: '#38bdf8' } },
            { value: f.validMediaPlus, itemStyle: { color: '#6366f1' } },
            { value: f.playable, itemStyle: { color: '#10b981' } },
            { value: f.active, itemStyle: { color: '#22c55e' } }
          ]
        }
      ]
    };
  }, [funnel]);

  const severityStyles = (sev: string) => {
    if (sev === 'critical') return 'border-rose-500/40 bg-rose-500/8 text-rose-200';
    if (sev === 'warn') return 'border-amber-500/35 bg-amber-500/8 text-amber-200';
    if (sev === 'ok') return 'border-emerald-500/35 bg-emerald-500/8 text-emerald-200';
    return 'border-sky-500/30 bg-sky-500/8 text-sky-200';
  };

  const SeverityIcon = ({ sev }: { sev: string }) => {
    if (sev === 'critical') return <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />;
    if (sev === 'warn') return <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />;
    if (sev === 'ok') return <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />;
    return <Info className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />;
  };

  return (
    <div className="space-y-5">
      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3">
        {!status
          ? Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="oled-card h-24 rounded-xl animate-pulse" />
            ))
          : kpis.map((k) => {
              const Icon = k.icon;
              return (
                <button
                  key={k.label}
                  onClick={() => onNavigate(k.tab)}
                  className="oled-card oled-card-interactive group text-left rounded-xl p-4 cursor-pointer"
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[11px] font-medium text-zinc-400">{k.label}</span>
                    <Icon className="w-4 h-4 text-zinc-600 group-hover:text-sky-400 transition" />
                  </div>
                  <div className={`text-2xl font-bold tracking-tight font-mono tabular-nums ${k.accent}`}>{k.value}</div>
                  <div className="mt-1 text-[11px] text-zinc-500 truncate">{k.sub}</div>
                </button>
              );
            })}
      </div>

      {/* Live Active Streams & Multiplex Relay */}
      <ActiveStreamsPanel relay={relay} onToast={onToast} />

      {/* Live Pipeline Topology */}
      <section className="oled-card rounded-xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Live System Pipeline Topology</h2>
            <p className="text-xs text-zinc-500">Click any stage to jump directly to its control view</p>
          </div>
          <button
            onClick={() => onNavigate('analytics')}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-xs text-sky-300 hover:bg-zinc-900 transition cursor-pointer"
          >
            Full Sankey & Charts
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>
        <TopologyDiagram topology={charts?.topology || null} onNavigate={onNavigate} />
      </section>

      {/* Insights + Verification Funnel */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <section className="xl:col-span-7 oled-card rounded-xl p-4">
          <h2 className="text-sm font-semibold text-zinc-100 mb-3">Smart Insights &amp; Recommendations</h2>
          {(status?.insights || []).length === 0 ? (
            <div className="py-10 text-center text-xs text-zinc-500">
              {status ? 'All systems nominal — no warnings or action items.' : 'Loading diagnostics…'}
            </div>
          ) : (
            <div className="space-y-2.5">
              {(status?.insights || []).map((ins, i) => (
                <div
                  key={i}
                  className={`flex flex-wrap items-start justify-between gap-3 rounded-lg border p-3 ${severityStyles(
                    ins.severity
                  )}`}
                >
                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    <SeverityIcon sev={ins.severity} />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold">{ins.title}</div>
                      <div className="text-[11px] opacity-80 mt-0.5">{ins.detail}</div>
                    </div>
                  </div>
                  {ins.action && (
                    <button
                      onClick={() => onInsightAction(ins.action!)}
                      className="shrink-0 rounded-md border border-current/30 bg-black/40 px-2.5 py-1 text-[11px] font-semibold hover:bg-black/70 transition cursor-pointer"
                    >
                      {ins.action.label}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="xl:col-span-5 oled-card rounded-xl p-4">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-semibold text-zinc-100">4-Stage Verification Funnel</h2>
            <span className="text-[11px] font-mono text-zinc-500">
              {funnel?.total ? `${Math.round(((funnel.active || 0) / funnel.total) * 100)}% served` : '—'}
            </span>
          </div>
          <EChart option={funnelOption} height={210} />
        </section>
      </div>

      {/* Top Failure Reasons + Recent Activity */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <section className="xl:col-span-6 oled-card rounded-xl p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-zinc-100">Top Failure Reasons</h2>
            <span className="text-[11px] text-zinc-500">Click to inspect in Probe Lab</span>
          </div>
          {(charts?.topErrors || []).length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-500">No failure signatures recorded</div>
          ) : (
            <div className="space-y-1.5">
              {(charts?.topErrors || []).slice(0, 8).map((err, idx) => (
                <button
                  key={idx}
                  onClick={() => onErrorClick(err.error)}
                  className="flex w-full items-center justify-between gap-3 rounded-lg border border-zinc-900 bg-zinc-950/60 px-3 py-2 text-left hover:border-rose-500/40 hover:bg-rose-500/5 transition cursor-pointer"
                >
                  <span className="text-xs text-zinc-300 truncate font-mono">{err.error}</span>
                  <span className="shrink-0 rounded-full bg-rose-500/15 border border-rose-500/30 px-2 py-0.5 text-[11px] font-mono text-rose-300">
                    {fmtNum(err.count)}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="xl:col-span-6 oled-card rounded-xl p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-zinc-100">Live Activity Feed</h2>
            <button
              onClick={() => onNavigate('services')}
              className="text-[11px] text-sky-400 hover:underline cursor-pointer"
            >
              View System Logs
            </button>
          </div>
          <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
            {(status?.activity || []).length === 0 ? (
              <div className="py-10 text-center text-xs text-zinc-500">No recent activity logged yet.</div>
            ) : (
              (status?.activity || []).slice(0, 14).map((a, idx) => (
                <div
                  key={a.id ?? idx}
                  className="flex items-start justify-between gap-3 rounded-lg border border-white/[0.06] bg-black/50 px-3 py-2 text-xs"
                >
                  <div className="flex items-start gap-2 min-w-0">
                    <span
                      className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                        a.level === 'ok'
                          ? 'bg-emerald-400'
                          : a.level === 'bad'
                            ? 'bg-rose-400'
                            : a.level === 'warn'
                              ? 'bg-amber-400'
                              : 'bg-sky-400'
                      }`}
                    />
                    <span className="text-zinc-300 break-words">{a.message}</span>
                  </div>
                  <span className="shrink-0 text-[10px] font-mono text-zinc-500">{fmtRelativeTime(a.at)}</span>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
