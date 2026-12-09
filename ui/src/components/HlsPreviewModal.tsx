import { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  AlertTriangle,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Cpu,
  ExternalLink,
  Maximize2,
  Minimize2,
  PictureInPicture2,
  Play,
  RotateCw,
  X
} from 'lucide-react';
import type { ChannelStream, EpgSlot } from '../types';
import { apiFetch, getApiBase, getStoredToken } from '../lib/api';
import { recordRecentWatch } from '../lib/preferences';

export interface PreviewTarget {
  kind: 'live' | 'movie' | 'episode';
  id: string;
  channelId?: string;
  title: string;
  subtitle?: string;
  logo?: string | null;
  mirrors?: ChannelStream[];
  epgNow?: EpgSlot | null;
  epgNext?: EpgSlot | null;
  queue?: PreviewTarget[];
}

interface HlsPreviewModalProps {
  target: PreviewTarget | null;
  onSelectTarget?: (next: PreviewTarget) => void;
  onMinimizedChange?: (minimized: boolean) => void;
  onClose: () => void;
  onToast: (msg: string, level?: 'ok' | 'warn' | 'bad' | 'info') => void;
}

function slotTimeMs(slot?: EpgSlot | null): { start: number; end: number } | null {
  if (!slot) return null;
  const start = slot.startMs ?? (slot.start || slot.startIso ? Date.parse(slot.start || slot.startIso || '') : NaN);
  const end = slot.endMs ?? (slot.end || slot.endIso ? Date.parse(slot.end || slot.endIso || '') : NaN);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return { start, end };
}

function fmtShortTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function HlsPreviewModal({ target, onSelectTarget, onMinimizedChange, onClose, onToast }: HlsPreviewModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const [activeIdState, setActiveIdState] = useState<{ key: string; id: string } | null>(null);
  const [minimized, setMinimized] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [remuxState, setRemuxState] = useState<{ key: string; enabled: boolean }>({ key: '', enabled: false });
  const [remuxLoading, setRemuxLoading] = useState(false);
  const [launching, setLaunching] = useState<'mpv' | 'vlc' | null>(null);
  const [levels, setLevels] = useState<Array<{ idx: number; label: string }>>([]);
  const [currentLevel, setCurrentLevel] = useState<number>(-1);
  const [audioTracks, setAudioTracks] = useState<Array<{ idx: number; label: string }>>([]);
  const [currentAudio, setCurrentAudio] = useState<number>(0);
  const [statsText, setStatsText] = useState<string>('');
  const [epgNow, setEpgNow] = useState<EpgSlot | null>(null);
  const [epgNext, setEpgNext] = useState<EpgSlot | null>(null);

  const targetId = target?.id || null;
  const targetKind = target?.kind || null;
  const targetChannelId = target?.channelId || null;
  const targetKey = targetId && targetKind ? `${targetKind}:${targetId}` : '';
  // Synchronously scope active mirror & remux toggle to the current target so cross-kind switches
  // never fire a Render-1 stream request with the previous target's ID or remux state.
  const effectiveId = activeIdState && activeIdState.key === targetKey ? activeIdState.id : targetId;
  const remuxMode = targetKind === 'live' && remuxState.key === targetKey && remuxState.enabled;

  const setActiveId = useCallback(
    (nextId: string | null) => {
      setActiveIdState(nextId && targetKey ? { key: targetKey, id: nextId } : null);
    },
    [targetKey]
  );

  const setRemuxMode = useCallback(
    (updater: boolean | ((prev: boolean) => boolean)) => {
      setRemuxState((prev) => {
        const cur = prev.key === targetKey ? prev.enabled : false;
        const next = typeof updater === 'function' ? updater(cur) : updater;
        return { key: targetKey, enabled: next };
      });
    },
    [targetKey]
  );

  useEffect(() => {
    onMinimizedChange?.(minimized);
  }, [minimized, onMinimizedChange]);

  const queue = target?.queue && target.queue.length > 1 ? target.queue : [];
  const queueIdx = queue.findIndex((q) =>
    target?.channelId && q.channelId ? q.channelId === target.channelId : q.id === target?.id && q.kind === target?.kind
  );

  const zapChannel = useCallback(
    (delta: number) => {
      if (!onSelectTarget || queue.length < 2 || queueIdx < 0) return;
      const nextIdx = (queueIdx + delta + queue.length) % queue.length;
      const nextItem = queue[nextIdx];
      onSelectTarget({ ...nextItem, queue });
    },
    [onSelectTarget, queue, queueIdx]
  );

  // Sync state & record Recently Watched whenever target changes
  useEffect(() => {
    setActiveIdState(targetId && targetKey ? { key: targetKey, id: targetId } : null);
    setRemuxState({ key: targetKey, enabled: false });
    setRemuxLoading(false);
    setReloadNonce(0);
    setLevels([]);
    setAudioTracks([]);
    setCurrentLevel(-1);
    setCurrentAudio(0);
    setStatsText('');
    setEpgNow(target?.epgNow || null);
    setEpgNext(target?.epgNext || null);

    if (target && targetId) {
      recordRecentWatch({
        kind: target.kind,
        id: target.id,
        channelId: target.channelId,
        title: target.title,
        subtitle: target.subtitle,
        logo: target.logo || null
      });
    } else {
      setMinimized(false);
    }
  }, [targetId, targetKind, targetChannelId, targetKey]);

  // Fetch EPG Now/Next for live channel if channelId is known and not already populated
  useEffect(() => {
    if (!target || target.kind !== 'live' || !target.channelId) return;
    if (target.epgNow || target.epgNext) return;
    let cancelled = false;
    apiFetch<{ epg?: { now?: EpgSlot | null; next?: EpgSlot | null } | null }>(
      `/api/channels/${encodeURIComponent(target.channelId)}/epg`
    )
      .then((res) => {
        if (cancelled) return;
        setEpgNow(res.epg?.now || null);
        setEpgNext(res.epg?.next || null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [target]);

  const handleClose = useCallback(() => {
    setMinimized(false);
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!effectiveId) return;
    const onKey = (e: KeyboardEvent) => {
      // Another dialog (palette / shortcuts / confirm / token / mobile-nav) sits above the player:
      // never hijack Escape or player hotkeys while a higher-priority dialog is open.
      if (document.querySelector('[data-modal-layer="top"]')) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'SELECT' || tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement)?.isContentEditable) {
        if (e.key === 'Escape' && !minimized && !e.defaultPrevented) handleClose();
        return;
      }
      // A focused <button> (e.g. Pin / Retry) should keep native Space/Enter behavior
      if (tag === 'BUTTON' && (e.key === ' ' || e.key === 'Enter')) return;
      if (e.key === 'Escape' && !minimized) {
        handleClose();
      } else if (e.ctrlKey || e.metaKey || e.altKey) {
        return;
      } else if (e.key === '[' || (e.key === 'ArrowLeft' && !minimized && targetKind === 'live' && queue.length > 1)) {
        e.preventDefault();
        zapChannel(-1);
      } else if (e.key === ']' || (e.key === 'ArrowRight' && !minimized && targetKind === 'live' && queue.length > 1)) {
        e.preventDefault();
        zapChannel(1);
      } else if (e.key.toLowerCase() === 'i' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        setMinimized((m) => !m);
      } else if (!minimized && e.key === ' ' && videoRef.current) {
        e.preventDefault();
        if (videoRef.current.paused) videoRef.current.play()?.catch?.(() => {});
        else videoRef.current.pause();
      } else if (!minimized && e.key.toLowerCase() === 'm' && videoRef.current) {
        videoRef.current.muted = !videoRef.current.muted;
      } else if (!minimized && e.key.toLowerCase() === 'f' && videoRef.current) {
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        else videoRef.current.requestFullscreen?.().catch(() => {});
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [effectiveId, minimized, targetKind, queue.length, zapChannel, handleClose]);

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
        xhrSetup: (xhr, reqUrl) => {
          // Only send ADMIN_TOKEN to our own backend — never leak it to third-party IPTV hosts
          if (!token) return;
          try {
            const appOrigin = new URL(base || window.location.origin, window.location.origin).origin;
            if (new URL(reqUrl, window.location.origin).origin === appOrigin) {
              xhr.setRequestHeader('x-admin-token', token);
            }
          } catch {
            // malformed URL: do not attach the token
          }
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
        video.play()?.catch?.(() => {});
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
              `Direct browser playback failed (${data.details || data.type}) — click "Web Remux" to convert MPEG-TS/AC3 to HLS on the fly, or open in MPV/VLC.`
            );
          } else {
            setError(
              `FFmpeg Web-Remux could not start this stream (${data.details || data.type}). Launch MPV or VLC for hardware decoding.`
            );
          }
        }
      });
    } else {
      const clearLoading = () => setRemuxLoading(false);
      video.onloadedmetadata = clearLoading;
      video.onplaying = clearLoading;
      video.src = url;
      video.play()?.catch?.(() => {});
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
        video.onloadedmetadata = null;
        video.onplaying = null;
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
  const nowBounds = slotTimeMs(epgNow);
  const nowPct = nowBounds
    ? Math.max(0, Math.min(100, Math.round(((Date.now() - nowBounds.start) / (nowBounds.end - nowBounds.start)) * 100)))
    : 0;

  return (
    <div
      className={
        minimized
          ? 'fixed bottom-4 right-4 z-50 w-[370px] max-w-[calc(100vw-2rem)] pointer-events-auto'
          : 'fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-sm p-4'
      }
      onClick={minimized ? undefined : handleClose}
      role="dialog"
      aria-modal={!minimized}
      aria-label={`Preview ${target.title}`}
    >
      <div
        className={`oled-card w-full shadow-2xl overflow-hidden transition-all ${
          minimized
            ? 'rounded-xl border border-sky-400/35 shadow-[0_16px_48px_rgba(0,0,0,0.92)]'
            : 'max-w-4xl rounded-2xl'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header Bar */}
        <div
          className={`flex items-center justify-between gap-2 border-b border-white/[0.08] ${
            minimized ? 'px-3 py-2' : 'flex-wrap px-5 py-3.5'
          }`}
        >
          <div className="min-w-0 flex items-center gap-2">
            {queue.length > 1 && queueIdx >= 0 && onSelectTarget && (
              <div className="inline-flex items-center rounded-lg border border-white/[0.08] bg-black p-0.5 shrink-0">
                <button
                  onClick={() => zapChannel(-1)}
                  className="rounded p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100 transition cursor-pointer"
                  title="Previous channel ([)"
                  aria-label="Previous channel"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                {!minimized && queueIdx >= 0 && (
                  <span className="px-1.5 text-[10px] font-mono text-zinc-500 tabular-nums">
                    {queueIdx + 1}/{queue.length}
                  </span>
                )}
                <button
                  onClick={() => zapChannel(1)}
                  className="rounded p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100 transition cursor-pointer"
                  title="Next channel (])"
                  aria-label="Next channel"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className={`font-semibold text-zinc-100 truncate ${minimized ? 'text-xs' : 'text-sm'}`}>
                  {target.title}
                </h3>
                {!minimized && statsText && (
                  <span className="hidden sm:inline-block rounded-full border border-white/[0.08] bg-black px-2 py-0.5 text-[10px] font-mono text-zinc-400">
                    {statsText}
                  </span>
                )}
              </div>
              {!minimized && target.subtitle && (
                <p className="text-xs text-zinc-400 truncate">{target.subtitle}</p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {!minimized && target.kind === 'live' && (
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
            {!minimized && (
              <>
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
                  title="Browser Picture-in-Picture"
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
              </>
            )}

            <button
              onClick={() => setMinimized((m) => !m)}
              className="rounded-lg border border-white/[0.08] bg-black p-1.5 text-zinc-400 hover:text-sky-300 transition cursor-pointer"
              title={minimized ? 'Expand to Theater (I)' : 'Dock as Mini-Player (I)'}
              aria-label={minimized ? 'Expand player' : 'Dock as Mini-Player'}
            >
              {minimized ? <Maximize2 className="w-3.5 h-3.5" /> : <Minimize2 className="w-3.5 h-3.5" />}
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

        {/* Mirror & Track Bar (hidden while docked) */}
        {!minimized && (mirrors.length > 1 || levels.length > 1 || audioTracks.length > 1) && (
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

        {/* Video Element (always stays mounted so docking never interrupts playback) */}
        <div className="relative bg-black aspect-video w-full flex items-center justify-center">
          <video ref={videoRef} controls playsInline className="w-full h-full object-contain" />
          {remuxLoading && !error && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/80 text-xs text-amber-300 font-mono text-center px-4">
              <Cpu className="w-7 h-7 mb-2 animate-pulse" />
              Starting on-demand FFmpeg HLS/AAC remux…
            </div>
          )}
          {error && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/90 p-4 text-center">
              <AlertTriangle className="w-7 h-7 text-amber-400 mb-2" />
              <p className={`text-zinc-200 max-w-md mb-3 ${minimized ? 'text-[11px]' : 'text-sm'}`}>{error}</p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {target.kind === 'live' && !remuxMode && (
                  <button
                    onClick={() => setRemuxMode(true)}
                    className="rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-semibold text-black hover:bg-amber-300 transition cursor-pointer"
                  >
                    Web-Remux
                  </button>
                )}
                <button
                  onClick={() => setReloadNonce((n) => n + 1)}
                  className="rounded-lg border border-white/[0.12] bg-black px-3 py-1.5 text-xs font-semibold text-zinc-200 hover:bg-white/[0.08] transition cursor-pointer"
                >
                  Retry
                </button>
                <button
                  onClick={() => launchNative('mpv')}
                  className="rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-black hover:bg-sky-400 transition cursor-pointer"
                >
                  MPV
                </button>
                {!minimized && (
                  <button
                    onClick={() => launchNative('vlc')}
                    className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-zinc-200 hover:bg-zinc-800 transition cursor-pointer"
                  >
                    VLC
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* In-Player EPG Now / Next Overlay Bar */}
        {(epgNow || epgNext) && (
          <div className={`border-t border-white/[0.06] bg-[#06070b] ${minimized ? 'px-3 py-1.5' : 'px-5 py-2.5'}`}>
            <div className="flex items-center justify-between gap-3 text-[11px]">
              {epgNow ? (
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <CalendarClock className="w-3 h-3 text-emerald-400 shrink-0" />
                    <span className="text-[10px] font-mono uppercase text-emerald-400 shrink-0">Now</span>
                    <span className="font-medium text-zinc-100 truncate">{epgNow.title}</span>
                    {nowBounds && !minimized && (
                      <span className="text-[10px] font-mono text-zinc-500 shrink-0">
                        {fmtShortTime(nowBounds.start)}–{fmtShortTime(nowBounds.end)}
                      </span>
                    )}
                  </div>
                  {nowBounds && (
                    <div className="mt-1 h-1 w-full rounded-full bg-zinc-900 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-sky-400 transition-all"
                        style={{ width: `${Math.max(3, nowPct)}%` }}
                      />
                    </div>
                  )}
                </div>
              ) : null}
              {!minimized && epgNext && (
                <div className="hidden md:flex items-center gap-1.5 text-zinc-400 shrink-0 max-w-[38%]">
                  <span className="text-[10px] font-mono uppercase text-zinc-500">Next:</span>
                  <span className="truncate">{epgNext.title}</span>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Footer Shortcuts (hidden while docked) */}
        {!minimized && (
          <div className="flex items-center justify-between border-t border-white/[0.06] bg-[#040507] px-5 py-1.5 text-[10px] font-mono text-zinc-500">
            <span>
              Space Play/Pause · M Mute · F Fullscreen · I Mini-Player
              {queue.length > 1 ? ' · [ / ] Zap Channel' : ''} · Esc Close
            </span>
            {statsText && <span className="sm:hidden">{statsText}</span>}
          </div>
        )}
      </div>
    </div>
  );
}
