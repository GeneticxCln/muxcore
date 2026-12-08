import type { TabId, TelemetryChartsResponse } from '../types';
import { fmtNum, getBootstrapMeta } from '../lib/api';

interface TopologyDiagramProps {
  topology: TelemetryChartsResponse['topology'] | null;
  onNavigate: (tab: TabId) => void;
}

interface NodeDef {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  subtitle: string;
  badge: string;
  accent: string;
  dotColor: string;
  tab: TabId;
  active?: boolean;
}

export function TopologyDiagram({ topology, onNavigate }: TopologyDiagramProps) {
  const t = topology || {
    liveChannels: 0,
    liveStreams: 0,
    totalSources: 0,
    movies: 0,
    series: 0,
    vodPortals: 0,
    scannerRunning: false,
    relayEnabled: true,
    epgEnabled: true,
    proxyOk: true,
    tunnelOk: false,
    tunnelHost: null,
    kodiZipReady: true
  };

  const localPort = (() => {
    try {
      const u = new URL(getBootstrapMeta().serverBase);
      return u.port || (u.protocol === 'https:' ? '443' : '80');
    } catch {
      return '7000';
    }
  })();

  const nodes: NodeDef[] = [
    {
      id: 'docs',
      x: 18,
      y: 28,
      w: 170,
      h: 74,
      title: 'doc/ Ingest',
      subtitle: `${fmtNum(t.totalSources)} URLs indexed`,
      badge: 'M3U · TXT · DOCX',
      accent: '#38bdf8',
      dotColor: '#38bdf8',
      tab: 'docs'
    },
    {
      id: 'portals',
      x: 18,
      y: 138,
      w: 170,
      h: 74,
      title: 'VOD Portals',
      subtitle: `${fmtNum(t.vodPortals)} fast Xtream nodes`,
      badge: `${fmtNum(t.movies + t.series)} titles`,
      accent: '#a855f7',
      dotColor: t.vodPortals > 0 ? '#a855f7' : '#71717a',
      tab: 'portals'
    },
    {
      id: 'verifier',
      x: 256,
      y: 28,
      w: 188,
      h: 74,
      title: '4-Stage Verifier',
      subtitle: t.scannerRunning ? 'Scanning live now…' : 'HTTP · Sniff · FFmpeg',
      badge: t.scannerRunning ? 'ACTIVE' : 'IDLE',
      accent: t.scannerRunning ? '#f59e0b' : '#10b981',
      dotColor: t.scannerRunning ? '#f59e0b' : '#10b981',
      tab: 'scans',
      active: t.scannerRunning
    },
    {
      id: 'storage',
      x: 256,
      y: 138,
      w: 188,
      h: 74,
      title: 'SQLite + FTS5',
      subtitle: `${fmtNum(t.liveChannels)} Live · ${fmtNum(t.movies)} Mov`,
      badge: `${fmtNum(t.series)} Series`,
      accent: '#38bdf8',
      dotColor: '#10b981',
      tab: 'vod'
    },
    {
      id: 'relay',
      x: 514,
      y: 82,
      w: 192,
      h: 78,
      title: 'Signed Failover Relay',
      subtitle: t.relayEnabled ? `Active · ${fmtNum(t.liveStreams)} mirrors` : 'Direct mode',
      badge: t.epgEnabled ? 'HLS + EPG ON' : 'HLS RELAY',
      accent: '#10b981',
      dotColor: t.relayEnabled ? '#10b981' : '#f59e0b',
      tab: 'livetv'
    },
    {
      id: 'clients',
      x: 758,
      y: 20,
      w: 224,
      h: 62,
      title: 'Stremio · Kodi',
      subtitle: t.kodiZipReady ? `Local :${localPort} · Kodi Add-on` : `Local :${localPort} API`,
      badge: 'CLIENTS',
      accent: '#38bdf8',
      dotColor: '#10b981',
      tab: 'clients'
    },
    {
      id: 'proxy',
      x: 758,
      y: 94,
      w: 224,
      h: 58,
      title: 'Local Proxy :7100',
      subtitle: t.proxyOk === false ? 'Check service status' : 'Forwarding + TLS guard',
      badge: t.proxyOk === false ? 'DOWN' : 'ONLINE',
      accent: t.proxyOk === false ? '#ef4444' : '#10b981',
      dotColor: t.proxyOk === false ? '#ef4444' : '#10b981',
      tab: 'services'
    },
    {
      id: 'tunnel',
      x: 758,
      y: 164,
      w: 224,
      h: 58,
      title: 'HTTPS Tunnel',
      subtitle: t.tunnelHost || 'Local-only mode',
      badge: t.tunnelOk ? 'CONNECTED' : 'OFFLINE',
      accent: t.tunnelOk ? '#10b981' : '#71717a',
      dotColor: t.tunnelOk ? '#10b981' : '#71717a',
      tab: 'services'
    }
  ];

  const edges = [
    { d: 'M 188 65 C 222 65, 222 65, 256 65', color: '#38bdf8', animated: t.scannerRunning },
    { d: 'M 188 175 C 222 175, 222 175, 256 175', color: '#a855f7', animated: false },
    { d: 'M 350 102 L 350 138', color: '#10b981', animated: t.scannerRunning },
    { d: 'M 444 65 C 480 65, 480 112, 514 112', color: '#10b981', animated: true },
    { d: 'M 444 175 C 480 175, 480 132, 514 132', color: '#38bdf8', animated: true },
    { d: 'M 706 108 C 734 108, 734 51, 758 51', color: '#38bdf8', animated: true },
    { d: 'M 706 121 C 734 121, 734 123, 758 123', color: '#10b981', animated: t.proxyOk !== false },
    { d: 'M 706 134 C 734 134, 734 193, 758 193', color: t.tunnelOk ? '#10b981' : '#3f3f46', animated: t.tunnelOk }
  ];

  return (
    <div className="w-full overflow-x-auto">
      <svg
        viewBox="0 0 1000 242"
        className="w-full min-w-[720px] h-auto select-none"
        role="img"
        aria-label="Live System Pipeline Topology"
      >
        <defs>
          <style>{`
            @keyframes flowDash {
              from { stroke-dashoffset: 24; }
              to { stroke-dashoffset: 0; }
            }
            .edge-flow {
              stroke-dasharray: 6 6;
              animation: flowDash 1.4s linear infinite;
            }
          `}</style>
          <radialGradient id="nodeGlow" cx="50%" cy="0%" r="90%">
            <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.14" />
            <stop offset="100%" stopColor="#090a0d" stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* Subtle OLED dot grid */}
        <pattern id="oledGrid" width="24" height="24" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r="0.8" fill="#1c1f26" />
        </pattern>
        <rect x="0" y="0" width="1000" height="242" rx="12" fill="#050507" stroke="#181a20" />
        <rect x="0" y="0" width="1000" height="242" rx="12" fill="url(#oledGrid)" />

        {/* Edges */}
        {edges.map((e, i) => (
          <g key={i}>
            <path d={e.d} fill="none" stroke={e.color} strokeOpacity="0.22" strokeWidth="2.5" />
            {e.animated && (
              <path
                d={e.d}
                fill="none"
                stroke={e.color}
                strokeOpacity="0.9"
                strokeWidth="2"
                className="edge-flow"
              />
            )}
          </g>
        ))}

        {/* Interactive Nodes */}
        {nodes.map((n) => (
          <g
            key={n.id}
            transform={`translate(${n.x}, ${n.y})`}
            onClick={() => onNavigate(n.tab)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onNavigate(n.tab);
              }
            }}
            tabIndex={0}
            role="button"
            aria-label={`${n.title}: ${n.subtitle}`}
            className="cursor-pointer group outline-none"
          >
            <rect
              width={n.w}
              height={n.h}
              rx="10"
              fill="#090a0d"
              stroke={n.active ? n.accent : '#23262f'}
              strokeWidth={n.active ? 1.6 : 1.1}
              className="transition-colors group-hover:stroke-sky-400/70 group-focus:stroke-sky-400"
            />
            <rect width={n.w} height={n.h} rx="10" fill="url(#nodeGlow)" opacity="0.45" />
            <rect x="0" y="10" width="3" height={n.h - 20} rx="1.5" fill={n.accent} />

            {/* Status Dot */}
            <circle cx="18" cy="22" r="4" fill={n.dotColor} />
            {n.active && (
              <circle cx="18" cy="22" r="7" fill="none" stroke={n.dotColor} strokeOpacity="0.45" strokeWidth="1.5" />
            )}

            {/* Title */}
            <text
              x="29"
              y="26"
              fill="#f4f4f5"
              fontSize="12.5"
              fontWeight="600"
              fontFamily="Inter, system-ui, sans-serif"
            >
              {n.title}
            </text>

            {/* Subtitle */}
            <text
              x="14"
              y="45"
              fill="#a1a1aa"
              fontSize="10.8"
              fontFamily="Inter, system-ui, sans-serif"
            >
              {n.subtitle.length > 27 ? `${n.subtitle.slice(0, 26)}…` : n.subtitle}
            </text>

            {/* Pill badge */}
            {n.h >= 66 ? (
              <text
                x="14"
                y={n.h - 10}
                fill={n.accent}
                fontSize="9.5"
                fontWeight="600"
                letterSpacing="0.06em"
                fontFamily="JetBrains Mono, monospace"
              >
                {n.badge}
              </text>
            ) : (
              <text
                x={n.w - 10}
                y="24"
                textAnchor="end"
                fill={n.accent}
                fontSize="9"
                fontWeight="700"
                letterSpacing="0.06em"
                fontFamily="JetBrains Mono, monospace"
              >
                {n.badge}
              </text>
            )}
          </g>
        ))}
      </svg>
    </div>
  );
}
