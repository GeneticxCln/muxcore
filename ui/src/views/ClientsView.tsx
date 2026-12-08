import { useEffect, useState } from 'react';
import { Copy, Download, ExternalLink, Eye, EyeOff, MonitorPlay, RadioTower, Tv, Zap } from 'lucide-react';
import type { StatusResponse } from '../types';
import { apiFetch, copyToClipboard, downloadWithAuth, fmtNum, getBootstrapMeta, getStoredToken } from '../lib/api';

interface ClientsViewProps {
  status: StatusResponse | null;
  onToast: (msg: string, level?: 'ok' | 'warn' | 'bad' | 'info') => void;
}

interface HdhrDiscover {
  DeviceID: string;
  TunerCount: number;
  FirmwareVersion: string;
  LineupURL: string;
}

export function ClientsView({ status, onToast }: ClientsViewProps) {
  const [revealPass, setRevealPass] = useState(false);
  const [hdhrInfo, setHdhrInfo] = useState<{ discover: HdhrDiscover; lineupCount: number } | null>(null);

  useEffect(() => {
    Promise.all([
      apiFetch<HdhrDiscover>('/discover.json'),
      apiFetch<Array<unknown>>('/lineup.json')
    ])
      .then(([discover, lineup]) => setHdhrInfo({ discover, lineupCount: Array.isArray(lineup) ? lineup.length : 0 }))
      .catch(() => {});
  }, []);

  const meta = getBootstrapMeta();
  const storedToken = getStoredToken();
  const xtreamPass = storedToken || 'local';
  const xtreamHost = meta.serverBase;
  const m3uUrl = `${meta.serverBase}/get.php?username=local&password=${encodeURIComponent(xtreamPass)}&type=m3u_plus&output=ts`;
  const xmltvUrl = storedToken
    ? `${meta.serverBase}/xmltv.php?username=local&password=${encodeURIComponent(storedToken)}`
    : `${meta.serverBase}/xmltv.php`;
  const tunnelUrl = status?.tunnel?.manifestUrl || null;

  const liveCount = status?.surfacing?.liveChannels ?? 0;
  const moviesCount = status?.surfacing?.movies ?? 0;
  const seriesCount = status?.surfacing?.series ?? 0;

  const copy = async (val: string, label: string) => {
    await copyToClipboard(val);
    onToast(`Copied ${label}`, 'ok');
  };

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Stremio */}
        <section className="oled-card oled-card-interactive flex flex-col justify-between rounded-xl p-5 space-y-4">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-sky-400">
              <Zap className="w-5 h-5" />
              <h2 className="text-base font-bold text-zinc-100">Stremio</h2>
            </div>
            <p className="text-xs text-zinc-400">
              Serves {fmtNum(liveCount)} Live TV channels, {fmtNum(moviesCount)} Movies,
              and {fmtNum(seriesCount)} TV Shows with signed failover relay &amp; live EPG.
            </p>
            <div className="rounded-lg border border-white/[0.06] bg-black p-2.5 font-mono text-[11px] text-zinc-300 break-all">
              {meta.manifestHttp}
            </div>
          </div>

          <div className="space-y-2">
            <a
              href={meta.manifestStremio}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-sky-500 py-2 text-xs font-semibold text-black hover:bg-sky-400 transition"
            >
              <ExternalLink className="w-3.5 h-3.5" /> Install Local Add-on in Stremio
            </a>
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => copy(meta.manifestHttp, 'Local Stremio Manifest')}
                className="flex items-center justify-center gap-1 rounded-lg border border-white/[0.08] bg-black py-1.5 text-xs text-zinc-300 hover:bg-white/[0.06] cursor-pointer"
              >
                <Copy className="w-3 h-3" /> Copy Local
              </button>
              <button
                disabled={!tunnelUrl}
                onClick={() => tunnelUrl && copy(tunnelUrl, 'Public HTTPS Manifest')}
                className="flex items-center justify-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/10 py-1.5 text-xs text-emerald-300 disabled:opacity-40 hover:bg-emerald-500/20 cursor-pointer"
              >
                <Copy className="w-3 h-3" /> Copy HTTPS
              </button>
            </div>
          </div>
        </section>

        {/* Kodi 20/21 Native OLED Add-on */}
        <section className="oled-card oled-card-interactive flex flex-col justify-between rounded-xl p-5 space-y-4">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-emerald-400">
              <MonitorPlay className="w-5 h-5" />
              <h2 className="text-base font-bold text-zinc-100">Kodi 20/21 OLED Add-on</h2>
            </div>
            <p className="text-xs text-zinc-400">
              Native <code className="text-zinc-200">plugin.video.doc.iptv</code> with custom full-screen OLED sidebar UI,
              live search, seasons/episodes browser, and auto-sync after every scan.
            </p>
            <ol className="list-decimal list-inside text-[11px] text-zinc-400 space-y-1 pt-1">
              <li>Download the .zip below</li>
              <li>In Kodi: Add-ons → Install from zip file</li>
              <li>Open Video Add-ons → Doc M3U IPTV</li>
            </ol>
          </div>

          <div className="space-y-2">
            <button
              type="button"
              onClick={async () => {
                try {
                  await downloadWithAuth('/api/kodi-addon.zip', 'plugin.video.doc.iptv.zip');
                } catch (err) {
                  onToast((err as Error).message, 'bad');
                }
              }}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-500 py-2 text-xs font-semibold text-black hover:bg-emerald-400 transition cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" /> Download plugin.video.doc.iptv.zip
            </button>
            <button
              onClick={() => copy('plugin://plugin.video.doc.iptv/?action=live', 'Kodi Widget Path')}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.08] bg-black py-1.5 text-xs text-zinc-300 hover:bg-white/[0.06] cursor-pointer"
            >
              <Copy className="w-3 h-3" /> Copy Kodi Live TV Widget URI
            </button>
          </div>
        </section>

        {/* IPTVnator / TiviMate / Xtream Codes */}
        <section className="oled-card oled-card-interactive flex flex-col justify-between rounded-xl p-5 space-y-4">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-indigo-400">
              <Tv className="w-5 h-5" />
              <h2 className="text-base font-bold text-zinc-100">IPTVnator / TiviMate (Xtream API)</h2>
            </div>
            <p className="text-xs text-zinc-400">
              Built-in local Xtream Codes API v2 server serving {fmtNum(liveCount)} Live TV + {fmtNum(moviesCount)} Movies +{' '}
              {fmtNum(seriesCount)} Shows + EPG directly from SQLite.
            </p>
            <div className="rounded-lg border border-white/[0.06] bg-black p-3 font-mono text-[11px] space-y-1 text-zinc-300">
              <div className="truncate"><span className="text-zinc-500">Server:</span> {xtreamHost}</div>
              <div><span className="text-zinc-500">Username:</span> local</div>
              <div className="flex items-center justify-between gap-2">
                <span className="truncate">
                  <span className="text-zinc-500">Password:</span>{' '}
                  {storedToken ? (revealPass ? storedToken : '••••••••••••') : 'local'}
                </span>
                {storedToken && (
                  <button
                    onClick={() => setRevealPass((v) => !v)}
                    className="text-zinc-500 hover:text-zinc-200 cursor-pointer"
                    title={revealPass ? 'Hide token' : 'Reveal token'}
                  >
                    {revealPass ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() => copy(xtreamHost, 'Xtream Server URL')}
              className="flex items-center justify-center gap-1 rounded-lg bg-indigo-500/20 border border-indigo-500/40 py-2 text-xs font-semibold text-indigo-300 hover:bg-indigo-500/30 cursor-pointer"
            >
              <Copy className="w-3 h-3" /> Copy Server
            </button>
            <button
              onClick={() => copy(m3uUrl, 'M3U Plus URL')}
              className="flex items-center justify-center gap-1 rounded-lg border border-white/[0.08] bg-black py-2 text-xs text-zinc-300 hover:bg-white/[0.06] cursor-pointer"
            >
              <Copy className="w-3 h-3" /> Copy M3U+
            </button>
          </div>
        </section>

        {/* Plex / Jellyfin / Emby (HDHomeRun Tuner) */}
        <section className="oled-card oled-card-interactive flex flex-col justify-between rounded-xl p-5 space-y-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-amber-400">
                <RadioTower className="w-5 h-5" />
                <h2 className="text-base font-bold text-zinc-100">Plex / Jellyfin / Emby (HDHomeRun)</h2>
              </div>
              {hdhrInfo && (
                <span className="rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2 py-0.5 text-[10px] font-mono text-emerald-300">
                  ID {hdhrInfo.discover.DeviceID} · {hdhrInfo.lineupCount} ch
                </span>
              )}
            </div>
            <p className="text-xs text-zinc-400">
              Built-in HDHomeRun tuner emulation (<code className="text-zinc-200">/discover.json</code> &amp;{' '}
              <code className="text-zinc-200">/lineup.json</code>, {hdhrInfo?.discover.TunerCount ?? 8} tuners) + unified{' '}
              <code className="text-zinc-200">/xmltv.php</code> EPG for native Live TV &amp; DVR.
            </p>
            <div className="rounded-lg border border-white/[0.06] bg-black p-3 font-mono text-[11px] space-y-1 text-zinc-300">
              <div className="truncate"><span className="text-zinc-500">Tuner URL:</span> {xtreamHost}</div>
              <div className="truncate"><span className="text-zinc-500">XMLTV EPG:</span> {xmltvUrl}</div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() => copy(xtreamHost, 'HDHomeRun Tuner URL')}
              className="flex items-center justify-center gap-1 rounded-lg bg-amber-500/20 border border-amber-500/40 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/30 cursor-pointer"
            >
              <Copy className="w-3 h-3" /> Copy Tuner URL
            </button>
            <button
              onClick={() => copy(xmltvUrl, 'XMLTV EPG URL')}
              className="flex items-center justify-center gap-1 rounded-lg border border-white/[0.08] bg-black py-2 text-xs text-zinc-300 hover:bg-white/[0.06] cursor-pointer"
            >
              <Copy className="w-3 h-3" /> Copy XMLTV
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
