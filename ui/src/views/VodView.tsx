import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Clock, Film, Play, Search, Tv, X } from 'lucide-react';
import type { StatusResponse, VodItem } from '../types';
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
type SortKey = 'default' | 'rating' | 'year' | 'alpha';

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
  const [genre, setGenre] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('default');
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
      if (genre) qs.set('genre', genre);
      if (debouncedSearch) qs.set('search', debouncedSearch);
      const data = await apiFetch<{
        items: VodItem[];
        total: number;
        genres: string[];
      }>(`/api/vod/browse?${qs.toString()}`);
      if (loadReqIdRef.current !== reqId) return;
      setItems(data.items || []);
      setTotal(data.total || 0);
      setGenres(data.genres || []);
    } catch (err) {
      if (loadReqIdRef.current !== reqId) return;
      onToast((err as Error).message, 'bad');
    } finally {
      if (loadReqIdRef.current === reqId) setLoading(false);
    }
  }, [catalog, genre, debouncedSearch, page, pageSize, onToast]);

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

  const displayItems = useMemo(() => {
    if (sortBy === 'default') return items;
    const copy = [...items];
    if (sortBy === 'rating') {
      copy.sort((a, b) => (Number(b.rating) || 0) - (Number(a.rating) || 0));
    } else if (sortBy === 'year') {
      copy.sort((a, b) => (Number(b.year) || 0) - (Number(a.year) || 0));
    } else if (sortBy === 'alpha') {
      copy.sort((a, b) => a.name.localeCompare(b.name));
    }
    return copy;
  }, [items, sortBy]);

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

      {/* Sub-tabs + Search + Sort */}
      <div className="oled-card flex flex-wrap items-center gap-2.5 rounded-xl p-3">
        <div className="flex items-center gap-1 rounded-lg bg-black p-1 border border-white/[0.08]">
          {tabs.map((t) => (
            <button
              key={t.key}
              onClick={() => {
                setCatalog(t.key);
                setGenre('');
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
          value={genre}
          onChange={(e) => {
            setGenre(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-white/[0.08] bg-black px-3 py-1.5 text-xs text-zinc-200 outline-none max-w-[200px]"
        >
          <option value="">All Genres ({genres.length})</option>
          {genres.map((g) => (
            <option key={g} value={g}>
              {g}
            </option>
          ))}
        </select>

        <select
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as SortKey)}
          className="rounded-lg border border-white/[0.08] bg-black px-2.5 py-1.5 text-xs text-zinc-200 outline-none"
          aria-label="Sort VOD items"
        >
          <option value="default">Sort: Default</option>
          <option value="rating">Sort: Rating</option>
          <option value="year">Sort: Year</option>
          <option value="alpha">Sort: A–Z</option>
        </select>

        <span className="ml-auto text-xs font-mono text-zinc-500">{fmtNum(total)} titles</span>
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
                </div>

                <div className="flex flex-1 flex-col justify-between p-2.5">
                  <div>
                    <h3 className="text-xs font-semibold text-zinc-100 line-clamp-2 leading-snug" title={item.name}>
                      {item.name}
                    </h3>
                    <div className="mt-1 text-[10px] text-zinc-500 truncate">
                      {item.group} {item.year ? `· ${item.year}` : ''}
                    </div>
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
