import { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import { ExternalLink, Play, X, AlertTriangle } from 'lucide-react';
import { apiFetch, getApiBase } from '../lib/api';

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
  const [launching, setLaunching] = useState<'mpv' | 'vlc' | null>(null);

  useEffect(() => {
    if (!target) return;
    setError(null);
    const video = videoRef.current;
    if (!video) return;

    const base = getApiBase();
    const pass = encodeURIComponent(localStorage.getItem('doc_iptv_admin_token') || 'local');
    const url =
      target.kind === 'live'
        ? `${base}/live/local/${pass}/${encodeURIComponent(target.id)}.m3u8`
        : target.kind === 'movie'
          ? `${base}/movie/local/${pass}/${encodeURIComponent(target.id)}.mp4`
          : `${base}/series/local/${pass}/${encodeURIComponent(target.id)}.mp4`;

    let hls: Hls | null = null;

    if (target.kind === 'live' && Hls.isSupported()) {
      hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        maxBufferLength: 15
      });
      hls.loadSource(url);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        video.play().catch(() => {});
      });
      hls.on(Hls.Events.ERROR, (_ev, data) => {
        if (data.fatal) {
          setError(
            `Browser HLS preview cannot decode this stream (${data.details || data.type}). Many IPTV streams use HEVC, AC3, or raw MPEG-TS — launch in MPV or VLC below for full hardware playback.`
          );
        }
      });
    } else {
      video.src = url;
      video.play().catch(() => {});
      video.onerror = () => {
        setError(
          'Browser HTML5 player cannot decode this container/codec (common for MKV/HEVC/AC3). Use Launch MPV or VLC below!'
        );
      };
    }

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);

    return () => {
      window.removeEventListener('keydown', onKey);
      if (hls) hls.destroy();
      if (video) {
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
    };
  }, [target, onClose]);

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
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl rounded-xl border border-zinc-800 bg-[#090a0d] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-zinc-800/80 px-5 py-3.5">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-zinc-100 truncate">{target.title}</h3>
            {target.subtitle && <p className="text-xs text-zinc-400 truncate">{target.subtitle}</p>}
          </div>
          <div className="flex items-center gap-2 shrink-0">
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
              onClick={onClose}
              className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 transition cursor-pointer"
              aria-label="Close preview"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="relative bg-black aspect-video w-full flex items-center justify-center">
          <video ref={videoRef} controls playsInline className="w-full h-full object-contain" />
          {error && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/90 p-6 text-center">
              <AlertTriangle className="w-9 h-9 text-amber-400 mb-3" />
              <p className="text-sm text-zinc-200 max-w-md mb-4">{error}</p>
              <div className="flex items-center gap-3">
                <button
                  onClick={() => launchNative('mpv')}
                  className="rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-black hover:bg-sky-400 transition cursor-pointer"
                >
                  Launch in MPV (Recommended)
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
