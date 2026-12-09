import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckSquare,
  Copy,
  Eye,
  EyeOff,
  Play,
  Plus,
  Power,
  RefreshCw,
  Search,
  Square,
  X
} from 'lucide-react';
import type { SourceItem } from '../types';
import { apiFetch, copyToClipboard, fmtNum } from '../lib/api';
import type { PreviewTarget } from '../components/HlsPreviewModal';
import { PaginationBar } from '../components/PaginationBar';

interface SourcesViewProps {
  initialFilter?: { stage?: string; activeOnly?: boolean; errorFilter?: string };
  onClearInitialFilter?: () => void;
  onPreview?: (target: PreviewTarget) => void;
  onToast: (msg: string, level?: 'ok' | 'warn' | 'bad' | 'info') => void;
}

export function SourcesView({ initialFilter, onClearInitialFilter, onPreview, onToast }: SourcesViewProps) {
  const [items, setItems] = useState<SourceItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(40);
  const [stage, setStage] = useState(initialFilter?.stage || '');
  const [originType, setOriginType] = useState('');
  const [activeOnly, setActiveOnly] = useState(Boolean(initialFilter?.activeOnly));
  const [errorFilter, setErrorFilter] = useState(initialFilter?.errorFilter || '');
  const [sortBy, setSortBy] = useState<'default' | 'latency' | 'stage'>('default');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [revealed, setRevealed] = useState<Record<number, boolean>>({});
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [probingId, setProbingId] = useState<number | null>(null);

  // Add single URL modal
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [addName, setAddName] = useState('');
  const [addGroup, setAddGroup] = useState('Custom');
  const [addUrl, setAddUrl] = useState('');
  const [addProbe, setAddProbe] = useState(true);
  const [adding, setAdding] = useState(false);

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

  useEffect(() => {
    if (!addModalOpen) return;
    const onEsc = (e: KeyboardEvent) => {
      // A dialog layered above (palette / confirm / token) owns Escape first
      if (e.key === 'Escape' && !document.querySelector('[data-modal-layer="top"]')) setAddModalOpen(false);
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [addModalOpen]);

  const loadReqIdRef = useRef(0);

  const load = useCallback(async () => {
    const reqId = ++loadReqIdRef.current;
    setLoading(true);
    try {
      const qs = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
      if (stage === 'iptv_playlist') {
        qs.set('sourceType', 'iptv_playlist');
      } else if (stage) {
        qs.set('stage', stage);
      }
      if (originType) qs.set('originType', originType);
      if (activeOnly) qs.set('activeOnly', '1');
      if (errorFilter) qs.set('errorFilter', errorFilter);
      if (debouncedSearch) qs.set('search', debouncedSearch);
      const data = await apiFetch<{ items: SourceItem[]; total: number }>(`/api/sources?${qs.toString()}`);
      if (loadReqIdRef.current !== reqId) return;
      setItems(data.items || []);
      setTotal(data.total || 0);
      setSelectedIds([]);
    } catch (err) {
      if (loadReqIdRef.current !== reqId) return;
      onToast((err as Error).message, 'bad');
    } finally {
      if (loadReqIdRef.current === reqId) setLoading(false);
    }
  }, [page, pageSize, stage, originType, activeOnly, errorFilter, debouncedSearch, onToast]);

  useEffect(() => {
    load();
  }, [load]);

  const displayItems = useMemo(() => {
    if (sortBy === 'default') return items;
    const copy = [...items];
    if (sortBy === 'latency') {
      copy.sort((a, b) => (a.latency_ms ?? 999999) - (b.latency_ms ?? 999999));
    } else if (sortBy === 'stage') {
      copy.sort((a, b) => (a.stage || '').localeCompare(b.stage || ''));
    }
    return copy;
  }, [items, sortBy]);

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

  const runBulk = async (action: 'probe' | 'enable' | 'disable') => {
    if (selectedIds.length === 0) return;
    setBulkBusy(true);
    try {
      // Backend caps each bulk request at 40 ids; chunk so large selections are never silently truncated
      let count = 0;
      let playable = 0;
      for (let i = 0; i < selectedIds.length; i += 40) {
        const chunk = selectedIds.slice(i, i + 40);
        const res = await apiFetch<{ count: number; playable?: number }>('/api/sources/bulk', {
          method: 'POST',
          json: { action, ids: chunk }
        });
        count += res.count || 0;
        playable += res.playable || 0;
      }
      if (action === 'probe') {
        onToast(`Bulk probed ${count} source(s): ${playable} playable`, 'ok');
      } else {
        onToast(`Bulk ${action}d ${count} source(s)`, 'ok');
      }
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleAddSource = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addUrl.trim()) return;
    setAdding(true);
    try {
      const res = await apiFetch<{ probeResult?: { stage?: string; error?: string } | null }>('/api/sources/add', {
        method: 'POST',
        json: {
          name: addName.trim() || 'Custom Stream',
          group: addGroup.trim() || 'Custom',
          url: addUrl.trim(),
          probe: addProbe
        }
      });
      onToast(
        `Added custom stream${res.probeResult?.stage ? ` (probe: ${res.probeResult.stage})` : ''}`,
        res.probeResult?.stage === 'dead' ? 'warn' : 'ok'
      );
      setAddModalOpen(false);
      setAddName('');
      setAddUrl('');
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setAdding(false);
    }
  };

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const allSelected = displayItems.length > 0 && selectedIds.length === displayItems.length;
  const toggleSelectAll = () => {
    setSelectedIds(allSelected ? [] : displayItems.map((s) => s.id));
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
      <div className="oled-card flex flex-wrap items-center gap-2 rounded-xl p-3">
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

        <select
          value={originType}
          onChange={(e) => {
            setOriginType(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-white/[0.08] bg-black px-2.5 py-1.5 text-xs text-zinc-200 outline-none"
          aria-label="Filter by source origin"
        >
          <option value="">All Origins</option>
          <option value="local_doc">Local doc/</option>
          <option value="remote_m3u">Remote M3U</option>
        </select>

        <select
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as 'default' | 'latency' | 'stage')}
          className="rounded-lg border border-white/[0.08] bg-black px-2.5 py-1.5 text-xs text-zinc-200 outline-none"
          aria-label="Sort sources"
        >
          <option value="default">Sort: Default</option>
          <option value="latency">Sort: Fastest</option>
          <option value="stage">Sort: Stage</option>
        </select>

        <button
          onClick={() => {
            setActiveOnly((v) => !v);
            setPage(1);
          }}
          className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
            activeOnly
              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
              : 'border-white/[0.08] bg-black text-zinc-400 hover:text-zinc-200'
          }`}
        >
          Active Only
        </button>

        <button
          onClick={() => setAddModalOpen(true)}
          className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-black hover:bg-emerald-400 transition cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" /> Add URL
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

      {/* Bulk Action Bar */}
      {selectedIds.length > 0 && (
        <div className="oled-card flex flex-wrap items-center justify-between gap-2 rounded-xl border-sky-500/30 bg-sky-500/[0.06] px-4 py-2.5 text-xs">
          <span className="font-mono text-sky-200">
            <strong>{selectedIds.length}</strong> source{selectedIds.length === 1 ? '' : 's'} selected
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              disabled={bulkBusy}
              onClick={() => runBulk('probe')}
              className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/20 px-2.5 py-1 text-[11px] font-semibold text-sky-200 hover:bg-sky-500/30 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${bulkBusy ? 'animate-spin' : ''}`} /> Bulk Probe
            </button>
            <button
              disabled={bulkBusy}
              onClick={() => runBulk('enable')}
              className="rounded-md border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50 cursor-pointer"
            >
              Bulk Enable
            </button>
            <button
              disabled={bulkBusy}
              onClick={() => runBulk('disable')}
              className="rounded-md border border-rose-500/35 bg-rose-500/15 px-2.5 py-1 text-[11px] font-semibold text-rose-300 hover:bg-rose-500/25 disabled:opacity-50 cursor-pointer"
            >
              Bulk Disable
            </button>
            <button
              onClick={() => setSelectedIds([])}
              className="text-zinc-400 hover:text-zinc-200 text-[11px] px-1.5 cursor-pointer"
            >
              Clear
            </button>
          </div>
        </div>
      )}

      {/* Table */}
      <div className="oled-card rounded-xl overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-white/[0.06] text-[11px] uppercase tracking-wider text-zinc-500">
              <th className="pl-4 pr-2 py-3 w-8">
                <button
                  type="button"
                  onClick={toggleSelectAll}
                  className="text-zinc-400 hover:text-sky-300 cursor-pointer"
                  aria-label={allSelected ? 'Deselect all' : 'Select all'}
                >
                  {allSelected ? <CheckSquare className="w-4 h-4 text-sky-400" /> : <Square className="w-4 h-4" />}
                </button>
              </th>
              <th className="px-3 py-3">Source</th>
              <th className="px-3 py-3">Stage</th>
              <th className="px-3 py-3">Media</th>
              <th className="px-3 py-3">Error / Notes</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.05]">
            {loading ? (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-zinc-500">
                  Loading sources…
                </td>
              </tr>
            ) : displayItems.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-zinc-500">
                  No sources match these filters
                </td>
              </tr>
            ) : (
              displayItems.map((s) => {
                const checked = selectedIds.includes(s.id);
                return (
                  <tr key={s.id} className={`hover:bg-white/[0.02] ${checked ? 'bg-sky-500/[0.04]' : ''}`}>
                    <td className="pl-4 pr-2 py-2.5">
                      <button
                        type="button"
                        onClick={() => toggleSelect(s.id)}
                        className="text-zinc-500 hover:text-sky-300 cursor-pointer"
                        aria-label={`Select source #${s.id}`}
                      >
                        {checked ? <CheckSquare className="w-4 h-4 text-sky-400" /> : <Square className="w-4 h-4" />}
                      </button>
                    </td>
                    <td className="px-3 py-2.5 max-w-[340px]">
                      <div className="font-medium text-zinc-200 truncate">
                        <span className="font-mono text-zinc-500 mr-1.5">#{s.id}</span>
                        {s.raw_name || 'Untitled'}
                        {s.origin_type === 'remote_m3u' && (
                          <span className="ml-1.5 rounded bg-indigo-500/15 border border-indigo-500/30 px-1 py-0.5 text-[9px] font-mono text-indigo-300">
                            REMOTE
                          </span>
                        )}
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
                        {onPreview && Boolean(s.is_active) && (s.stage === 'playable' || s.stage === 'valid_media') && (
                          <button
                            onClick={() =>
                              onPreview({
                                kind: 'live',
                                id: String(s.id),
                                channelId: s.channel_id || undefined,
                                title: s.raw_name || `Source #${s.id}`,
                                subtitle: `${s.resolution || s.stage}${s.latency_ms ? ` · ${s.latency_ms}ms` : ''}`
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/12 px-2 py-1 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/20 cursor-pointer"
                            title="Preview stream"
                          >
                            <Play className="w-3 h-3" />
                          </button>
                        )}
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
                              ? 'border-white/[0.08] bg-black text-zinc-400 hover:text-rose-300'
                              : 'border-emerald-500/35 bg-emerald-500/12 text-emerald-300'
                          }`}
                        >
                          <Power className="w-3 h-3" />
                          {s.is_active ? 'Disable' : 'Enable'}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <PaginationBar
        page={page}
        totalPages={totalPages}
        totalItems={total}
        pageSize={pageSize}
        pageSizeOptions={[25, 40, 80]}
        onPageChange={setPage}
        onPageSizeChange={(n) => {
          setPageSize(n);
          setPage(1);
        }}
      />

      {/* Add Single URL Modal */}
      {addModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
          onClick={() => setAddModalOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Add Custom Stream URL"
        >
          <form
            onSubmit={handleAddSource}
            onClick={(e) => e.stopPropagation()}
            className="oled-card w-full max-w-md rounded-2xl p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-zinc-100">Add Single Stream / Playlist URL</h3>
              <button type="button" onClick={() => setAddModalOpen(false)} className="text-zinc-400 hover:text-zinc-100 cursor-pointer" aria-label="Close">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1">Channel / Stream Name</label>
                <input
                  value={addName}
                  onChange={(e) => setAddName(e.target.value)}
                  placeholder="e.g. News Live HD"
                  className="w-full rounded-lg border border-white/[0.1] bg-black px-3 py-1.5 text-xs text-zinc-100 outline-none focus:border-sky-500/60"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1">Category / Group</label>
                <input
                  value={addGroup}
                  onChange={(e) => setAddGroup(e.target.value)}
                  placeholder="Custom"
                  className="w-full rounded-lg border border-white/[0.1] bg-black px-3 py-1.5 text-xs text-zinc-100 outline-none focus:border-sky-500/60"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1">Stream or M3U URL</label>
                <input
                  required
                  type="url"
                  value={addUrl}
                  onChange={(e) => setAddUrl(e.target.value)}
                  placeholder="https://example.com/live/stream.m3u8"
                  className="w-full rounded-lg border border-white/[0.1] bg-black px-3 py-1.5 text-xs font-mono text-zinc-100 outline-none focus:border-sky-500/60"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={addProbe}
                  onChange={(e) => setAddProbe(e.target.checked)}
                  className="accent-sky-500"
                />
                Run live 4-stage probe immediately after saving
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="rounded-lg border border-white/[0.1] bg-black px-3 py-1.5 text-xs text-zinc-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={adding || !addUrl.trim()}
                className="rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-black hover:bg-emerald-400 disabled:opacity-50 cursor-pointer"
              >
                {adding ? 'Adding & Probing…' : 'Save to doc/custom-urls.m3u'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
