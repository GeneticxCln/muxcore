import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Clock, Film, Flame, Play, Search, Sparkles, Star, Tv, X } from 'lucide-react';
import type { StatusResponse, VodFacets, VodItem } from '../types';
import { apiFetch, fmtNum } from '../lib/api';
import { clearRecentWatches, useRecentWatches } from '../lib/preferences';
import type { PreviewTarget } from '../components/HlsPreviewModal';
import { PaginationBar } from '../components/PaginationBar';

interface VodViewProps {
  status?: StatusResponse | null;
  initialSeries?: VodItem | null;
  onClearInitialSeries?: () => void;
  onPreview: (target: PreviewTarget) => void;
  onToast: (msg: string, level?: 'ok' | 'warn' | 'bad' | 'info') => void;
}

type CatalogKey = 'movies' | 'series' | 'nsfw_movies' | 'nsfw_series';
type SortKey = 'popular' | 'newest' | 'rating' | 'year' | 'alpha' | 'default';
type PresetKey = 'all' | 'popular' | 'newest' | 'new_releases' | 'top_rated' | 'uhd';

interface SeriesEpisode {
  id: string;
  title: string;
  season?: number;
  episode?: number;
  overview?: string;
}

interface SeriesMeta {
  name?: string;
  description?: string;
  poster?: string;
  videos?: SeriesEpisode[];
}

export function VodView({ status, initialSeries, onClearInitialSeries, onPreview, onToast }: VodViewProps) {
  const [catalog, setCatalog] = useState<CatalogKey>('movies');
  const [items, setItems] = useState<VodItem[]>([]);
  const [genres, setGenres] = useState<string[]>([]);
  const [facets, setFacets] = useState<VodFacets | null>(null);
  const [preset, setPreset] = useState<PresetKey>('popular');
  const [category, setCategory] = useState('');
  const [genre, setGenre] = useState('');
  const [country, setCountry] = useState('');
  const [language, setLanguage] = useState('');
  const [decadeId, setDecadeId] = useState('');
  const [minRating, setMinRating] = useState('');
  const [quality, setQuality] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('popular');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(24);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [brokenPosters, setBrokenPosters] = useState<Record<string, boolean>>({});
  const [selectedSeason, setSelectedSeason] = useState<number>(1);
  const [seriesModal, setSeriesModal] = useState<{ item: VodItem; loading: boolean; meta: SeriesMeta | null } | null>(null);
  const seriesReqIdRef = useRef(0);
  const loadReqIdRef = useRef(0);
  const recentAll = useRecentWatches();
  const recentVod = useMemo(() => recentAll.filter((r) => r.kind === 'movie' || r.kind === 'episode').slice(0, 8), [recentAll]);

  const decadeRange = (facets?.decades || []).find((d) => d.id === decadeId) || null;
  // Keep primitives in `load`'s dependencies: `facets` is a fresh object on every
  // response, so depending on the derived decade object caused an endless refetch loop.
  const decadeMinYear = decadeRange?.minYear;
  const decadeMaxYear = decadeRange?.maxYear;

  const resetFilters = useCallback(() => {
    setPreset('popular');
    setCategory('');
    setGenre('');
    setCountry('');
    setLanguage('');
    setDecadeId('');
    setMinRating('');
    setQuality('');
    setSortBy('popular');
    setSearch('');
    setDebouncedSearch('');
    setPage(1);
  }, []);

  const applyPreset = (next: PresetKey) => {
    setPreset(next);
    setPage(1);
    if (next === 'all') {
      setSortBy('default');
      setDecadeId('');
      setMinRating('');
      setQuality('');
    } else if (next === 'popular') {
      setSortBy('popular');
      setDecadeId('');
      setMinRating('');
      setQuality('');
    } else if (next === 'newest') {
      setSortBy('newest');
      setDecadeId('');
      setMinRating('');
      setQuality('');
    } else if (next === 'new_releases') {
      setSortBy('year');
      setDecadeId('new');
      setMinRating('');
      setQuality('');
    } else if (next === 'top_rated') {
      setSortBy('rating');
      setDecadeId('');
      setMinRating('7.5');
      setQuality('');
    } else if (next === 'uhd') {
      setSortBy('popular');
      setDecadeId('');
      setMinRating('');
      setQuality('4K');
    }
  };

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 200);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    if (!seriesModal) return;
    const onEsc = (e: KeyboardEvent) => {
      // A dialog layered above (palette / confirm / token) owns Escape first
      if (e.key === 'Escape' && !document.querySelector('[data-modal-layer="top"]')) closeSeries();
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [seriesModal]);

  const load = useCallback(async () => {
    const reqId = ++loadReqIdRef.current;
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        catalog,
        page: String(page),
        pageSize: String(pageSize)
      });
      if (sortBy && sortBy !== 'default') qs.set('sort', sortBy);
      if (category) qs.set('category', category);
      if (genre) qs.set('genre', genre);
      if (country) qs.set('country', country);
      if (language) qs.set('language', language);
      if (decadeMinYear !== undefined && decadeMaxYear !== undefined) {
        qs.set('minYear', String(decadeMinYear));
        qs.set('maxYear', String(decadeMaxYear));
      } else if (decadeId === 'new') {
        const curY = new Date().getFullYear();
        qs.set('minYear', String(curY - 1));
      }
      if (minRating) qs.set('minRating', minRating);
      if (quality) qs.set('quality', quality);
      if (debouncedSearch) qs.set('search', debouncedSearch);
      const data = await apiFetch<{
        items: VodItem[];
        total: number;
        genres: string[];
        facets?: VodFacets;
      }>(`/api/vod/browse?${qs.toString()}`);
      if (loadReqIdRef.current !== reqId) return;
      setItems(data.items || []);
      setTotal(data.total || 0);
      setGenres(data.genres || []);
      if (data.facets) setFacets(data.facets);
    } catch (err) {
      if (loadReqIdRef.current !== reqId) return;
      onToast((err as Error).message, 'bad');
    } finally {
      if (loadReqIdRef.current === reqId) setLoading(false);
    }
  }, [catalog, sortBy, category, genre, country, language, decadeMinYear, decadeMaxYear, decadeId, minRating, quality, debouncedSearch, page, pageSize, onToast]);

  useEffect(() => {
    load();
  }, [load]);

  const launchNative = async (player: 'mpv' | 'vlc', kind: 'movie' | 'episode', id: string, title: string) => {
    try {
      await apiFetch('/api/play-external', {
        method: 'POST',
        json: { player, kind, id, title }
      });
      onToast(`Launched ${player.toUpperCase()} for "${title}"`, 'ok');
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  };

  const closeSeries = () => {
    seriesReqIdRef.current += 1;
    setSeriesModal(null);
  };

  const openSeries = useCallback(async (item: VodItem) => {
    const reqId = ++seriesReqIdRef.current;
    setSeriesModal({ item, loading: true, meta: null });
    try {
      const res = await apiFetch<{ meta: SeriesMeta }>(`/api/vod/series/${encodeURIComponent(item.id)}`);
      if (seriesReqIdRef.current !== reqId) return;
      const seasons = [...new Set((res.meta?.videos || []).map((v) => v.season ?? 1))].sort((a, b) => a - b);
      setSelectedSeason(seasons[0] ?? 1);
      setSeriesModal({ item, loading: false, meta: res.meta });
    } catch (err) {
      if (seriesReqIdRef.current !== reqId) return;
      onToast((err as Error).message, 'bad');
      setSeriesModal({ item, loading: false, meta: null });
    }
  }, [onToast]);

  useEffect(() => {
    if (!initialSeries) return;
    setCatalog(initialSeries.isAdult ? 'nsfw_series' : 'series');
    setGenre('');
    setPage(1);
    openSeries(initialSeries);
    onClearInitialSeries?.();
  }, [initialSeries, openSeries, onClearInitialSeries]);

  const displayItems = items;
  const nowSec = Math.floor(Date.now() / 1000);
  const hasActiveFacets = Boolean(category || genre || country || language || decadeId || minRating || quality || debouncedSearch);

  const seasonsList = useMemo(() => {
    const vids = seriesModal?.meta?.videos || [];
    return [...new Set(vids.map((v) => v.season ?? 1))].sort((a, b) => a - b);
  }, [seriesModal]);

  const seasonEpisodes = useMemo(() => {
    const vids = seriesModal?.meta?.videos || [];
    if (seasonsList.length <= 1) return vids;
    return vids.filter((v) => (v.season ?? 1) === selectedSeason);
  }, [seriesModal, seasonsList, selectedSeason]);

  const totalCatalogCount =
    (status?.surfacing?.movies || 0) +
    (status?.surfacing?.series || 0) +
    (status?.surfacing?.nsfwMovies || 0) +
    (status?.surfacing?.nsfwSeries || 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const tabs: Array<{ key: CatalogKey; label: string }> = [
    { key: 'movies', label: 'Movies' },
    { key: 'series', label: 'TV Shows' },
    { key: 'nsfw_movies', label: 'Adult Movies' },
    { key: 'nsfw_series', label: 'Adult Shows' }
  ];

  return (
    <div className="space-y-4">
      {/* Recently Watched VOD Rail */}
      {recentVod.length > 0 && (
        <section className="oled-card rounded-xl px-3.5 py-2.5">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
              <Clock className="w-3.5 h-3.5 text-sky-400" />
              Continue Watching (VOD)
            </div>
            <button onClick={() => clearRecentWatches('vod')} className="text-[10px] text-zinc-500 hover:text-zinc-300 cursor-pointer">
              Clear
            </button>
          </div>
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            {recentVod.map((r) => (
              <button
                key={`${r.kind}-${r.id}`}
                onClick={() =>
                  onPreview({
                    kind: r.kind,
                    id: r.id,
                    title: r.title,
                    subtitle: r.subtitle,
                    logo: r.logo
                  })
                }
                className="flex items-center gap-2 rounded-lg border border-white/[0.08] bg-black/70 px-2.5 py-1.5 text-left hover:border-sky-400/45 hover:bg-sky-500/10 transition shrink-0 max-w-[230px] cursor-pointer group"
              >
                <Play className="w-3 h-3 text-sky-400 shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs font-medium text-zinc-200 truncate group-hover:text-sky-200">{r.title}</div>
                  {r.subtitle && <div className="text-[10px] text-zinc-500 truncate">{r.subtitle}</div>}
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Sub-tabs + Search + Sort + Discovery Presets & Facets */}
      <div className="oled-card space-y-2.5 rounded-xl p-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1 rounded-lg bg-black p-1 border border-white/[0.08]">
            {tabs.map((t) => (
              <button
                key={t.key}
                onClick={() => {
                  setCatalog(t.key);
                  setCategory('');
                  setGenre('');
                  setCountry('');
                  setLanguage('');
                  setDecadeId('');
                  setMinRating('');
                  setQuality('');
                  setPage(1);
                }}
                className={`rounded-md px-3 py-1 text-xs font-semibold transition cursor-pointer ${
                  catalog === t.key ? 'bg-sky-500 text-black' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                totalCatalogCount > 0
                  ? `Instant FTS5 search across ${fmtNum(totalCatalogCount)} titles…`
                  : 'Instant FTS5 search across VOD catalog…'
              }
              className="w-full rounded-lg border border-white/[0.08] bg-black pl-9 pr-3 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 focus:border-sky-500/60 outline-none"
            />
          </div>

          <select
            value={sortBy}
            onChange={(e) => {
              setSortBy(e.target.value as SortKey);
              setPreset('all');
              setPage(1);
            }}
            className="rounded-lg border border-white/[0.08] bg-black px-2.5 py-1.5 text-xs text-zinc-200 outline-none"
            aria-label="Sort VOD items"
          >
            <option value="popular">Sort: Popular</option>
            <option value="newest">Sort: Recently Added</option>
            <option value="rating">Sort: Top Rated</option>
            <option value="year">Sort: Newest Year</option>
            <option value="alpha">Sort: A–Z</option>
            <option value="default">Sort: Default</option>
          </select>

          <span className="ml-auto text-xs font-mono text-zinc-500">{fmtNum(total)} titles</span>
        </div>

        {/* Discovery Presets Row */}
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { key: 'popular' as PresetKey, label: 'Popular', icon: Flame },
            { key: 'newest' as PresetKey, label: 'Recently Added', icon: Sparkles },
            { key: 'new_releases' as PresetKey, label: 'New Releases', icon: null },
            { key: 'top_rated' as PresetKey, label: 'Top Rated 7.5+', icon: Star },
            { key: 'uhd' as PresetKey, label: '4K UHD', icon: null },
            { key: 'all' as PresetKey, label: 'All A–Z', icon: null }
          ].map((p) => {
            const Icon = p.icon;
            const active = preset === p.key;
            return (
              <button
                key={p.key}
                onClick={() => applyPreset(p.key)}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                  active
                    ? 'border-sky-500/50 bg-sky-500/15 text-sky-300'
                    : 'border-white/[0.08] bg-black text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {Icon && <Icon className="w-3 h-3" />}
                {p.label}
              </button>
            );
          })}

          {hasActiveFacets && (
            <button
              onClick={resetFilters}
              className="ml-auto inline-flex items-center gap-1 rounded-full border border-rose-500/35 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-300 hover:bg-rose-500/20 cursor-pointer"
            >
              <X className="w-3 h-3" /> Clear Filters
            </button>
          )}
        </div>

        {/* Facet Filter Bar */}
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <select
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              setPage(1);
            }}
            aria-label="Filter VOD by Genre"
            className="rounded-lg border border-white/[0.08] bg-black px-2.5 py-1.5 text-xs text-zinc-200 outline-none max-w-[180px]"
          >
            <option value="">Genre ({facets?.categories?.length || 0})</option>
            {(facets?.categories || []).map((c) => (
              <option key={c.name} value={c.name}>
                {c.name} ({fmtNum(c.count)})
              </option>
            ))}
          </select>

          <select
            value={country}
            onChange={(e) => {
              setCountry(e.target.value);
              setPage(1);
            }}
            aria-label="Filter VOD by Country"
            className="rounded-lg border border-white/[0.08] bg-black px-2.5 py-1.5 text-xs text-zinc-200 outline-none max-w-[190px]"
          >
            <option value="">Country ({facets?.countries?.length || 0})</option>
            {(facets?.countries || []).map((c) => (
              <option key={c.code} value={c.code}>
                {c.flag ? `${c.flag} ` : ''}{c.name} ({fmtNum(c.count)})
              </option>
            ))}
          </select>

          <select
            value={language}
            onChange={(e) => {
              setLanguage(e.target.value);
              setPage(1);
            }}
            aria-label="Filter VOD by Language"
            className="rounded-lg border border-white/[0.08] bg-black px-2.5 py-1.5 text-xs text-zinc-200 outline-none max-w-[180px]"
          >
            <option value="">Language ({facets?.languages?.length || 0})</option>
            {(facets?.languages || []).map((l) => (
              <option key={l.name} value={l.name}>
                {l.name} ({fmtNum(l.count)})
              </option>
            ))}
          </select>

          <select
            value={decadeId}
            onChange={(e) => {
              setDecadeId(e.target.value);
              setPage(1);
            }}
            aria-label="Filter VOD by Year or Decade"
            className="rounded-lg border border-white/[0.08] bg-black px-2.5 py-1.5 text-xs text-zinc-200 outline-none max-w-[160px]"
          >
            <option value="">Any Year</option>
            {(facets?.decades || []).map((d) => (
              <option key={d.id} value={d.id}>
                {d.label} ({fmtNum(d.count)})
              </option>
            ))}
          </select>

          <select
            value={minRating}
            onChange={(e) => {
              setMinRating(e.target.value);
              setPage(1);
            }}
            aria-label="Filter VOD by Minimum Rating"
            className="rounded-lg border border-white/[0.08] bg-black px-2.5 py-1.5 text-xs text-zinc-200 outline-none"
          >
            <option value="">Any Rating</option>
            <option value="8">★ 8.0+</option>
            <option value="7.5">★ 7.5+</option>
            <option value="7">★ 7.0+</option>
            <option value="6">★ 6.0+</option>
          </select>

          <select
            value={quality}
            onChange={(e) => {
              setQuality(e.target.value);
              setPage(1);
            }}
            aria-label="Filter VOD by Quality"
            className="rounded-lg border border-white/[0.08] bg-black px-2.5 py-1.5 text-xs text-zinc-200 outline-none"
          >
            <option value="">Any Quality</option>
            <option value="4K">4K UHD</option>
            <option value="1080p">1080p FHD</option>
            <option value="720p">720p HD</option>
            <option value="SD">SD</option>
          </select>

          <select
            value={genre}
            onChange={(e) => {
              setGenre(e.target.value);
              setPage(1);
            }}
            aria-label="Filter VOD by Provider Group"
            className="rounded-lg border border-white/[0.08] bg-black px-2.5 py-1.5 text-xs text-zinc-400 outline-none max-w-[190px]"
          >
            <option value="">All Provider Groups ({genres.length})</option>
            {genres.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Poster Grid */}
      {loading ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3">
          {Array.from({ length: 12 }).map((_, i) => (
            <div key={i} className="oled-card rounded-xl overflow-hidden animate-pulse">
              <div className="aspect-[2/3] bg-zinc-900/90" />
              <div className="p-2.5 space-y-1.5">
                <div className="h-3 w-3/4 rounded bg-zinc-800" />
                <div className="h-2.5 w-1/2 rounded bg-zinc-900" />
              </div>
            </div>
          ))}
        </div>
      ) : displayItems.length === 0 ? (
        <div className="oled-card rounded-xl py-16 text-center">
          <Film className="w-8 h-8 text-zinc-700 mx-auto mb-2" />
          <div className="text-sm text-zinc-400">No VOD titles match your filter</div>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3">
          {displayItems.map((item) => {
            const showPoster = Boolean(item.poster && !brokenPosters[item.id]);
            return (
              <div
                key={item.id}
                className="oled-card oled-card-interactive group flex flex-col rounded-xl overflow-hidden"
              >
                <div className="relative aspect-[2/3] w-full bg-zinc-950 overflow-hidden">
                  {showPoster ? (
                    <img
                      src={item.poster!}
                      alt={item.name}
                      loading="lazy"
                      className="h-full w-full object-cover group-hover:scale-105 transition duration-300"
                      onError={() => setBrokenPosters((p) => ({ ...p, [item.id]: true }))}
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-zinc-700 px-3 text-center">
                      {item.kind === 'movie' ? <Film className="w-8 h-8" /> : <Tv className="w-8 h-8" />}
                      <span className="text-[10px] text-zinc-600 line-clamp-2">{item.name}</span>
                    </div>
                  )}
                  {item.rating && Number(item.rating) > 0 && (
                    <span className="absolute top-2 right-2 rounded bg-black/80 border border-amber-500/30 px-1.5 py-0.5 text-[10px] font-mono text-amber-300">
                      ★ {Number(item.rating).toFixed(1)}
                    </span>
                  )}
                  <div className="absolute top-2 left-2 flex flex-col gap-1">
                    {item.quality && (
                      <span
                        className={`rounded px-1.5 py-0.5 text-[9px] font-mono font-semibold border ${
                          item.quality === '4K'
                            ? 'bg-amber-500/20 border-amber-400/40 text-amber-200'
                            : 'bg-sky-500/20 border-sky-400/35 text-sky-200'
                        }`}
                      >
                        {item.quality}
                      </span>
                    )}
                    {item.addedAt && nowSec - item.addedAt <= 14 * 86400 && (
                      <span className="rounded bg-emerald-500/20 border border-emerald-400/40 px-1.5 py-0.5 text-[9px] font-mono font-semibold text-emerald-200">
                        NEW
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-1 flex-col justify-between p-2.5">
                  <div>
                    <h3 className="text-xs font-semibold text-zinc-100 line-clamp-2 leading-snug" title={item.name}>
                      {item.name}
                    </h3>
                    <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px] text-zinc-500">
                      {item.year && <span className="font-mono text-zinc-300">{item.year}</span>}
                      {item.primaryGenre && item.primaryGenre !== 'General' && (
                        <span className="truncate text-zinc-400">· {item.primaryGenre}</span>
                      )}
                      {(!item.primaryGenre || item.primaryGenre === 'General') && item.group && (
                        <span className="truncate">{item.group}</span>
                      )}
                    </div>
                    {(item.country || item.language) && (
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        {item.country && (
                          <span className="rounded bg-zinc-900 border border-white/[0.08] px-1.5 py-0.5 text-[9px] font-mono text-zinc-300">
                            {item.countryFlag ? `${item.countryFlag} ` : ''}{item.country}
                          </span>
                        )}
                        {item.language && (
                          <span className="rounded bg-zinc-900 border border-white/[0.08] px-1.5 py-0.5 text-[9px] text-zinc-400 truncate max-w-[90px]">
                            {item.language}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {item.kind === 'movie' ? (
                    <div className="mt-2.5 flex items-center gap-1">
                      <button
                        onClick={() => launchNative('mpv', 'movie', item.id, item.name)}
                        className="flex-1 inline-flex items-center justify-center gap-1 rounded-md bg-sky-500/15 border border-sky-500/35 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25 transition cursor-pointer"
                      >
                        <Play className="w-3 h-3" /> MPV
                      </button>
                      <button
                        onClick={() => launchNative('vlc', 'movie', item.id, item.name)}
                        className="rounded-md border border-white/[0.08] bg-black px-2 py-1 text-[11px] text-zinc-300 hover:bg-white/[0.06] cursor-pointer"
                      >
                        VLC
                      </button>
                      <button
                        onClick={() => onPreview({ kind: 'movie', id: item.id, title: item.name, subtitle: item.group })}
                        className="rounded-md border border-white/[0.08] bg-black px-2 py-1 text-[11px] text-zinc-400 hover:text-sky-300 cursor-pointer"
                        title="Web preview"
                      >
                        Web
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={() => openSeries(item)}
                      className="mt-2.5 w-full rounded-md bg-indigo-500/15 border border-indigo-500/35 py-1 text-[11px] font-semibold text-indigo-300 hover:bg-indigo-500/25 transition cursor-pointer"
                    >
                      Inspect Episodes
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <PaginationBar
        page={page}
        totalPages={totalPages}
        totalItems={total}
        pageSize={pageSize}
        pageSizeOptions={[24, 48, 72]}
        onPageChange={setPage}
        onPageSizeChange={(n) => {
          setPageSize(n);
          setPage(1);
        }}
      />

      {/* Series Inspector Modal */}
      {seriesModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-sm p-4"
          onClick={closeSeries}
          role="dialog"
          aria-modal="true"
          aria-label={seriesModal.item.name}
        >
          <div
            className="oled-card w-full max-w-2xl max-h-[85vh] flex flex-col rounded-2xl overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-white/[0.08] px-5 py-4">
              <div className="flex items-start gap-3.5 min-w-0">
                {(seriesModal.meta?.poster || seriesModal.item.poster) && (
                  <img
                    src={seriesModal.meta?.poster || seriesModal.item.poster || ''}
                    alt={seriesModal.item.name}
                    className="h-16 w-11 shrink-0 rounded-md object-cover border border-white/[0.1]"
                  />
                )}
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-zinc-100 truncate">{seriesModal.item.name}</h3>
                  <p className="text-xs text-zinc-500">
                    {seriesModal.item.group}
                    {seriesModal.item.year ? ` · ${seriesModal.item.year}` : ''}
                  </p>
                  {seriesModal.meta?.description && (
                    <p className="text-[11px] text-zinc-400 mt-1 line-clamp-2">{seriesModal.meta.description}</p>
                  )}
                </div>
              </div>
              <button onClick={closeSeries} className="text-zinc-400 hover:text-zinc-100 cursor-pointer" aria-label="Close">
                <X className="w-4 h-4" />
              </button>
            </div>

            {seasonsList.length > 1 && (
              <div className="flex items-center gap-1.5 overflow-x-auto border-b border-white/[0.06] bg-[#040507] px-4 py-2">
                {seasonsList.map((s) => (
                  <button
                    key={s}
                    onClick={() => setSelectedSeason(s)}
                    className={`shrink-0 rounded-md px-2.5 py-1 text-[11px] font-mono font-semibold transition cursor-pointer ${
                      selectedSeason === s
                        ? 'bg-sky-500 text-black'
                        : 'border border-white/[0.08] bg-black text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {s === 0 ? 'Specials' : `Season ${s}`}
                  </button>
                ))}
              </div>
            )}

            <div className="overflow-y-auto p-4 space-y-2">
              {seriesModal.loading ? (
                <div className="py-12 text-center text-xs text-zinc-400">Fetching seasons &amp; episodes from Xtream portal…</div>
              ) : !seasonEpisodes.length ? (
                <div className="py-12 text-center text-xs text-zinc-500">No episodes returned by upstream portal.</div>
              ) : (
                seasonEpisodes.map((ep) => {
                  const epId = ep.id;
                  const epLabel = `S${String(ep.season ?? 1).padStart(2, '0')}E${String(ep.episode ?? 1).padStart(2, '0')} · ${ep.title}`;
                  return (
                    <div
                      key={ep.id}
                      className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.06] bg-black/60 px-3.5 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-zinc-200 truncate">{epLabel}</div>
                        {ep.overview && <div className="text-[10px] text-zinc-500 line-clamp-1 mt-0.5">{ep.overview}</div>}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          onClick={() => launchNative('mpv', 'episode', epId, `${seriesModal.item.name} ${epLabel}`)}
                          className="rounded-md bg-sky-500/15 border border-sky-500/35 px-2.5 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25 cursor-pointer"
                        >
                          MPV
                        </button>
                        <button
                          onClick={() => launchNative('vlc', 'episode', epId, `${seriesModal.item.name} ${epLabel}`)}
                          className="rounded-md border border-white/[0.08] bg-black px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-white/[0.06] cursor-pointer"
                        >
                          VLC
                        </button>
                        <button
                          onClick={() => {
                            const showName = seriesModal.item.name;
                            closeSeries();
                            onPreview({
                              kind: 'episode',
                              id: epId,
                              title: `${showName} — ${epLabel}`,
                              subtitle: seriesModal.item.group
                            });
                          }}
                          className="rounded-md border border-white/[0.08] bg-black px-2.5 py-1 text-[11px] text-zinc-400 hover:text-sky-300 cursor-pointer"
                        >
                          Web
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
