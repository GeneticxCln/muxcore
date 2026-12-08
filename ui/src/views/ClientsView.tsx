import { Copy, Download, ExternalLink, MonitorPlay, RadioTower, Tv, Zap } from 'lucide-react';
import type { StatusResponse } from '../types';
import { copyToClipboard, downloadWithAuth, fmtNum, getBootstrapMeta, getStoredToken } from '../lib/api';

interface ClientsViewProps {
  status: StatusResponse | null;
  onToast: (msg: string, level?: 'ok' | 'warn' | 'bad' | 'info') => void;
}

export function ClientsView({ status, onToast }: ClientsViewProps) {
  const meta = getBootstrapMeta();
  const storedToken = getStoredToken();
  const xtreamPass = storedToken || 'local';
  const xtreamHost = meta.serverBase;
  const m3uUrl = `${meta.serverBase}/get.php?username=local&password=${encodeURIComponent(xtreamPass)}&type=m3u_plus&output=ts`;
  const xmltvUrl = storedToken
    ? `${meta.serverBase}/xmltv.php?username=local&password=${encodeURIComponent(storedToken)}`
    : `${meta.serverBase}/xmltv.php`;
  const tunnelUrl = status?.tunnel?.manifestUrl || null;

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
              Serves {fmtNum(status?.surfacing?.liveChannels)} Live TV channels, {fmtNum(status?.surfacing?.movies)} Movies,
              and {fmtNum(status?.surfacing?.series)} TV Shows with signed failover relay & live EPG.
            </p>
            <div className="rounded-lg border border-zinc-900 bg-black p-2.5 font-mono text-[11px] text-zinc-300 break-all">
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
                className="flex items-center justify-center gap-1 rounded-lg border border-zinc-800 bg-black py-1.5 text-xs text-zinc-300 hover:bg-zinc-900 cursor-pointer"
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
              Native <code className="text-zinc-200">plugin.video.doc.iptv</code> (v1.1.1) with custom full-screen OLED sidebar UI,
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
              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-zinc-800 bg-black py-1.5 text-xs text-zinc-300 hover:bg-zinc-900 cursor-pointer"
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
              Built-in local Xtream Codes API v2 server serving Live TV + 80k Movies + 13k Shows + EPG directly from SQLite.
            </p>
            <div className="rounded-lg border border-zinc-900 bg-black p-3 font-mono text-[11px] space-y-1 text-zinc-300">
              <div><span className="text-zinc-500">Server:</span> {xtreamHost}</div>
              <div><span className="text-zinc-500">Username:</span> local</div>
              <div><span className="text-zinc-500">Password:</span> local <span className="text-zinc-600">(or ADMIN_TOKEN)</span></div>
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
              className="flex items-center justify-center gap-1 rounded-lg border border-zinc-800 bg-black py-2 text-xs text-zinc-300 hover:bg-zinc-900 cursor-pointer"
            >
              <Copy className="w-3 h-3" /> Copy M3U+
            </button>
          </div>
        </section>

        {/* Plex / Jellyfin / Emby (HDHomeRun Tuner) */}
        <section className="oled-card oled-card-interactive flex flex-col justify-between rounded-xl p-5 space-y-4">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-amber-400">
              <RadioTower className="w-5 h-5" />
              <h2 className="text-base font-bold text-zinc-100">Plex / Jellyfin / Emby (HDHomeRun)</h2>
            </div>
            <p className="text-xs text-zinc-400">
              Built-in HDHomeRun tuner emulation (<code className="text-zinc-200">/discover.json</code> &amp; <code className="text-zinc-200">/lineup.json</code>) + unified <code className="text-zinc-200">/xmltv.php</code> EPG for native Live TV &amp; DVR.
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
              className="flex items-center justify-center gap-1 rounded-lg border border-zinc-800 bg-black py-2 text-xs text-zinc-300 hover:bg-zinc-900 cursor-pointer"
            >
              <Copy className="w-3 h-3" /> Copy XMLTV
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
