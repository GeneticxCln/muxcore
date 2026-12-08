import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Film, Play, Search, Tv, X } from 'lucide-react';
import type { VodItem } from '../types';
import { apiFetch, fmtNum } from '../lib/api';
import type { PreviewTarget } from '../components/HlsPreviewModal';

interface VodViewProps {
  onPreview: (target: PreviewTarget) => void;
  onToast: (msg: string, level?: 'ok' | 'warn' | 'bad' | 'info') => void;
}

type CatalogKey = 'movies' | 'series' | 'nsfw_movies' | 'nsfw_series';

interface SeriesMeta {
  name?: string;
  description?: string;
  poster?: string;
  videos?: Array<{
    id: string;
    title: string;
    season?: number;
    episode?: number;
  }>;
}

export function VodView({ onPreview, onToast }: VodViewProps) {
  const [catalog, setCatalog] = useState<CatalogKey>('movies');
  const [items, setItems] = useState<VodItem[]>([]);
  const [genres, setGenres] = useState<string[]>([]);
  const [genre, setGenre] = useState('');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [seriesModal, setSeriesModal] = useState<{ item: VodItem; loading: boolean; meta: SeriesMeta | null } | null>(null);
  const seriesReqIdRef = useRef(0);
  const pageSize = 24;

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 200);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(async () => {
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
      setItems(data.items || []);
      setTotal(data.total || 0);
      setGenres(data.genres || []);
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setLoading(false);
    }
  }, [catalog, genre, debouncedSearch, page, onToast]);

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

  const openSeries = async (item: VodItem) => {
    const reqId = ++seriesReqIdRef.current;
    setSeriesModal({ item, loading: true, meta: null });
    try {
      const res = await apiFetch<{ meta: SeriesMeta }>(`/api/vod/series/${encodeURIComponent(item.id)}`);
      if (seriesReqIdRef.current !== reqId) return;
      setSeriesModal({ item, loading: false, meta: res.meta });
    } catch (err) {
      if (seriesReqIdRef.current !== reqId) return;
      onToast((err as Error).message, 'bad');
      setSeriesModal({ item, loading: false, meta: null });
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const tabs: Array<{ key: CatalogKey; label: string }> = [
    { key: 'movies', label: 'Movies' },
    { key: 'series', label: 'TV Shows' },
    { key: 'nsfw_movies', label: 'Adult Movies' },
    { key: 'nsfw_series', label: 'Adult Shows' }
  ];

  return (
    <div className="space-y-4">
      {/* Sub-tabs + Search */}
      <div className="oled-card flex flex-wrap items-center gap-2.5 rounded-xl p-3">
        <div className="flex items-center gap-1 rounded-lg bg-black p-1 border border-zinc-900">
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
            placeholder="Instant FTS5 search across 90,000+ titles…"
            className="w-full rounded-lg border border-zinc-800 bg-black pl-9 pr-3 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 focus:border-sky-500/60 outline-none"
          />
        </div>

        <select
          value={genre}
          onChange={(e) => {
            setGenre(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-zinc-800 bg-black px-3 py-1.5 text-xs text-zinc-200 outline-none max-w-[210px]"
        >
          <option value="">All Genres ({genres.length})</option>
          {genres.map((g) => (
            <option key={g} value={g}>
              {g}
            </option>
          ))}
        </select>

        <span className="ml-auto text-xs font-mono text-zinc-500">{fmtNum(total)} titles</span>
      </div>

      {/* Poster Grid */}
      {loading ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3">
          {Array.from({ length: 12 }).map((_, i) => (
            <div key={i} className="aspect-[2/3] rounded-xl border border-zinc-900 bg-[#090a0d] animate-pulse" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-zinc-900 bg-[#090a0d] py-16 text-center">
          <Film className="w-8 h-8 text-zinc-700 mx-auto mb-2" />
          <div className="text-sm text-zinc-400">No VOD titles match your filter</div>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3">
          {items.map((item) => (
            <div
              key={item.id}
              className="oled-card oled-card-interactive group flex flex-col rounded-xl overflow-hidden"
            >
              <div className="relative aspect-[2/3] w-full bg-zinc-950 overflow-hidden">
                {item.poster ? (
                  <img
                    src={item.poster}
                    alt={item.name}
                    loading="lazy"
                    className="h-full w-full object-cover group-hover:scale-105 transition duration-300"
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).style.display = 'none';
                    }}
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-zinc-700">
                    {item.kind === 'movie' ? <Film className="w-8 h-8" /> : <Tv className="w-8 h-8" />}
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
                      className="rounded-md border border-zinc-800 bg-black px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-900 cursor-pointer"
                    >
                      VLC
                    </button>
                    <button
                      onClick={() => onPreview({ kind: 'movie', id: item.id, title: item.name, subtitle: item.group })}
                      className="rounded-md border border-zinc-800 bg-black px-2 py-1 text-[11px] text-zinc-400 hover:text-sky-300 cursor-pointer"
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
          ))}
        </div>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between rounded-xl border border-zinc-900 bg-[#090a0d] px-4 py-2.5 text-xs">
          <button
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={page <= 1}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 px-3 py-1.5 text-zinc-300 disabled:opacity-40 hover:bg-zinc-900 cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" /> Prev
          </button>
          <span className="font-mono text-zinc-400">
            Page {page} / {totalPages}
          </span>
          <button
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            disabled={page >= totalPages}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 px-3 py-1.5 text-zinc-300 disabled:opacity-40 hover:bg-zinc-900 cursor-pointer"
          >
            Next <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Series Inspector Modal */}
      {seriesModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4"
          onClick={closeSeries}
        >
          <div
            className="w-full max-w-2xl max-h-[82vh] flex flex-col rounded-xl border border-zinc-800 bg-[#090a0d] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-zinc-100 truncate">{seriesModal.item.name}</h3>
                <p className="text-xs text-zinc-500">{seriesModal.item.group}</p>
              </div>
              <button onClick={closeSeries} className="text-zinc-400 hover:text-zinc-100 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="overflow-y-auto p-4 space-y-2">
              {seriesModal.loading ? (
                <div className="py-12 text-center text-xs text-zinc-400">Fetching seasons & episodes from Xtream portal…</div>
              ) : !seriesModal.meta?.videos?.length ? (
                <div className="py-12 text-center text-xs text-zinc-500">No episodes returned by upstream portal.</div>
              ) : (
                seriesModal.meta.videos.map((ep) => {
                  const epId = ep.id.replace(/^vod_ep_/, '');
                  const epLabel = `S${String(ep.season ?? 1).padStart(2, '0')}E${String(ep.episode ?? 1).padStart(2, '0')} · ${ep.title}`;
                  return (
                    <div
                      key={ep.id}
                      className="flex items-center justify-between gap-3 rounded-lg border border-zinc-900 bg-black/60 px-3.5 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-zinc-200 truncate">{epLabel}</div>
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
                          className="rounded-md border border-zinc-800 bg-black px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-zinc-900 cursor-pointer"
                        >
                          VLC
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
