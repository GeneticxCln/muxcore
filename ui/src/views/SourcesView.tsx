import { useCallback, useEffect, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Power,
  RefreshCw,
  Search,
  X
} from 'lucide-react';
import type { SourceItem } from '../types';
import { apiFetch, copyToClipboard, fmtNum } from '../lib/api';

interface SourcesViewProps {
  initialFilter?: { stage?: string; activeOnly?: boolean; errorFilter?: string };
  onClearInitialFilter?: () => void;
  onToast: (msg: string, level?: 'ok' | 'warn' | 'bad' | 'info') => void;
}

export function SourcesView({ initialFilter, onClearInitialFilter, onToast }: SourcesViewProps) {
  const [items, setItems] = useState<SourceItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [stage, setStage] = useState(initialFilter?.stage || '');
  const [activeOnly, setActiveOnly] = useState(Boolean(initialFilter?.activeOnly));
  const [errorFilter, setErrorFilter] = useState(initialFilter?.errorFilter || '');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [revealed, setRevealed] = useState<Record<number, boolean>>({});
  const [probingId, setProbingId] = useState<number | null>(null);
  const pageSize = 40;

  useEffect(() => {
    if (initialFilter) {
      setStage(initialFilter.stage || '');
      setActiveOnly(Boolean(initialFilter.activeOnly));
      setErrorFilter(initialFilter.errorFilter || '');
      setPage(1);
      onClearInitialFilter?.();
    }
  }, [initialFilter, onClearInitialFilter]);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 220);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
      if (stage === 'iptv_playlist') {
        qs.set('sourceType', 'iptv_playlist');
      } else if (stage) {
        qs.set('stage', stage);
      }
      if (activeOnly) qs.set('activeOnly', '1');
      if (errorFilter) qs.set('errorFilter', errorFilter);
      if (debouncedSearch) qs.set('search', debouncedSearch);
      const data = await apiFetch<{ items: SourceItem[]; total: number }>(`/api/sources?${qs.toString()}`);
      setItems(data.items || []);
      setTotal(data.total || 0);
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setLoading(false);
    }
  }, [page, stage, activeOnly, errorFilter, debouncedSearch, onToast]);

  useEffect(() => {
    load();
  }, [load]);

  const probeSource = async (s: SourceItem) => {
    setProbingId(s.id);
    try {
      const res = await apiFetch<{ result: { stage: string; resolution?: string; error?: string } }>(
        `/api/sources/${s.id}/probe`,
        { method: 'POST' }
      );
      const r = res.result;
      onToast(
        `Probe #${s.id}: ${r.stage}${r.resolution ? ` · ${r.resolution}` : ''}${r.error ? ` — ${r.error}` : ''}`,
        r.stage === 'playable' ? 'ok' : r.stage === 'dead' ? 'bad' : 'warn'
      );
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setProbingId(null);
    }
  };

  const toggleSource = async (s: SourceItem) => {
    try {
      await apiFetch(`/api/sources/${s.id}/toggle`, {
        method: 'POST',
        json: { active: !s.is_active }
      });
      onToast(`Source #${s.id} ${!s.is_active ? 'enabled' : 'disabled'}`, 'ok');
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  };

  const stageTone = (st: string) => {
    if (st === 'playable') return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
    if (st === 'valid_media') return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
    if (st === 'iptv_playlist' || st === 'valid_playlist') return 'bg-purple-500/15 text-purple-300 border-purple-500/30';
    if (st === 'dead') return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
    return 'bg-zinc-900 text-zinc-400 border-zinc-800';
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="space-y-4">
      {/* Filters */}
      <div className="oled-card flex flex-wrap items-center gap-2.5 rounded-xl p-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by channel name, host, or URL…"
            className="w-full rounded-lg border border-white/[0.08] bg-black pl-9 pr-3 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-sky-500/60"
          />
        </div>

        <div className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-black p-0.5">
          {[
            { id: '', label: 'All' },
            { id: 'playable', label: 'Playable' },
            { id: 'valid_media', label: 'Valid Media' },
            { id: 'iptv_playlist', label: 'Playlists' },
            { id: 'dead', label: 'Dead' }
          ].map((opt) => (
            <button
              key={opt.id}
              onClick={() => {
                setStage(opt.id);
                setPage(1);
              }}
              className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
                stage === opt.id ? 'bg-sky-500 text-black' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <button
          onClick={() => {
            setActiveOnly((v) => !v);
            setPage(1);
          }}
          className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
            activeOnly
              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
              : 'border-zinc-800 bg-black text-zinc-400 hover:text-zinc-200'
          }`}
        >
          Active Only
        </button>

        {errorFilter && (
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/35 bg-rose-500/12 px-2.5 py-1 text-xs text-rose-300">
            <span className="font-mono max-w-[180px] truncate">err: {errorFilter}</span>
            <button
              onClick={() => {
                setErrorFilter('');
                onClearInitialFilter?.();
              }}
              className="hover:text-white cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          </span>
        )}

        <span className="ml-auto text-xs font-mono text-zinc-500">{fmtNum(total)} sources</span>
      </div>

      {/* Table */}
      <div className="oled-card rounded-xl overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-zinc-900 text-[11px] uppercase tracking-wider text-zinc-500">
              <th className="px-4 py-3">Source</th>
              <th className="px-3 py-3">Stage</th>
              <th className="px-3 py-3">Media</th>
              <th className="px-3 py-3">Error / Notes</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-900/80">
            {loading ? (
              <tr>
                <td colSpan={5} className="px-4 py-10 text-center text-zinc-500">
                  Loading sources…
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-10 text-center text-zinc-500">
                  No sources match these filters
                </td>
              </tr>
            ) : (
              items.map((s) => (
                <tr key={s.id} className="hover:bg-zinc-950/60">
                  <td className="px-4 py-2.5 max-w-[340px]">
                    <div className="font-medium text-zinc-200 truncate">
                      <span className="font-mono text-zinc-500 mr-1.5">#{s.id}</span>
                      {s.raw_name || 'Untitled'}
                    </div>
                    <div className="flex items-center gap-1.5 mt-1">
                      <span className="font-mono text-[10px] text-zinc-500 truncate max-w-[260px]">
                        {revealed[s.id] ? s.url : s.masked_url}
                      </span>
                      <button
                        onClick={() => setRevealed((p) => ({ ...p, [s.id]: !p[s.id] }))}
                        className="text-zinc-500 hover:text-zinc-200 cursor-pointer"
                        title={revealed[s.id] ? 'Mask URL' : 'Reveal full URL'}
                      >
                        {revealed[s.id] ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                      </button>
                      <button
                        onClick={async () => {
                          await copyToClipboard(s.url);
                          onToast(`Copied URL for #${s.id}`, 'ok');
                        }}
                        className="text-zinc-500 hover:text-sky-300 cursor-pointer"
                        title="Copy URL"
                      >
                        <Copy className="w-3 h-3" />
                      </button>
                    </div>
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <span className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-mono ${stageTone(s.stage)}`}>
                      {s.stage}
                    </span>
                    {s.is_active ? (
                      <span className="ml-1.5 text-[10px] font-mono text-emerald-400">ACTIVE</span>
                    ) : null}
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap font-mono text-[11px] text-zinc-400">
                    {s.resolution || '—'} {s.video_codec ? `· ${s.video_codec}` : ''}{' '}
                    {s.latency_ms ? `· ${s.latency_ms}ms` : ''}
                  </td>
                  <td className="px-3 py-2.5 max-w-[240px]">
                    <span className="text-[11px] font-mono text-rose-300/80 truncate block" title={s.last_error || ''}>
                      {s.last_error || '—'}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 whitespace-nowrap text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        onClick={() => probeSource(s)}
                        disabled={probingId === s.id}
                        className="inline-flex items-center gap-1 rounded-md border border-sky-500/35 bg-sky-500/12 px-2.5 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/20 cursor-pointer"
                      >
                        <RefreshCw className={`w-3 h-3 ${probingId === s.id ? 'animate-spin' : ''}`} />
                        Probe
                      </button>
                      <button
                        onClick={() => toggleSource(s)}
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium cursor-pointer ${
                          s.is_active
                            ? 'border-zinc-800 bg-black text-zinc-400 hover:text-rose-300'
                            : 'border-emerald-500/35 bg-emerald-500/12 text-emerald-300'
                        }`}
                      >
                        <Power className="w-3 h-3" />
                        {s.is_active ? 'Disable' : 'Enable'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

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
    </div>
  );
}
