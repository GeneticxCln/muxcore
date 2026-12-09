import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarClock,
  Copy,
  Crosshair,
  PauseCircle,
  Play,
  PlayCircle,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Tv,
  X
} from 'lucide-react';
import {
  apiFetch,
  avatarGradient,
  cleanDisplayName,
  copyToClipboard,
  fmtRelativeTime,
  getBootstrapMeta,
  getStoredToken,
  makeInitials
} from '../lib/api';
import type { ChannelFacets } from '../types';
import type { PreviewTarget } from '../components/HlsPreviewModal';
import { confirmAction } from '../components/ConfirmModal';
import { PaginationBar } from '../components/PaginationBar';

interface GuideViewProps {
  onPreview: (target: PreviewTarget) => void;
  onToast: (msg: string, level?: 'ok' | 'warn' | 'bad' | 'info') => void;
}

interface XmltvSource {
  id: number;
  name: string;
  url: string;
  enabled: number;
  last_fetched_at: string | null;
  last_program_count: number;
  last_error: string | null;
}

interface GuideProgram {
  title: string;
  description: string;
  category: string;
  startMs: number;
  endMs: number;
}

interface GuideChannel {
  id: string;
  name: string;
  genre: string;
  category?: string;
  country?: string | null;
  countryFlag?: string | null;
  language?: string | null;
  isFavorite?: boolean;
  logo: string | null;
  bestSourceId: number | null;
  resolution: string | null;
  programs: GuideProgram[];
}

interface GuidePayload {
  nowMs: number;
  fromMs: number;
  toMs: number;
  hours?: number;
  page?: number;
  pageSize?: number;
  totalChannels?: number;
  genres?: string[];
  facets?: ChannelFacets;
  totalPrograms: number;
  sources: XmltvSource[];
  channels: GuideChannel[];
}

interface EpgSearchHit {
  channelId: string;
  channelName: string;
  genre: string;
  logo: string | null;
  bestSourceId: number;
  resolution: string | null;
  title: string;
  description: string;
  category: string;
  startMs: number;
  endMs: number;
  isLive: boolean;
}

function fmtHm(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function GuideView({ onPreview, onToast }: GuideViewProps) {
  const [guide, setGuide] = useState<GuidePayload | null>(null);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [genre, setGenre] = useState('');
  const [category, setCategory] = useState('');
  const [country, setCountry] = useState('');
  const [language, setLanguage] = useState('');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [hdOnly, setHdOnly] = useState(false);
  const [hours, setHours] = useState<number>(6);
  const [onlyMatched, setOnlyMatched] = useState(false);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [nowClock, setNowClock] = useState(() => Date.now());
  const [brokenLogos, setBrokenLogos] = useState<Record<string, boolean>>({});
  const [selectedProg, setSelectedProg] = useState<{ ch: GuideChannel; prog: GuideProgram } | null>(null);

  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [adding, setAdding] = useState(false);

  const [progQuery, setProgQuery] = useState('');
  const [progHits, setProgHits] = useState<EpgSearchHit[]>([]);
  const [progSearching, setProgSearching] = useState(false);
  const timelineScrollRef = useRef<HTMLDivElement | null>(null);
  const nowMarkerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const q = progQuery.trim();
    if (q.length < 2) {
      setProgHits([]);
      setProgSearching(false);
      return;
    }
    let cancelled = false;
    setProgSearching(true);
    const t = setTimeout(async () => {
      try {
        const res = await apiFetch<{ items: EpgSearchHit[] }>(
          `/api/epg/search?q=${encodeURIComponent(q)}&hours=12&limit=24`
        );
        if (!cancelled) setProgHits(res.items || []);
      } catch {
        if (!cancelled) setProgHits([]);
      } finally {
        if (!cancelled) setProgSearching(false);
      }
    }, 240);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [progQuery]);

  const scrollToNow = useCallback(() => {
    nowMarkerRef.current?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }, []);

  const meta = getBootstrapMeta();
  const storedToken = getStoredToken();
  const xmltvOutUrl = storedToken
    ? `${meta.serverBase}/xmltv.php?username=local&password=${encodeURIComponent(storedToken)}`
    : `${meta.serverBase}/xmltv.php`;

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 220);
    return () => clearTimeout(t);
  }, [search]);

  // Live 60s clock ticker so current-time marker advances smoothly
  useEffect(() => {
    const id = window.setInterval(() => setNowClock(Date.now()), 60000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!selectedProg) return;
    const onEsc = (e: KeyboardEvent) => {
      // A dialog layered above (palette / confirm / token) owns Escape first
      if (e.key === 'Escape' && !document.querySelector('[data-modal-layer="top"]')) setSelectedProg(null);
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [selectedProg]);

  const loadReqIdRef = useRef(0);

  const load = useCallback(async () => {
    const reqId = ++loadReqIdRef.current;
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        hours: String(hours),
        page: String(page),
        pageSize: '60'
      });
      if (debouncedSearch) qs.set('search', debouncedSearch);
      if (genre) qs.set('genre', genre);
      if (category) qs.set('category', category);
      if (country) qs.set('country', country);
      if (language) qs.set('language', language);
      if (favoritesOnly) qs.set('favoritesOnly', '1');
      if (hdOnly) qs.set('minHeight', '1080');
      if (onlyMatched) qs.set('onlyMatched', '1');
      const res = await apiFetch<GuidePayload>(`/api/epg/guide?${qs.toString()}`);
      if (loadReqIdRef.current !== reqId) return;
      setGuide(res);
      setNowClock(res.nowMs || Date.now());
    } catch (err) {
      if (loadReqIdRef.current !== reqId) return;
      onToast((err as Error).message, 'bad');
    } finally {
      if (loadReqIdRef.current === reqId) setLoading(false);
    }
  }, [hours, page, debouncedSearch, genre, category, country, language, favoritesOnly, hdOnly, onlyMatched, onToast]);

  useEffect(() => {
    load();
  }, [load]);

  const addSource = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUrl.trim()) return;
    setAdding(true);
    try {
      await apiFetch('/api/epg/sources', {
        method: 'POST',
        json: { name: newName.trim() || 'XMLTV Feed', url: newUrl.trim() }
      });
      onToast('Added XMLTV EPG source — click Refresh All Feeds to import programs', 'ok');
      setNewName('');
      setNewUrl('');
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setAdding(false);
    }
  };

  const toggleSource = async (src: XmltvSource) => {
    try {
      await apiFetch(`/api/epg/sources/${src.id}`, {
        method: 'PATCH',
        json: { enabled: !src.enabled }
      });
      onToast(`${src.enabled ? 'Paused' : 'Enabled'} XMLTV feed "${src.name}"`, 'ok');
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  };

  const deleteSource = async (src: XmltvSource) => {
    const ok = await confirmAction({
      title: 'Remove XMLTV Feed?',
      message: `Remove "${src.name}" and delete its cached EPG programs?`,
      confirmLabel: 'Remove Feed',
      tone: 'danger'
    });
    if (!ok) return;
    try {
      await apiFetch(`/api/epg/sources/${src.id}`, { method: 'DELETE' });
      onToast(`Removed XMLTV source "${src.name}"`, 'warn');
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  };

  const refreshFeeds = async () => {
    setRefreshing(true);
    try {
      const res = await apiFetch<{
        alreadyRunning?: boolean;
        results?: Array<{ name: string; ok: boolean; count?: number; error?: string }>;
      }>('/api/epg/refresh', { method: 'POST' });
      if (res.alreadyRunning) {
        onToast('XMLTV feed refresh is already running', 'info');
        return;
      }
      const results = res.results || [];
      const failed = results.filter((r) => r.ok === false);
      const imported = results.reduce((acc, r) => acc + (r.count || 0), 0);
      if (failed.length > 0 && failed.length === results.length) {
        onToast(`XMLTV refresh failed: ${failed[0].error || 'all feeds failed'}`, 'bad');
      } else if (failed.length > 0) {
        onToast(`XMLTV refreshed: ${imported.toLocaleString()} programs (${failed.length} feed(s) failed)`, 'warn');
      } else {
        onToast(`XMLTV refresh complete: ${imported.toLocaleString()} programs indexed`, 'ok');
      }
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setRefreshing(false);
    }
  };

  const fromMs = guide?.fromMs || nowClock - 1800000;
  const toMs = guide?.toMs || nowClock + hours * 3600000;
  const spanMs = Math.max(1, toMs - fromMs);
  const nowPct = Math.max(0, Math.min(100, ((nowClock - fromMs) / spanMs) * 100));

  const tickStepMs = hours > 12 ? 2 * 3600000 : 3600000;
  const ticks: Array<{ ms: number; pct: number }> = [];
  const firstHour = Math.ceil(fromMs / tickStepMs) * tickStepMs;
  for (let t = firstHour; t < toMs; t += tickStepMs) {
    ticks.push({ ms: t, pct: ((t - fromMs) / spanMs) * 100 });
  }

  const totalPages = Math.max(1, Math.ceil((guide?.totalChannels || 0) / 60));

  const guideQueue = useMemo<PreviewTarget[]>(() => {
    return (guide?.channels || [])
      .filter((c) => c.bestSourceId)
      .map((c) => ({
        kind: 'live' as const,
        id: String(c.bestSourceId),
        channelId: c.id,
        title: cleanDisplayName(c.name),
        subtitle: `${c.genre} · ${c.resolution || 'Live'}`,
        logo: c.logo
      }));
  }, [guide]);

  return (
    <div className="space-y-5">
      {/* Cross-Channel EPG Program Search ("What's On") */}
      <section className="oled-card rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2 shrink-0">
            <Sparkles className="w-4 h-4 text-emerald-400" />
            <span className="text-xs font-semibold text-zinc-100">What&apos;s On TV Search</span>
          </div>
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={progQuery}
              onChange={(e) => setProgQuery(e.target.value)}
              placeholder="Search live & upcoming shows across all channels (e.g. Champions League, News, Movie)…"
              className="w-full rounded-lg border border-white/[0.08] bg-black pl-8 pr-8 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-emerald-400/60"
            />
            {progQuery && (
              <button
                onClick={() => setProgQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200 cursor-pointer"
                aria-label="Clear program search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          {progSearching && <span className="text-[11px] font-mono text-zinc-500">Searching…</span>}
        </div>

        {progQuery.trim().length >= 2 && !progSearching && progHits.length === 0 && (
          <div className="text-xs text-zinc-500 py-2">
            No matching shows found in the next 12h for &ldquo;{progQuery.trim()}&rdquo;.
          </div>
        )}

        {progHits.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2 max-h-64 overflow-y-auto pr-1">
            {progHits.map((h, i) => (
              <div
                key={`${h.channelId}-${h.startMs}-${i}`}
                className={`flex items-center justify-between gap-2.5 rounded-lg border px-3 py-2 text-xs ${
                  h.isLive ? 'border-emerald-500/35 bg-emerald-500/[0.07]' : 'border-white/[0.07] bg-black/70'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    {h.isLive && (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[9px] font-mono font-bold text-emerald-300 shrink-0">
                        <Radio className="w-2.5 h-2.5" /> LIVE
                      </span>
                    )}
                    <span className="font-semibold text-zinc-100 truncate">{h.title}</span>
                  </div>
                  <div className="text-[10px] font-mono text-zinc-400 truncate mt-0.5">
                    {cleanDisplayName(h.channelName)} · {fmtHm(h.startMs)}–{fmtHm(h.endMs)}
                  </div>
                </div>
                <button
                  onClick={() =>
                    onPreview({
                      kind: 'live',
                      id: String(h.bestSourceId),
                      channelId: h.channelId,
                      title: cleanDisplayName(h.channelName),
                      subtitle: `${h.title} · ${h.resolution || 'Live'}`,
                      logo: h.logo,
                      epgNow: h.isLive ? { title: h.title, startMs: h.startMs, endMs: h.endMs } : null,
                      queue: guideQueue
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-md bg-sky-500/15 border border-sky-500/35 px-2.5 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25 shrink-0 cursor-pointer"
                >
                  <Play className="w-3 h-3" /> Watch
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
      {/* XMLTV Source Manager */}
      <section className="oled-card rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <CalendarClock className="w-5 h-5 text-sky-400" />
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">XMLTV EPG Aggregator &amp; Unified Guide</h2>
              <p className="text-xs text-zinc-500">
                Ingest external <code className="text-zinc-300">.xml</code> / <code className="text-zinc-300">.xml.gz</code> feeds
                (auto-refreshed every 12h) and export unified <code className="text-zinc-300">/xmltv.php</code>
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={async () => {
                await copyToClipboard(xmltvOutUrl);
                onToast('Copied /xmltv.php EPG URL', 'ok');
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-black px-3 py-1.5 text-xs text-zinc-300 hover:text-sky-300 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" /> Copy /xmltv.php
            </button>
            <button
              onClick={refreshFeeds}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-black hover:bg-sky-400 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              {refreshing ? 'Fetching XMLTV…' : 'Refresh All Feeds'}
            </button>
          </div>
        </div>

        <form onSubmit={addSource} className="flex flex-wrap gap-2">
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Feed name (e.g. UK/US Guide)"
            className="w-48 rounded-lg border border-white/[0.08] bg-black px-3 py-1.5 text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-sky-500/60"
          />
          <input
            value={newUrl}
            onChange={(e) => setNewUrl(e.target.value)}
            placeholder="https://example.org/epg.xml.gz"
            className="flex-1 min-w-[240px] rounded-lg border border-white/[0.08] bg-black px-3 py-1.5 text-xs font-mono text-zinc-100 placeholder-zinc-600 outline-none focus:border-sky-500/60"
          />
          <button
            type="submit"
            disabled={adding || !newUrl.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-black hover:bg-emerald-400 disabled:opacity-50 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> Add XMLTV Feed
          </button>
        </form>

        {(guide?.sources || []).length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1">
            {guide!.sources.map((src) => (
              <div
                key={src.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-black/60 px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className={`font-semibold truncate ${src.enabled ? 'text-zinc-200' : 'text-zinc-500 line-through'}`}>
                      {src.name}
                    </span>
                    {!src.enabled && (
                      <span className="rounded bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 text-[9px] font-mono text-amber-300">
                        PAUSED
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] font-mono text-zinc-500 truncate">
                    {src.last_program_count.toLocaleString()} programs · {fmtRelativeTime(src.last_fetched_at)}
                    {src.last_error ? ` · Err: ${src.last_error}` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    onClick={() => toggleSource(src)}
                    className="text-zinc-400 hover:text-sky-300 p-1 cursor-pointer"
                    title={src.enabled ? 'Pause XMLTV feed' : 'Resume XMLTV feed'}
                  >
                    {src.enabled ? <PauseCircle className="w-3.5 h-3.5" /> : <PlayCircle className="w-3.5 h-3.5 text-emerald-400" />}
                  </button>
                  <button
                    onClick={() => deleteSource(src)}
                    className="text-zinc-500 hover:text-rose-400 p-1 cursor-pointer"
                    title="Remove XMLTV source"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Search, Window Picker & Timeline Grid */}
      <section className="oled-card rounded-xl overflow-hidden">
        <div className="flex flex-wrap items-center gap-2.5 border-b border-white/[0.06] p-3">
          <div className="relative flex-1 min-w-[180px] max-w-sm">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter TV Guide channels…"
              className="w-full rounded-lg border border-white/[0.08] bg-black pl-9 pr-3 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-sky-500/60"
            />
          </div>

          <select
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              setPage(1);
            }}
            aria-label="Filter TV Guide by Category"
            className="rounded-lg border border-white/[0.08] bg-black px-2.5 py-1.5 text-xs text-zinc-200 outline-none max-w-[160px]"
          >
            <option value="">All Categories</option>
            {(guide?.facets?.categories || []).map((c) => (
              <option key={c.name} value={c.name}>
                {c.name} ({c.count})
              </option>
            ))}
          </select>

          <select
            value={country}
            onChange={(e) => {
              setCountry(e.target.value);
              setPage(1);
            }}
            aria-label="Filter TV Guide by Country"
            className="rounded-lg border border-white/[0.08] bg-black px-2.5 py-1.5 text-xs text-zinc-200 outline-none max-w-[170px]"
          >
            <option value="">All Countries</option>
            {(guide?.facets?.countries || []).map((c) => (
              <option key={c.code} value={c.code}>
                {c.flag ? `${c.flag} ` : ''}{c.name} ({c.count})
              </option>
            ))}
          </select>

          <select
            value={language}
            onChange={(e) => {
              setLanguage(e.target.value);
              setPage(1);
            }}
            aria-label="Filter TV Guide by Language"
            className="rounded-lg border border-white/[0.08] bg-black px-2.5 py-1.5 text-xs text-zinc-200 outline-none max-w-[160px]"
          >
            <option value="">All Languages</option>
            {(guide?.facets?.languages || []).map((l) => (
              <option key={l.name} value={l.name}>
                {l.name} ({l.count})
              </option>
            ))}
          </select>

          <select
            value={genre}
            onChange={(e) => {
              setGenre(e.target.value);
              setPage(1);
            }}
            aria-label="Filter TV Guide by Provider Group"
            className="rounded-lg border border-white/[0.08] bg-black px-2.5 py-1.5 text-xs text-zinc-400 outline-none max-w-[170px]"
          >
            <option value="">Raw Groups</option>
            {(guide?.genres || []).map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>

          <button
            onClick={() => {
              setFavoritesOnly((v) => !v);
              setPage(1);
            }}
            className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition cursor-pointer ${
              favoritesOnly
                ? 'border-amber-500/45 bg-amber-500/15 text-amber-300'
                : 'border-white/[0.08] bg-black text-zinc-400 hover:text-zinc-200'
            }`}
          >
            ★ Favorites
          </button>

          <button
            onClick={() => {
              setHdOnly((v) => !v);
              setPage(1);
            }}
            className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-mono font-medium transition cursor-pointer ${
              hdOnly
                ? 'border-sky-500/45 bg-sky-500/15 text-sky-300'
                : 'border-white/[0.08] bg-black text-zinc-400 hover:text-zinc-200'
            }`}
          >
            1080p+
          </button>

          <div className="inline-flex items-center gap-0.5 rounded-lg border border-white/[0.08] bg-black p-0.5">
            {[2, 6, 12, 24].map((h) => (
              <button
                key={h}
                onClick={() => setHours(h)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-mono font-semibold transition cursor-pointer ${
                  hours === h ? 'bg-sky-500 text-black' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {h}h
              </button>
            ))}
          </div>

          <button
            onClick={() => {
              setOnlyMatched((v) => !v);
              setPage(1);
            }}
            className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition cursor-pointer ${
              onlyMatched
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                : 'border-white/[0.08] bg-black text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Matched EPG Only
          </button>

          <button
            onClick={scrollToNow}
            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/35 bg-rose-500/12 px-2.5 py-1.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 transition cursor-pointer"
            title="Jump to current time"
          >
            <Crosshair className="w-3.5 h-3.5" />
            Now ({fmtHm(nowClock)})
          </button>

          <span className="ml-auto font-mono text-xs text-zinc-500">
            {(guide?.totalPrograms ?? 0).toLocaleString()} programs in {hours}h
          </span>
        </div>

        {/* Time Ruler */}
        <div ref={timelineScrollRef} className="overflow-x-auto">
        <div className="min-w-[840px]">
        <div className="flex border-b border-white/[0.06] bg-[#040507] text-[10px] font-mono text-zinc-500">
          <div className="w-52 shrink-0 px-3 py-2 border-r border-white/[0.06]">CHANNEL</div>
          <div className="relative flex-1 h-8">
            {ticks.map((tk) => (
              <div
                key={tk.ms}
                style={{ left: `${tk.pct}%` }}
                className="absolute top-0 bottom-0 border-l border-white/[0.06] pl-1.5 flex items-center"
              >
                {fmtHm(tk.ms)}
              </div>
            ))}
            <div
              ref={nowMarkerRef}
              style={{ left: `${nowPct}%` }}
              className="absolute top-0 bottom-0 w-0.5 bg-rose-500 shadow-[0_0_10px_#f43f5e]"
              title={`Current time (${fmtHm(nowClock)})`}
            >
              <span className="absolute -top-0.5 -translate-x-1/2 rounded bg-rose-500 px-1 text-[8px] font-bold text-white">
                NOW
              </span>
            </div>
          </div>
        </div>

        {/* Channel Rows */}
        <div className="max-h-[600px] overflow-y-auto divide-y divide-white/[0.05]">
          {loading ? (
            <div className="py-12 text-center text-xs text-zinc-500">Loading TV Guide…</div>
          ) : (guide?.channels || []).length === 0 ? (
            <div className="py-12 text-center text-xs text-zinc-500">
              <Tv className="w-7 h-7 mx-auto text-zinc-700 mb-2" />
              {onlyMatched ? 'No channels have matched XMLTV programs in this window' : 'No active channels found'}
            </div>
          ) : (
            guide!.channels.map((ch) => {
              const name = cleanDisplayName(ch.name);
              const showLogo = Boolean(ch.logo && !brokenLogos[ch.id]);
              return (
                <div key={ch.id} className="flex items-stretch hover:bg-white/[0.02]">
                  <button
                    onClick={() =>
                      ch.bestSourceId &&
                      onPreview({
                        kind: 'live',
                        id: String(ch.bestSourceId),
                        channelId: ch.id,
                        title: name,
                        subtitle: `${ch.genre} · ${ch.resolution || 'Live'}`,
                        logo: ch.logo,
                        queue: guideQueue
                      })
                    }
                    className="w-52 shrink-0 flex items-center gap-2.5 px-3 py-2.5 border-r border-white/[0.06] text-left group cursor-pointer"
                  >
                    {showLogo ? (
                      <img
                        src={ch.logo!}
                        alt={name}
                        loading="lazy"
                        onError={() => setBrokenLogos((p) => ({ ...p, [ch.id]: true }))}
                        className="h-8 w-8 shrink-0 rounded-md border border-white/[0.08] bg-black object-contain p-0.5"
                      />
                    ) : (
                      <div
                        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md border bg-gradient-to-br text-[10px] font-bold ${avatarGradient(
                          name
                        )}`}
                      >
                        {makeInitials(name)}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium text-zinc-200 truncate group-hover:text-sky-300">
                        {name}
                      </div>
                      <div className="text-[10px] text-zinc-500 truncate">{ch.genre}</div>
                    </div>
                    <Play className="w-3.5 h-3.5 text-zinc-600 group-hover:text-sky-400 shrink-0" />
                  </button>

                  <div className="relative flex-1 min-h-[52px]">
                    <div
                      style={{ left: `${nowPct}%` }}
                      className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-rose-500/50 z-10"
                    />
                    {ch.programs.length === 0 ? (
                      <div className="flex h-full items-center px-3 text-[11px] text-zinc-600 italic">
                        No XMLTV schedule matched — add an XMLTV feed above or map tvg-id in Live TV
                      </div>
                    ) : (
                      ch.programs.map((p, idx) => {
                        const left = Math.max(0, ((p.startMs - fromMs) / spanMs) * 100);
                        const right = Math.min(100, ((p.endMs - fromMs) / spanMs) * 100);
                        const width = Math.max(2, right - left);
                        const isLiveNow = p.startMs <= nowClock && p.endMs > nowClock;
                        return (
                          <div
                            key={idx}
                            style={{ left: `${left}%`, width: `${width}%` }}
                            className={`group/prog absolute top-1.5 bottom-1.5 rounded-md border px-2 py-1 overflow-hidden text-left transition ${
                              isLiveNow
                                ? 'border-sky-400/45 bg-sky-500/15 text-sky-100 hover:bg-sky-500/25'
                                : 'border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:border-white/[0.18]'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => setSelectedProg({ ch, prog: p })}
                              className="w-full h-full text-left cursor-pointer"
                            >
                              <div className="text-[11px] font-semibold truncate pr-5">{p.title}</div>
                              <div className="text-[9px] font-mono text-zinc-400 truncate">
                                {fmtHm(p.startMs)}–{fmtHm(p.endMs)}
                              </div>
                            </button>
                            {isLiveNow && ch.bestSourceId && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onPreview({
                                    kind: 'live',
                                    id: String(ch.bestSourceId),
                                    channelId: ch.id,
                                    title: name,
                                    subtitle: `${p.title} · ${ch.resolution || 'Live'}`,
                                    logo: ch.logo,
                                    epgNow: { title: p.title, startMs: p.startMs, endMs: p.endMs },
                                    queue: guideQueue
                                  });
                                }}
                                className="absolute right-1 top-1/2 -translate-y-1/2 rounded bg-sky-500 p-1 text-black opacity-0 group-hover/prog:opacity-100 transition cursor-pointer shadow"
                                title={`Play ${name} now`}
                                aria-label={`Play ${name}`}
                              >
                                <Play className="w-2.5 h-2.5 fill-black" />
                              </button>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
        </div>
        </div>
      </section>

      <PaginationBar page={page} totalPages={totalPages} totalItems={guide?.totalChannels} onPageChange={setPage} />

      {/* Program Detail Modal */}
      {selectedProg && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
          onClick={() => setSelectedProg(null)}
          role="dialog"
          aria-modal="true"
          aria-label={selectedProg.prog.title}
        >
          <div
            className="oled-card w-full max-w-md rounded-2xl p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[11px] font-mono text-sky-400">
                  {cleanDisplayName(selectedProg.ch.name)} · {fmtHm(selectedProg.prog.startMs)} – {fmtHm(selectedProg.prog.endMs)}
                </div>
                <h3 className="text-base font-bold text-zinc-100 mt-0.5">{selectedProg.prog.title}</h3>
                {selectedProg.prog.category && (
                  <span className="inline-block mt-1 rounded-full border border-white/[0.1] bg-black px-2 py-0.5 text-[10px] font-mono text-zinc-400">
                    {selectedProg.prog.category}
                  </span>
                )}
              </div>
              <button onClick={() => setSelectedProg(null)} className="text-zinc-400 hover:text-zinc-100 cursor-pointer" aria-label="Close">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-zinc-300 leading-relaxed">
              {selectedProg.prog.description || 'No description provided by the XMLTV feed.'}
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <button
                onClick={() => setSelectedProg(null)}
                className="rounded-lg border border-white/[0.1] bg-black px-3 py-1.5 text-xs text-zinc-300 cursor-pointer"
              >
                Close
              </button>
              {selectedProg.ch.bestSourceId && (
                <button
                  onClick={() => {
                    const ch = selectedProg.ch;
                    const prog = selectedProg.prog;
                    setSelectedProg(null);
                    onPreview({
                      kind: 'live',
                      id: String(ch.bestSourceId),
                      channelId: ch.id,
                      title: cleanDisplayName(ch.name),
                      subtitle: `${prog.title} · ${ch.resolution || 'Live'}`,
                      logo: ch.logo || null,
                      epgNow: prog.startMs <= nowClock && prog.endMs > nowClock ? prog : null,
                      queue: guideQueue
                    });
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-black hover:bg-sky-400 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" /> Watch Channel
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
