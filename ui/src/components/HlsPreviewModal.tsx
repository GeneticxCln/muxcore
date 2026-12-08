import { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  AlertTriangle,
  Cpu,
  ExternalLink,
  Maximize2,
  PictureInPicture2,
  Play,
  RotateCw,
  X
} from 'lucide-react';
import type { ChannelStream } from '../types';
import { apiFetch, getApiBase, getStoredToken } from '../lib/api';

export interface PreviewTarget {
  kind: 'live' | 'movie' | 'episode';
  id: string;
  title: string;
  subtitle?: string;
  mirrors?: ChannelStream[];
}

interface HlsPreviewModalProps {
  target: PreviewTarget | null;
  onClose: () => void;
  onToast: (msg: string, level?: 'ok' | 'warn' | 'bad' | 'info') => void;
}

export function HlsPreviewModal({ target, onClose, onToast }: HlsPreviewModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [remuxMode, setRemuxMode] = useState(false);
  const [remuxLoading, setRemuxLoading] = useState(false);
  const [launching, setLaunching] = useState<'mpv' | 'vlc' | null>(null);
  const [levels, setLevels] = useState<Array<{ idx: number; label: string }>>([]);
  const [currentLevel, setCurrentLevel] = useState<number>(-1);
  const [audioTracks, setAudioTracks] = useState<Array<{ idx: number; label: string }>>([]);
  const [currentAudio, setCurrentAudio] = useState<number>(0);
  const [statsText, setStatsText] = useState<string>('');

  const targetId = target?.id || null;
  const targetKind = target?.kind || null;
  const effectiveId = activeId || targetId;

  useEffect(() => {
    setActiveId(targetId);
    setRemuxMode(false);
    setRemuxLoading(false);
    setReloadNonce(0);
    setLevels([]);
    setAudioTracks([]);
    setCurrentLevel(-1);
    setCurrentAudio(0);
    setStatsText('');
  }, [targetId, targetKind]);

  const handleClose = useCallback(() => {
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!effectiveId) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'SELECT' || (e.target as HTMLElement)?.tagName === 'INPUT') {
        if (e.key === 'Escape') handleClose();
        return;
      }
      if (e.key === 'Escape') {
        handleClose();
      } else if (e.key === ' ' && videoRef.current) {
        e.preventDefault();
        if (videoRef.current.paused) videoRef.current.play().catch(() => {});
        else videoRef.current.pause();
      } else if (e.key.toLowerCase() === 'm' && videoRef.current) {
        videoRef.current.muted = !videoRef.current.muted;
      } else if (e.key.toLowerCase() === 'f' && videoRef.current) {
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        else videoRef.current.requestFullscreen?.().catch(() => {});
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [effectiveId, handleClose]);

  useEffect(() => {
    if (!effectiveId || !targetKind) return;
    setError(null);
    setLevels([]);
    setAudioTracks([]);
    const video = videoRef.current;
    if (!video) return;

    const base = getApiBase();
    const token = getStoredToken();
    const pass = encodeURIComponent(token || 'local');
    const epExt =
      targetKind === 'episode' && effectiveId.includes(':')
        ? effectiveId.split(':').pop() || 'mp4'
        : 'mp4';
    const url =
      targetKind === 'live'
        ? remuxMode
          ? `${base}/api/preview/hls/${encodeURIComponent(effectiveId)}/index.m3u8`
          : `${base}/live/local/${pass}/${encodeURIComponent(effectiveId)}.m3u8`
        : targetKind === 'movie'
          ? `${base}/movie/local/${pass}/${encodeURIComponent(effectiveId)}.mp4`
          : `${base}/series/local/${pass}/${encodeURIComponent(effectiveId)}.${epExt}`;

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
      hlsRef.current = hls;
      hls.loadSource(url);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, (_ev, data) => {
        setRemuxLoading(false);
        const lvls = (data.levels || []).map((l, idx) => ({
          idx,
          label: l.height ? `${l.height}p${l.bitrate ? ` · ${Math.round(l.bitrate / 1000)}k` : ''}` : `Track ${idx + 1}`
        }));
        setLevels(lvls);
        setCurrentLevel(-1);
        video.play().catch(() => {});
      });
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, (_ev, data) => {
        const tracks = (data.audioTracks || []).map((t, idx) => ({
          idx,
          label: t.name || t.lang || `Audio ${idx + 1}`
        }));
        setAudioTracks(tracks);
        if (hls) setCurrentAudio(hls.audioTrack);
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

    const statsTimer = window.setInterval(() => {
      if (!video) return;
      const parts: string[] = [];
      if (video.videoWidth && video.videoHeight) parts.push(`${video.videoWidth}×${video.videoHeight}`);
      if (video.buffered.length > 0) {
        const bufSec = Math.max(0, video.buffered.end(video.buffered.length - 1) - video.currentTime);
        parts.push(`buf ${bufSec.toFixed(1)}s`);
      }
      if (hls && hls.currentLevel >= 0 && hls.levels[hls.currentLevel]?.bitrate) {
        parts.push(`${(hls.levels[hls.currentLevel].bitrate / 1000000).toFixed(2)} Mbps`);
      }
      if (remuxMode) parts.push('FFmpeg Remux');
      setStatsText(parts.join(' · '));
    }, 1500);

    return () => {
      window.clearInterval(statsTimer);
      if (hls) {
        hls.destroy();
        if (hlsRef.current === hls) hlsRef.current = null;
      }
      if (video) {
        video.onerror = null;
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
      if (targetKind === 'live' && remuxMode) {
        apiFetch(`/api/preview/hls/${encodeURIComponent(effectiveId)}`, { method: 'DELETE' }).catch(() => {});
      }
    };
  }, [effectiveId, targetKind, remuxMode, reloadNonce]);

  if (!target || !effectiveId) return null;

  const launchNative = async (player: 'mpv' | 'vlc') => {
    setLaunching(player);
    try {
      await apiFetch('/api/play-external', {
        method: 'POST',
        json: { player, kind: target.kind, id: effectiveId, title: target.title }
      });
      onToast(`Launched ${player.toUpperCase()} for "${target.title}"`, 'ok');
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setLaunching(null);
    }
  };

  const togglePiP = async () => {
    const v = videoRef.current;
    if (!v) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (v.requestPictureInPicture) {
        await v.requestPictureInPicture();
      }
    } catch {
      onToast('Picture-in-Picture unavailable for this stream', 'warn');
    }
  };

  const mirrors = target.kind === 'live' ? target.mirrors || [] : [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-sm p-4"
      onClick={handleClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Preview ${target.title}`}
    >
      <div
        className="oled-card w-full max-w-4xl rounded-2xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-zinc-100 truncate">{target.title}</h3>
              {statsText && (
                <span className="hidden sm:inline-block rounded-full border border-white/[0.08] bg-black px-2 py-0.5 text-[10px] font-mono text-zinc-400">
                  {statsText}
                </span>
              )}
            </div>
            {target.subtitle && <p className="text-xs text-zinc-400 truncate">{target.subtitle}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            {target.kind === 'live' && (
              <button
                onClick={() => setRemuxMode((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
                  remuxMode
                    ? 'border-amber-400/45 bg-amber-500/15 text-amber-300'
                    : 'border-white/[0.1] bg-black text-zinc-300 hover:border-amber-400/40 hover:text-amber-300'
                }`}
                title="Remux MPEG-TS / AC3 to browser-compatible HLS/AAC via local FFmpeg"
              >
                <Cpu className="w-3.5 h-3.5" />
                {remuxMode ? 'Remux: ON' : 'Web Remux'}
              </button>
            )}
            <button
              onClick={() => setReloadNonce((n) => n + 1)}
              className="rounded-lg border border-white/[0.08] bg-black p-1.5 text-zinc-400 hover:text-sky-300 transition cursor-pointer"
              title="Reload stream"
              aria-label="Reload stream"
            >
              <RotateCw className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={togglePiP}
              className="rounded-lg border border-white/[0.08] bg-black p-1.5 text-zinc-400 hover:text-zinc-100 transition cursor-pointer"
              title="Picture-in-Picture"
              aria-label="Picture-in-Picture"
            >
              <PictureInPicture2 className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => videoRef.current?.requestFullscreen?.().catch(() => {})}
              className="rounded-lg border border-white/[0.08] bg-black p-1.5 text-zinc-400 hover:text-zinc-100 transition cursor-pointer"
              title="Fullscreen (F)"
              aria-label="Fullscreen"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => launchNative('mpv')}
              disabled={launching !== null}
              className="inline-flex items-center gap-1 rounded-lg bg-sky-500/15 border border-sky-500/40 px-2.5 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/25 transition cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              {launching === 'mpv' ? 'Launching…' : 'MPV'}
            </button>
            <button
              onClick={() => launchNative('vlc')}
              disabled={launching !== null}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 border border-emerald-500/40 px-2.5 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/25 transition cursor-pointer"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              {launching === 'vlc' ? 'Launching…' : 'VLC'}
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

        {/* Mirror & Track Bar */}
        {(mirrors.length > 1 || levels.length > 1 || audioTracks.length > 1) && (
          <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.06] bg-[#040507] px-5 py-2 text-[11px]">
            {mirrors.length > 1 && (
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-zinc-500 font-mono uppercase text-[10px]">Mirrors:</span>
                {mirrors.slice(0, 6).map((m, idx) => {
                  const active = String(m.id) === String(effectiveId);
                  return (
                    <button
                      key={m.id}
                      onClick={() => setActiveId(String(m.id))}
                      className={`rounded-md border px-2 py-0.5 font-mono transition cursor-pointer ${
                        active
                          ? 'border-sky-400/50 bg-sky-500/20 text-sky-200'
                          : 'border-white/[0.08] bg-black text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      #{idx + 1} {m.resolution || 'Live'}
                      {m.latencyMs ? ` · ${m.latencyMs}ms` : ''}
                    </button>
                  );
                })}
              </div>
            )}
            <div className="ml-auto flex items-center gap-2">
              {levels.length > 1 && (
                <select
                  value={currentLevel}
                  onChange={(e) => {
                    const lvl = Number(e.target.value);
                    setCurrentLevel(lvl);
                    if (hlsRef.current) hlsRef.current.currentLevel = lvl;
                  }}
                  className="rounded-md border border-white/[0.08] bg-black px-2 py-0.5 font-mono text-[11px] text-zinc-200 outline-none"
                  aria-label="Quality level"
                >
                  <option value={-1}>Quality: Auto</option>
                  {levels.map((l) => (
                    <option key={l.idx} value={l.idx}>
                      {l.label}
                    </option>
                  ))}
                </select>
              )}
              {audioTracks.length > 1 && (
                <select
                  value={currentAudio}
                  onChange={(e) => {
                    const idx = Number(e.target.value);
                    setCurrentAudio(idx);
                    if (hlsRef.current) hlsRef.current.audioTrack = idx;
                  }}
                  className="rounded-md border border-white/[0.08] bg-black px-2 py-0.5 font-mono text-[11px] text-zinc-200 outline-none"
                  aria-label="Audio track"
                >
                  {audioTracks.map((t) => (
                    <option key={t.idx} value={t.idx}>
                      Audio: {t.label}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>
        )}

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
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                {target.kind === 'live' && !remuxMode && (
                  <button
                    onClick={() => setRemuxMode(true)}
                    className="rounded-lg bg-amber-400 px-4 py-2 text-xs font-semibold text-black hover:bg-amber-300 transition cursor-pointer"
                  >
                    Try FFmpeg Web-Remux
                  </button>
                )}
                <button
                  onClick={() => setReloadNonce((n) => n + 1)}
                  className="rounded-lg border border-white/[0.12] bg-black px-3.5 py-2 text-xs font-semibold text-zinc-200 hover:bg-white/[0.08] transition cursor-pointer"
                >
                  Retry
                </button>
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

        <div className="flex items-center justify-between border-t border-white/[0.06] bg-[#040507] px-5 py-1.5 text-[10px] font-mono text-zinc-500">
          <span>Shortcuts: Space Play/Pause · M Mute · F Fullscreen · Esc Close</span>
          {statsText && <span className="sm:hidden">{statsText}</span>}
        </div>
      </div>
    </div>
  );
}
