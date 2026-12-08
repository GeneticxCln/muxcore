import { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import { AlertTriangle, Cpu, ExternalLink, Play, X } from 'lucide-react';
import { apiFetch, getApiBase, getStoredToken } from '../lib/api';

export interface PreviewTarget {
  kind: 'live' | 'movie' | 'episode';
  id: string;
  title: string;
  subtitle?: string;
}

interface HlsPreviewModalProps {
  target: PreviewTarget | null;
  onClose: () => void;
  onToast: (msg: string, level?: 'ok' | 'warn' | 'bad' | 'info') => void;
}

export function HlsPreviewModal({ target, onClose, onToast }: HlsPreviewModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [remuxMode, setRemuxMode] = useState(false);
  const [remuxLoading, setRemuxLoading] = useState(false);
  const [launching, setLaunching] = useState<'mpv' | 'vlc' | null>(null);

  const targetId = target?.id || null;
  const targetKind = target?.kind || null;

  useEffect(() => {
    setRemuxMode(false);
    setRemuxLoading(false);
  }, [targetId, targetKind]);

  const handleClose = useCallback(() => {
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!targetId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [targetId, handleClose]);

  useEffect(() => {
    if (!targetId || !targetKind) return;
    setError(null);
    const video = videoRef.current;
    if (!video) return;

    const base = getApiBase();
    const token = getStoredToken();
    const pass = encodeURIComponent(token || 'local');
    const url =
      targetKind === 'live'
        ? remuxMode
          ? `${base}/api/preview/hls/${encodeURIComponent(targetId)}/index.m3u8`
          : `${base}/live/local/${pass}/${encodeURIComponent(targetId)}.m3u8`
        : targetKind === 'movie'
          ? `${base}/movie/local/${pass}/${encodeURIComponent(targetId)}.mp4`
          : `${base}/series/local/${pass}/${encodeURIComponent(targetId)}.mp4`;

    let hls: Hls | null = null;
    if (remuxMode) setRemuxLoading(true);

    if (targetKind === 'live' && Hls.isSupported()) {
      hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        maxBufferLength: 15,
        xhrSetup: (xhr) => {
          if (token) xhr.setRequestHeader('x-admin-token', token);
        }
      });
      hls.loadSource(url);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        setRemuxLoading(false);
        video.play().catch(() => {});
      });
      hls.on(Hls.Events.ERROR, (_ev, data) => {
        if (data.fatal) {
          setRemuxLoading(false);
          if (!remuxMode) {
            setError(
              `Direct browser playback failed (${data.details || data.type}) — click "Web Remux (FFmpeg)" below to convert MPEG-TS/AC3 to browser HLS on the fly, or open in MPV/VLC.`
            );
          } else {
            setError(
              `FFmpeg Web-Remux could not start this stream (${data.details || data.type}). Launch MPV or VLC for direct hardware decoding.`
            );
          }
        }
      });
    } else {
      video.src = url;
      video.play().catch(() => {});
      video.onerror = () => {
        setRemuxLoading(false);
        setError(
          'Browser HTML5 player cannot decode this container/codec (common for MKV/HEVC/AC3). Use Launch MPV or VLC below!'
        );
      };
    }

    return () => {
      if (hls) hls.destroy();
      if (video) {
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
      if (targetKind === 'live' && remuxMode) {
        apiFetch(`/api/preview/hls/${encodeURIComponent(targetId)}`, { method: 'DELETE' }).catch(() => {});
      }
    };
  }, [targetId, targetKind, remuxMode]);

  if (!target) return null;

  const launchNative = async (player: 'mpv' | 'vlc') => {
    setLaunching(player);
    try {
      await apiFetch('/api/play-external', {
        method: 'POST',
        json: { player, kind: target.kind, id: target.id, title: target.title }
      });
      onToast(`Launched ${player.toUpperCase()} for "${target.title}"`, 'ok');
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setLaunching(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-sm p-4"
      onClick={handleClose}
    >
      <div
        className="oled-card w-full max-w-4xl rounded-xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] px-5 py-3.5">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-zinc-100 truncate">{target.title}</h3>
            {target.subtitle && <p className="text-xs text-zinc-400 truncate">{target.subtitle}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {target.kind === 'live' && (
              <button
                onClick={() => setRemuxMode((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                  remuxMode
                    ? 'border-amber-400/45 bg-amber-500/15 text-amber-300'
                    : 'border-white/[0.1] bg-black text-zinc-300 hover:border-amber-400/40 hover:text-amber-300'
                }`}
                title="Remux MPEG-TS / AC3 to browser-compatible HLS/AAC via local FFmpeg"
              >
                <Cpu className="w-3.5 h-3.5" />
                {remuxMode ? 'FFmpeg Remux: ON' : 'Web Remux (FFmpeg)'}
              </button>
            )}
            <button
              onClick={() => launchNative('mpv')}
              disabled={launching !== null}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500/15 border border-sky-500/40 px-3 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/25 transition cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              {launching === 'mpv' ? 'Launching…' : 'Open in MPV'}
            </button>
            <button
              onClick={() => launchNative('vlc')}
              disabled={launching !== null}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/40 px-3 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/25 transition cursor-pointer"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              {launching === 'vlc' ? 'Launching…' : 'Open in VLC'}
            </button>
            <button
              onClick={handleClose}
              className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100 transition cursor-pointer"
              aria-label="Close preview"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="relative bg-black aspect-video w-full flex items-center justify-center">
          <video ref={videoRef} controls playsInline className="w-full h-full object-contain" />
          {remuxLoading && !error && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/80 text-xs text-amber-300 font-mono">
              <Cpu className="w-8 h-8 mb-2 animate-pulse" />
              Starting on-demand FFmpeg HLS/AAC remux…
            </div>
          )}
          {error && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/90 p-6 text-center">
              <AlertTriangle className="w-9 h-9 text-amber-400 mb-3" />
              <p className="text-sm text-zinc-200 max-w-md mb-4">{error}</p>
              <div className="flex flex-wrap items-center justify-center gap-3">
                {target.kind === 'live' && !remuxMode && (
                  <button
                    onClick={() => setRemuxMode(true)}
                    className="rounded-lg bg-amber-400 px-4 py-2 text-xs font-semibold text-black hover:bg-amber-300 transition cursor-pointer"
                  >
                    Try FFmpeg Web-Remux
                  </button>
                )}
                <button
                  onClick={() => launchNative('mpv')}
                  className="rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-black hover:bg-sky-400 transition cursor-pointer"
                >
                  Launch in MPV
                </button>
                <button
                  onClick={() => launchNative('vlc')}
                  className="rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-semibold text-zinc-200 hover:bg-zinc-800 transition cursor-pointer"
                >
                  Launch in VLC
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
