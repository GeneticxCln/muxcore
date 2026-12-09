import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  Camera,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderCog,
  FolderInput,
  Layers,
  LayoutGrid,
  List,
  Pencil,
  Play,
  RefreshCw,
  Save,
  Search,
  Square,
  Star,
  Tv,
  X
} from 'lucide-react';
import type { ChannelFacets, ChannelItem, EpgSlot, GroupStat } from '../types';
import {
  apiFetch,
  avatarGradient,
  cleanDisplayName,
  downloadWithAuth,
  fmtNum,
  getApiBase,
  getStoredToken,
  makeInitials
} from '../lib/api';
import { clearRecentWatches, useRecentWatches, useUiPreferences } from '../lib/preferences';
import type { PreviewTarget } from '../components/HlsPreviewModal';
import { PaginationBar } from '../components/PaginationBar';

function epgProgressPct(slot?: EpgSlot | null): number | null {
  if (!slot) return null;
  const start = slot.startMs ?? (slot.start ? Date.parse(slot.start) : NaN);
  const end = slot.endMs ?? (slot.end ? Date.parse(slot.end) : NaN);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return Math.max(0, Math.min(100, Math.round(((Date.now() - start) / (end - start)) * 100)));
}

interface LiveTvViewProps {
  onPreview: (target: PreviewTarget) => void;
  onToast: (msg: string, level?: 'ok' | 'warn' | 'bad' | 'info') => void;
}

interface EpgPayload {
  now?: { title: string; start?: string; end?: string; startIso?: string; endIso?: string; description?: string };
  next?: { title: string; start?: string; end?: string; startIso?: string; endIso?: string };
}

function fmtLocalHm(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function LiveTvView({ onPreview, onToast }: LiveTvViewProps) {
  const [items, setItems] = useState<ChannelItem[]>([]);
  const [genres, setGenres] = useState<string[]>([]);
  const [groups, setGroups] = useState<GroupStat[]>([]);
  const [facets, setFacets] = useState<ChannelFacets | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [genre, setGenre] = useState('');
  const [category, setCategory] = useState('');
  const [country, setCountry] = useState('');
  const [language, setLanguage] = useState('');
  const [quality, setQuality] = useState('');
  const [sortBy, setSortBy] = useState<'default' | 'popular' | 'quality' | 'latency' | 'newest' | 'alpha'>('default');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [includeHidden, setIncludeHidden] = useState(false);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [hdOnly, setHdOnly] = useState(false);
  const [multiMirrorOnly, setMultiMirrorOnly] = useState(false);
  const [hasEpgOnly, setHasEpgOnly] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [bulkGroup, setBulkGroup] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [prefs, updatePrefs] = useUiPreferences();
  const recentAll = useRecentWatches();
  const recentLive = useMemo(() => recentAll.filter((r) => r.kind === 'live').slice(0, 8), [recentAll]);
  const viewMode = prefs.liveViewMode;
  const [loading, setLoading] = useState(true);
  const [brokenLogos, setBrokenLogos] = useState<Record<string, boolean>>({});
  const [groupsModalOpen, setGroupsModalOpen] = useState(false);
  const [groupSearch, setGroupSearch] = useState('');
  const [groupsBusy, setGroupsBusy] = useState(false);
  const [epgChannel, setEpgChannel] = useState<{ ch: ChannelItem; loading: boolean; data: EpgPayload | null } | null>(null);
  const [editChannel, setEditChannel] = useState<{
    ch: ChannelItem;
    name: string;
    group: string;
    logo: string;
    epgTvgId: string;
    saving: boolean;
  } | null>(null);
  const [probingId, setProbingId] = useState<number | null>(null);
  const [pageSize, setPageSize] = useState(24);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const loadReqIdRef = useRef(0);
  const [thumbModal, setThumbModal] = useState<{ idx: number; nonce: number; loading: boolean; error: string | null } | null>(null);
  const [thumbBlobUrl, setThumbBlobUrl] = useState<string | null>(null);

  // Fetch snapshot with the x-admin-token header (the endpoint rejects ?token= query auth)
  const thumbIdx = thumbModal?.idx ?? -1;
  const thumbNonce = thumbModal?.nonce ?? 0;
  useEffect(() => {
    if (thumbIdx < 0) {
      setThumbBlobUrl(null);
      return;
    }
    const ch = items[thumbIdx];
    const sid = ch ? (ch.bestSourceId ?? ch.streams?.[0]?.id ?? null) : null;
    if (!sid) {
      setThumbModal((t) => (t ? { ...t, loading: false, error: 'No active stream source available for this channel.' } : t));
      return;
    }
    let cancelled = false;
    let objUrl: string | null = null;
    setThumbBlobUrl(null);
    const headers: Record<string, string> = {};
    const tok = getStoredToken();
    if (tok) headers['x-admin-token'] = tok;
    fetch(`${getApiBase()}/api/sources/${sid}/thumbnail${thumbNonce > 0 ? '?refresh=1' : ''}`, { headers })
      .then(async (res) => {
        if (!res.ok) {
          let msg = `Snapshot failed (HTTP ${res.status})`;
          try {
            const j = await res.json();
            if (j?.error) msg = String(j.error);
          } catch {
            // non-JSON error body
          }
          throw new Error(msg);
        }
        return res.blob();
      })
      .then((blob) => {
        if (cancelled) return;
        objUrl = URL.createObjectURL(blob);
        setThumbBlobUrl(objUrl);
        setThumbModal((t) => (t ? { ...t, loading: false, error: null } : t));
      })
      .catch((err: Error) => {
        if (cancelled) return;
        setThumbBlobUrl(null);
        setThumbModal((t) => (t ? { ...t, loading: false, error: err.message } : t));
      });
    return () => {
      cancelled = true;
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thumbIdx, thumbNonce]);
  const epgReqRef = useRef(0);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [exportMenuOpen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // A dialog layered above owns Escape; the snapshot lightbox itself is a top layer too
        if (document.querySelector('[data-modal-layer="top"]:not([data-modal-id="snapshot"])')) return;
        if (thumbModal) setThumbModal(null);
        else if (exportMenuOpen) setExportMenuOpen(false);
        else if (editChannel) setEditChannel(null);
        else if (epgChannel) closeEpg();
        else if (groupsModalOpen) setGroupsModalOpen(false);
        return;
      }
      if (thumbModal && items.length > 1) {
        const tag = (e.target as HTMLElement)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target as HTMLElement)?.isContentEditable) return;
        if (document.querySelector('[data-modal-layer="top"]:not([data-modal-id="snapshot"])')) return;
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          setThumbModal((t) =>
            t ? { idx: (t.idx - 1 + items.length) % items.length, nonce: 0, loading: true, error: null } : null
          );
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          setThumbModal((t) =>
            t ? { idx: (t.idx + 1) % items.length, nonce: 0, loading: true, error: null } : null
          );
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editChannel, epgChannel, groupsModalOpen, exportMenuOpen, thumbModal, items.length]);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 220);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(async () => {
    const reqId = ++loadReqIdRef.current;
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize)
      });
      if (genre) qs.set('genre', genre);
      if (category) qs.set('category', category);
      if (country) qs.set('country', country);
      if (language) qs.set('language', language);
      if (quality) qs.set('quality', quality);
      if (sortBy && sortBy !== 'default') qs.set('sort', sortBy);
      if (debouncedSearch) qs.set('search', debouncedSearch);
      if (includeHidden) qs.set('includeHidden', '1');
      if (favoritesOnly) qs.set('favoritesOnly', '1');
      if (hdOnly) qs.set('minHeight', '1080');
      if (multiMirrorOnly) qs.set('multiMirror', '1');
      if (hasEpgOnly) qs.set('hasEpg', '1');
      const data = await apiFetch<{
        items: ChannelItem[];
        total: number;
        genres: string[];
        groups: GroupStat[];
        facets?: ChannelFacets;
      }>(`/api/channels?${qs.toString()}`);
      if (loadReqIdRef.current !== reqId) return;
      setItems(data.items || []);
      setTotal(data.total || 0);
      setGenres(data.genres || []);
      setGroups(data.groups || []);
      if (data.facets) setFacets(data.facets);
      setSelectedIds(new Set());
    } catch (err) {
      if (loadReqIdRef.current !== reqId) return;
      onToast((err as Error).message, 'bad');
    } finally {
      if (loadReqIdRef.current === reqId) setLoading(false);
    }
  }, [page, pageSize, genre, category, country, language, quality, sortBy, debouncedSearch, includeHidden, favoritesOnly, hdOnly, multiMirrorOnly, hasEpgOnly, onToast]);

  useEffect(() => {
    load();
  }, [load]);

  const getSourceId = (ch: ChannelItem) => ch.bestSourceId ?? ch.streams?.[0]?.id ?? null;

  const toggleFavorite = async (ch: ChannelItem) => {
    const next = !ch.isFavorite;
    try {
      await apiFetch(`/api/channels/${encodeURIComponent(ch.id)}/favorite`, {
        method: 'POST',
        json: { favorite: next }
      });
      setItems((prev) => prev.map((c) => (c.id === ch.id ? { ...c, isFavorite: next } : c)));
      onToast(`${next ? 'Pinned' : 'Unpinned'} "${cleanDisplayName(ch.name)}"`, 'ok');
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  };

  const launchExternalSource = async (player: 'mpv' | 'vlc', sid: number, title: string) => {
    try {
      await apiFetch('/api/play-external', {
        method: 'POST',
        json: { player, kind: 'live', id: String(sid), title }
      });
      onToast(`Launched ${player.toUpperCase()} for "${title}"`, 'ok');
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  };

  const launchExternal = async (player: 'mpv' | 'vlc', ch: ChannelItem) => {
    const sid = getSourceId(ch);
    if (!sid) {
      onToast('No active source ID available for this channel', 'warn');
      return;
    }
    await launchExternalSource(player, sid, cleanDisplayName(ch.name));
  };

  const probeSourceId = async (sid: number, label: string) => {
    setProbingId(sid);
    try {
      const res = await apiFetch<{ result: { stage: string; resolution?: string; error?: string } }>(
        `/api/sources/${sid}/probe`,
        { method: 'POST' }
      );
      const r = res.result;
      onToast(
        `Probe "${label}": ${r.stage}${r.resolution ? ` (${r.resolution})` : ''}${r.error ? ` — ${r.error}` : ''}`,
        r.stage === 'playable' ? 'ok' : 'warn'
      );
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setProbingId(null);
    }
  };

  const probeChannel = async (ch: ChannelItem) => {
    const sid = getSourceId(ch);
    if (!sid) return;
    await probeSourceId(sid, cleanDisplayName(ch.name));
  };

  const openEditor = (ch: ChannelItem) => {
    setEditChannel({
      ch,
      name: ch.name,
      group: ch.group || ch.genre || 'General',
      logo: ch.logo || '',
      epgTvgId: ch.epgTvgId || '',
      saving: false
    });
  };

  const saveChannelEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editChannel) return;
    setEditChannel((p) => (p ? { ...p, saving: true } : p));
    try {
      await apiFetch(`/api/channels/${encodeURIComponent(editChannel.ch.id)}`, {
        method: 'PUT',
        json: {
          name: editChannel.name,
          group: editChannel.group,
          logo: editChannel.logo,
          epgTvgId: editChannel.epgTvgId
        }
      });
      onToast(`Saved changes to "${editChannel.name}"`, 'ok');
      setEditChannel(null);
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
      setEditChannel((p) => (p ? { ...p, saving: false } : p));
    }
  };

  const setAllGroupsHidden = async (hidden: boolean) => {
    const q = groupSearch.trim().toLowerCase();
    const visibleGroups = q ? groups.filter((g) => g.group.toLowerCase().includes(q)) : groups;
    const targets = visibleGroups.filter((g) => g.hidden !== hidden);
    if (targets.length === 0 || groupsBusy) return;
    setGroupsBusy(true);
    let succeeded = 0;
    let failed = 0;
    let lastError = '';
    try {
      for (const g of targets) {
        try {
          await apiFetch('/api/groups/toggle', { method: 'POST', json: { group: g.group, hidden } });
          succeeded += 1;
        } catch (err) {
          failed += 1;
          lastError = (err as Error).message;
        }
      }
      if (failed > 0 && succeeded === 0) {
        onToast(`Failed to update groups: ${lastError || 'request error'}`, 'bad');
      } else if (failed > 0) {
        onToast(`${hidden ? 'Hidden' : 'Restored'} ${succeeded} group(s), ${failed} failed`, 'warn');
      } else {
        onToast(`${hidden ? 'Hidden' : 'Restored'} ${succeeded} group(s)`, 'ok');
      }
      load();
    } finally {
      setGroupsBusy(false);
    }
  };

  const openEpg = async (ch: ChannelItem) => {
    const reqId = ++epgReqRef.current;
    setEpgChannel({ ch, loading: true, data: null });
    try {
      const res = await apiFetch<{ epg: EpgPayload | null }>(`/api/channels/${encodeURIComponent(ch.id)}/epg`);
      if (epgReqRef.current !== reqId) return;
      setEpgChannel({ ch, loading: false, data: res.epg });
    } catch {
      if (epgReqRef.current !== reqId) return;
      setEpgChannel({ ch, loading: false, data: null });
    }
  };

  const closeEpg = () => {
    epgReqRef.current += 1;
    setEpgChannel(null);
  };

  const toggleGroupHidden = async (g: GroupStat) => {
    try {
      const res = await apiFetch<{ groups: GroupStat[] }>('/api/groups/toggle', {
        method: 'POST',
        json: { group: g.group, hidden: !g.hidden }
      });
      setGroups(res.groups || []);
      onToast(`${!g.hidden ? 'Hidden' : 'Restored'} group "${g.group}"`, 'ok');
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  };

  const visibleItems = items;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const pageQueue = useMemo<PreviewTarget[]>(() => {
    return visibleItems
      .map((ch) => {
        const sid = getSourceId(ch);
        if (!sid) return null;
        return {
          kind: 'live' as const,
          id: String(sid),
          channelId: ch.id,
          title: cleanDisplayName(ch.name),
          subtitle: `${ch.group || ch.genre || 'Live TV'} · ${ch.bestResolution || 'Stream'}`,
          logo: ch.logo || null,
          mirrors: ch.streams,
          epgNow: ch.epgNow || null,
          epgNext: ch.epgNext || null
        };
      })
      .filter(Boolean) as PreviewTarget[];
  }, [visibleItems]);

  const openChannelPreview = (ch: ChannelItem) => {
    const sid = getSourceId(ch);
    if (!sid) return;
    onPreview({
      kind: 'live',
      id: String(sid),
      channelId: ch.id,
      title: cleanDisplayName(ch.name),
      subtitle: `${ch.group || ch.genre || 'Live TV'} · ${ch.bestResolution || 'Stream'}`,
      logo: ch.logo || null,
      mirrors: ch.streams,
      epgNow: ch.epgNow || null,
      epgNext: ch.epgNext || null,
      queue: pageQueue
    });
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allOnPageSelected = visibleItems.length > 0 && visibleItems.every((c) => selectedIds.has(c.id));

  const toggleSelectPage = () => {
    if (allOnPageSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(visibleItems.map((c) => c.id)));
    }
  };

  const runBulkAction = async (action: 'favorite' | 'unfavorite' | 'set_group', targetGroup?: string) => {
    const channelIds = Array.from(selectedIds);
    if (channelIds.length === 0) return;
    if (action === 'set_group' && !targetGroup?.trim()) {
      onToast('Enter or pick a target group name first', 'warn');
      return;
    }
    setBulkBusy(true);
    try {
      const res = await apiFetch<{ updated: number }>('/api/channels/bulk', {
        method: 'POST',
        json: { action, channelIds, group: targetGroup?.trim() }
      });
      onToast(
        action === 'set_group'
          ? `Moved ${res.updated} channel(s) to "${targetGroup?.trim()}"`
          : `${action === 'favorite' ? 'Pinned' : 'Unpinned'} ${res.updated} channel(s)`,
        'ok'
      );
      setSelectedIds(new Set());
      setBulkGroup('');
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setBulkBusy(false);
    }
  };

  const downloadExport = async (format: 'm3u' | 'csv' | 'json', scope: 'all' | 'filtered') => {
    setExportMenuOpen(false);
    const qs = new URLSearchParams({ onePerChannel: '1' });
    if (scope === 'filtered') {
      if (selectedIds.size > 0) qs.set('ids', Array.from(selectedIds).join(','));
      else {
        if (genre) qs.set('genre', genre);
        if (favoritesOnly) qs.set('favoritesOnly', '1');
        if (hdOnly) qs.set('minHeight', '1080');
      }
    }
    try {
      await downloadWithAuth(
        `/api/export/${format}?${qs.toString()}`,
        `doc-iptv-${scope === 'filtered' ? 'filtered' : 'alive'}.${format}`
      );
      onToast(`Downloaded ${format.toUpperCase()} export`, 'ok');
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  };

  const openThumbLightbox = (chIdx: number) => {
    setThumbModal({ idx: chIdx, nonce: 0, loading: true, error: null });
  };

  return (
    <div className="space-y-4">
      {/* Recently Watched Live Rail */}
      {recentLive.length > 0 && (
        <section className="oled-card rounded-xl px-3.5 py-2.5">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
              <Clock className="w-3.5 h-3.5 text-sky-400" />
              Recently Watched
            </div>
            <button
              onClick={() => clearRecentWatches('live')}
              className="text-[10px] text-zinc-500 hover:text-zinc-300 cursor-pointer"
            >
              Clear
            </button>
          </div>
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            {recentLive.map((r) => (
              <button
                key={`${r.kind}:${r.channelId || r.id}`}
                onClick={() =>
                  onPreview({
                    kind: 'live',
                    id: r.id,
                    channelId: r.channelId,
                    title: r.title,
                    subtitle: r.subtitle,
                    logo: r.logo,
                    queue: recentLive.map((x) => ({
                      kind: 'live',
                      id: x.id,
                      channelId: x.channelId,
                      title: x.title,
                      subtitle: x.subtitle,
                      logo: x.logo
                    }))
                  })
                }
                className="flex items-center gap-2 rounded-lg border border-white/[0.08] bg-black/70 px-2.5 py-1.5 text-left hover:border-sky-400/45 hover:bg-sky-500/10 transition shrink-0 max-w-[210px] cursor-pointer group"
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

      {/* Toolbar */}
      <div className="oled-card space-y-2.5 rounded-xl p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search Live TV channels…"
              className="w-full rounded-lg border border-zinc-800 bg-black pl-9 pr-3 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 focus:border-sky-500/60 outline-none"
            />
          </div>

          <select
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              setPage(1);
            }}
            aria-label="Filter Live TV by Category"
            className="rounded-lg border border-zinc-800 bg-black px-2.5 py-1.5 text-xs text-zinc-200 outline-none max-w-[170px]"
          >
            <option value="">Category ({facets?.categories?.length || 0})</option>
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
            aria-label="Filter Live TV by Country"
            className="rounded-lg border border-zinc-800 bg-black px-2.5 py-1.5 text-xs text-zinc-200 outline-none max-w-[180px]"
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
            aria-label="Filter Live TV by Language"
            className="rounded-lg border border-zinc-800 bg-black px-2.5 py-1.5 text-xs text-zinc-200 outline-none max-w-[170px]"
          >
            <option value="">Language ({facets?.languages?.length || 0})</option>
            {(facets?.languages || []).map((l) => (
              <option key={l.name} value={l.name}>
                {l.name} ({fmtNum(l.count)})
              </option>
            ))}
          </select>

          <select
            value={quality}
            onChange={(e) => {
              setQuality(e.target.value);
              if (e.target.value) setHdOnly(false);
              setPage(1);
            }}
            aria-label="Filter Live TV by Quality"
            className="rounded-lg border border-zinc-800 bg-black px-2.5 py-1.5 text-xs text-zinc-200 outline-none"
          >
            <option value="">Any Quality</option>
            <option value="4k">4K UHD ({facets?.qualities?.['4k'] ?? 0})</option>
            <option value="1080p">1080p+ ({facets?.qualities?.['1080p'] ?? 0})</option>
            <option value="720p">720p+ ({facets?.qualities?.['720p'] ?? 0})</option>
            <option value="sd">SD</option>
          </select>

          <select
            value={sortBy}
            onChange={(e) => {
              setSortBy(e.target.value as 'default' | 'popular' | 'quality' | 'latency' | 'newest' | 'alpha');
              setPage(1);
            }}
            aria-label="Sort Live TV channels"
            className="rounded-lg border border-zinc-800 bg-black px-2.5 py-1.5 text-xs text-zinc-200 outline-none"
          >
            <option value="default">Sort: Recommended</option>
            <option value="popular">Sort: Popular &amp; Mirrors</option>
            <option value="quality">Sort: Highest Quality</option>
            <option value="latency">Sort: Lowest Latency</option>
            <option value="newest">Sort: Recently Added</option>
            <option value="alpha">Sort: A–Z</option>
          </select>

          <select
            value={genre}
            onChange={(e) => {
              setGenre(e.target.value);
              setPage(1);
            }}
            aria-label="Filter Live TV by Provider Group"
            className="rounded-lg border border-zinc-800 bg-black px-2.5 py-1.5 text-xs text-zinc-400 outline-none max-w-[180px]"
          >
            <option value="">Raw Groups ({genres.length})</option>
            {genres.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>

          <button
            onClick={() => setGroupsModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-black px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-sky-500/40 hover:text-sky-300 transition cursor-pointer"
          >
            <FolderCog className="w-3.5 h-3.5" />
            Groups ({groups.length})
          </button>

          <div ref={exportMenuRef} className="relative">
            <button
              onClick={() => setExportMenuOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-black px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-emerald-500/40 hover:text-emerald-300 transition cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export
            </button>
            {exportMenuOpen && (
              <div className="oled-card absolute right-0 mt-1.5 w-52 rounded-xl p-1.5 shadow-2xl z-30 text-xs">
                <button
                  onClick={() => downloadExport('m3u', 'all')}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-zinc-200 hover:bg-white/[0.06] cursor-pointer"
                >
                  <span>All Alive Channels</span>
                  <span className="font-mono text-[10px] text-sky-400">.m3u</span>
                </button>
                <button
                  onClick={() => downloadExport('m3u', 'filtered')}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-zinc-200 hover:bg-white/[0.06] cursor-pointer"
                >
                  <span>{selectedIds.size > 0 ? `Selected (${selectedIds.size})` : 'Current Filter'}</span>
                  <span className="font-mono text-[10px] text-emerald-400">.m3u</span>
                </button>
                <div className="my-1 border-t border-white/[0.06]" />
                <button
                  onClick={() => downloadExport('csv', 'filtered')}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-zinc-300 hover:bg-white/[0.06] cursor-pointer"
                >
                  <span>Channel Report</span>
                  <span className="font-mono text-[10px] text-amber-400">.csv</span>
                </button>
                <button
                  onClick={() => downloadExport('json', 'filtered')}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-zinc-300 hover:bg-white/[0.06] cursor-pointer"
                >
                  <span>Structured Log</span>
                  <span className="font-mono text-[10px] text-indigo-400">.json</span>
                </button>
              </div>
            )}
          </div>

          <div className="inline-flex items-center rounded-lg border border-white/[0.08] bg-black p-0.5">
            <button
              onClick={() => updatePrefs({ liveViewMode: 'grid' })}
              className={`rounded-md p-1.5 transition cursor-pointer ${
                viewMode === 'grid' ? 'bg-sky-500 text-black' : 'text-zinc-400 hover:text-zinc-200'
              }`}
              title="Card Grid view"
              aria-label="Card Grid view"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => updatePrefs({ liveViewMode: 'list' })}
              className={`rounded-md p-1.5 transition cursor-pointer ${
                viewMode === 'list' ? 'bg-sky-500 text-black' : 'text-zinc-400 hover:text-zinc-200'
              }`}
              title="Compact List view"
              aria-label="Compact List view"
            >
              <List className="w-3.5 h-3.5" />
            </button>
          </div>

          <span className="ml-auto text-xs font-mono text-zinc-500">{fmtNum(total)} channels</span>
        </div>

        {/* Quick Filter Pills & Select Page */}
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <button
            onClick={() => {
              setFavoritesOnly((v) => !v);
              setPage(1);
            }}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
              favoritesOnly
                ? 'border-amber-500/45 bg-amber-500/15 text-amber-300'
                : 'border-white/[0.08] bg-black text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Star className={`w-3 h-3 ${favoritesOnly ? 'fill-amber-400 text-amber-400' : ''}`} />
            Favorites
          </button>

          <button
            onClick={() => {
              setHdOnly((v) => !v);
              setPage(1);
            }}
            className={`rounded-full border px-2.5 py-1 text-[11px] font-mono font-medium transition cursor-pointer ${
              hdOnly
                ? 'border-sky-500/45 bg-sky-500/15 text-sky-300'
                : 'border-white/[0.08] bg-black text-zinc-400 hover:text-zinc-200'
            }`}
          >
            1080p+ / 4K
          </button>

          <button
            onClick={() => {
              setMultiMirrorOnly((v) => !v);
              setPage(1);
            }}
            className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
              multiMirrorOnly
                ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300'
                : 'border-white/[0.08] bg-black text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Multi-Mirror (2x+)
          </button>

          <button
            onClick={() => {
              setHasEpgOnly((v) => !v);
              setPage(1);
            }}
            className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
              hasEpgOnly
                ? 'border-indigo-500/45 bg-indigo-500/15 text-indigo-300'
                : 'border-white/[0.08] bg-black text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Has EPG
          </button>

          <button
            onClick={() => {
              setIncludeHidden((v) => !v);
              setPage(1);
            }}
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
              includeHidden
                ? 'border-amber-500/45 bg-amber-500/15 text-amber-300'
                : 'border-white/[0.08] bg-black text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {includeHidden ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
            Hidden Groups
          </button>

          {(category || country || language || quality || genre || favoritesOnly || hdOnly || multiMirrorOnly || hasEpgOnly || debouncedSearch || sortBy !== 'default') && (
            <button
              onClick={() => {
                setCategory('');
                setCountry('');
                setLanguage('');
                setQuality('');
                setGenre('');
                setFavoritesOnly(false);
                setHdOnly(false);
                setMultiMirrorOnly(false);
                setHasEpgOnly(false);
                setSearch('');
                setDebouncedSearch('');
                setSortBy('default');
                setPage(1);
              }}
              className="inline-flex items-center gap-1 rounded-full border border-rose-500/35 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-300 hover:bg-rose-500/20 cursor-pointer"
            >
              <X className="w-3 h-3" /> Clear Filters
            </button>
          )}

          {visibleItems.length > 0 && (
            <button
              onClick={toggleSelectPage}
              className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-black px-2.5 py-1 text-[11px] text-zinc-400 hover:text-zinc-100 transition cursor-pointer"
            >
              {allOnPageSelected ? <CheckSquare className="w-3 h-3 text-sky-400" /> : <Square className="w-3 h-3" />}
              {allOnPageSelected ? 'Deselect Page' : 'Select Page'}
            </button>
          )}
        </div>
      </div>

      {/* Multi-Select Bulk Action Bar */}
      {selectedIds.size > 0 && (
        <div className="oled-card flex flex-wrap items-center gap-2 rounded-xl border border-sky-400/35 bg-sky-500/[0.07] px-3.5 py-2.5 text-xs">
          <span className="font-mono font-semibold text-sky-300">{selectedIds.size} selected</span>
          <button
            disabled={bulkBusy}
            onClick={() => runBulkAction('favorite')}
            className="inline-flex items-center gap-1 rounded-lg border border-amber-400/35 bg-amber-500/15 px-2.5 py-1 text-amber-200 hover:bg-amber-500/25 disabled:opacity-50 cursor-pointer"
          >
            <Star className="w-3 h-3 fill-amber-400 text-amber-400" /> Pin Favorites
          </button>
          <button
            disabled={bulkBusy}
            onClick={() => runBulkAction('unfavorite')}
            className="rounded-lg border border-white/[0.1] bg-black px-2.5 py-1 text-zinc-300 hover:text-zinc-100 disabled:opacity-50 cursor-pointer"
          >
            Unpin
          </button>
          <div className="flex items-center gap-1.5 ml-1">
            <FolderInput className="w-3.5 h-3.5 text-zinc-500" />
            <input
              value={bulkGroup}
              onChange={(e) => setBulkGroup(e.target.value)}
              list="live-bulk-groups"
              placeholder="Move to group…"
              className="w-36 rounded-lg border border-white/[0.1] bg-black px-2.5 py-1 text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-sky-500/60"
            />
            <datalist id="live-bulk-groups">
              {genres.map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
            <button
              disabled={bulkBusy || !bulkGroup.trim()}
              onClick={() => runBulkAction('set_group', bulkGroup)}
              className="rounded-lg bg-sky-500 px-2.5 py-1 font-semibold text-black hover:bg-sky-400 disabled:opacity-40 cursor-pointer"
            >
              Move
            </button>
          </div>
          <button
            onClick={() => setSelectedIds(new Set())}
            className="ml-auto text-zinc-400 hover:text-zinc-100 cursor-pointer"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Grid or Compact List */}
      {loading ? (
        viewMode === 'list' ? (
          <div className="oled-card rounded-xl divide-y divide-white/[0.05] overflow-hidden">
            {Array.from({ length: 10 }).map((_, i) => (
              <div key={i} className="flex items-center gap-3 px-4 py-3 animate-pulse">
                <div className="h-4 w-4 rounded bg-zinc-800" />
                <div className="h-8 w-8 rounded-md bg-zinc-800" />
                <div className="flex-1 space-y-1.5">
                  <div className="h-3 w-40 rounded bg-zinc-800" />
                  <div className="h-2 w-24 rounded bg-zinc-900" />
                </div>
                <div className="h-5 w-16 rounded bg-zinc-900" />
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-3">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="oled-card rounded-xl p-3.5 space-y-3 animate-pulse">
                <div className="flex items-center gap-3">
                  <div className="h-11 w-11 rounded-lg bg-zinc-800 shrink-0" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3 w-3/4 rounded bg-zinc-800" />
                    <div className="h-2.5 w-1/2 rounded bg-zinc-900" />
                  </div>
                </div>
                <div className="h-6 rounded bg-zinc-900/80" />
                <div className="flex gap-2 pt-2 border-t border-white/[0.05]">
                  <div className="h-6 w-16 rounded bg-zinc-800" />
                  <div className="h-6 w-12 rounded bg-zinc-900" />
                </div>
              </div>
            ))}
          </div>
        )
      ) : visibleItems.length === 0 ? (
        <div className="oled-card rounded-xl py-16 text-center">
          <Tv className="w-8 h-8 text-zinc-700 mx-auto mb-2" />
          <div className="text-sm text-zinc-400">
            {favoritesOnly ? 'No favorite channels pinned yet — click ★ on any channel to pin it' : 'No matching Live TV channels'}
          </div>
        </div>
      ) : viewMode === 'list' ? (
        <div className="oled-card rounded-xl overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/[0.06] bg-[#040507] text-[10px] font-mono uppercase text-zinc-500">
              <tr>
                <th className="w-9 px-3 py-2.5">
                  <button onClick={toggleSelectPage} className="text-zinc-400 hover:text-zinc-100 cursor-pointer" aria-label="Select page">
                    {allOnPageSelected ? <CheckSquare className="w-3.5 h-3.5 text-sky-400" /> : <Square className="w-3.5 h-3.5" />}
                  </button>
                </th>
                <th className="px-2 py-2.5">Channel</th>
                <th className="px-3 py-2.5 hidden md:table-cell">Now Playing (EPG)</th>
                <th className="px-3 py-2.5">Stream</th>
                <th className="px-3 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {visibleItems.map((ch, chIdx) => {
                const displayName = cleanDisplayName(ch.name);
                const showLogo = Boolean(ch.logo && !brokenLogos[ch.id]);
                const sid = getSourceId(ch);
                const checked = selectedIds.has(ch.id);
                const pct = epgProgressPct(ch.epgNow);
                return (
                  <tr key={ch.id} className={`hover:bg-white/[0.025] transition ${checked ? 'bg-sky-500/[0.06]' : ''}`}>
                    <td className="px-3 py-2">
                      <button onClick={() => toggleSelect(ch.id)} className="text-zinc-500 hover:text-zinc-200 cursor-pointer" aria-label={`Select ${displayName}`}>
                        {checked ? <CheckSquare className="w-3.5 h-3.5 text-sky-400" /> : <Square className="w-3.5 h-3.5" />}
                      </button>
                    </td>
                    <td className="px-2 py-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        {showLogo ? (
                          <img
                            src={ch.logo!}
                            alt={displayName}
                            loading="lazy"
                            onError={() => setBrokenLogos((prev) => ({ ...prev, [ch.id]: true }))}
                            className="h-8 w-8 shrink-0 rounded-md border border-zinc-800 bg-black object-contain p-0.5"
                          />
                        ) : (
                          <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md border bg-gradient-to-br text-[10px] font-bold ${avatarGradient(displayName)}`}>
                            {makeInitials(displayName)}
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold text-zinc-100 truncate max-w-[200px]">{displayName}</span>
                            <button onClick={() => toggleFavorite(ch)} className={`cursor-pointer ${ch.isFavorite ? 'text-amber-400' : 'text-zinc-700 hover:text-zinc-300'}`}>
                              <Star className={`w-3 h-3 ${ch.isFavorite ? 'fill-amber-400' : ''}`} />
                            </button>
                          </div>
                          <div className="flex flex-wrap items-center gap-1 mt-0.5 text-[10px] text-zinc-500">
                            {ch.country && (
                              <span className="rounded bg-zinc-900 border border-white/[0.08] px-1 py-0.2 font-mono text-zinc-300">
                                {ch.countryFlag ? `${ch.countryFlag} ` : ''}{ch.country}
                              </span>
                            )}
                            {ch.language && <span className="text-zinc-400">{ch.language}</span>}
                            <span className="truncate">{ch.category && ch.category !== 'General' ? ch.category : (ch.group || ch.genre || 'General')}</span>
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-2 hidden md:table-cell max-w-[260px]">
                      {ch.epgNow ? (
                        <div>
                          <div className="text-[11px] text-zinc-200 truncate">{ch.epgNow.title}</div>
                          {pct !== null && (
                            <div className="mt-1 h-1 w-32 rounded-full bg-zinc-900 overflow-hidden">
                              <div className="h-full bg-emerald-400 rounded-full" style={{ width: `${Math.max(4, pct)}%` }} />
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-[10px] text-zinc-600">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap font-mono text-[10px]">
                      <div className="flex items-center gap-1">
                        {ch.bestResolution && <span className="rounded bg-sky-500/15 border border-sky-500/30 px-1.5 py-0.5 text-sky-300">{ch.bestResolution}</span>}
                        {ch.bestVideoCodec && <span className="rounded bg-zinc-900 border border-zinc-800 px-1.5 py-0.5 text-zinc-400 uppercase">{ch.bestVideoCodec}</span>}
                        <span className="rounded bg-emerald-500/10 border border-emerald-500/25 px-1.5 py-0.5 text-emerald-300">{ch.streamCount ?? 1}x</span>
                        {ch.labelMismatch && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 border border-amber-500/35 px-1.5 py-0.5 text-amber-300" title={ch.labelMismatch}>
                            <AlertTriangle className="w-2.5 h-2.5" /> Mismatch
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          onClick={() => openChannelPreview(ch)}
                          className="inline-flex items-center gap-1 rounded-md bg-sky-500/15 border border-sky-500/35 px-2 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25 cursor-pointer"
                        >
                          <Play className="w-3 h-3" /> Play
                        </button>
                        <button onClick={() => openThumbLightbox(chIdx)} className="rounded-md border border-white/[0.08] bg-black p-1 text-zinc-400 hover:text-emerald-300 cursor-pointer" title="Capture live frame snapshot">
                          <Camera className="w-3 h-3" />
                        </button>
                        <button onClick={() => launchExternal('mpv', ch)} className="rounded-md border border-white/[0.08] bg-black px-2 py-1 text-[11px] text-zinc-300 hover:text-emerald-300 cursor-pointer">
                          MPV
                        </button>
                        <button onClick={() => openEpg(ch)} className="rounded-md border border-white/[0.08] bg-black p-1 text-zinc-400 hover:text-sky-300 cursor-pointer" title="EPG">
                          <CalendarClock className="w-3 h-3" />
                        </button>
                        <button onClick={() => openEditor(ch)} className="rounded-md border border-white/[0.08] bg-black p-1 text-zinc-400 hover:text-indigo-300 cursor-pointer" title="Edit">
                          <Pencil className="w-3 h-3" />
                        </button>
                        <button onClick={() => probeChannel(ch)} disabled={probingId === sid} className="rounded-md border border-white/[0.08] bg-black p-1 text-zinc-400 hover:text-amber-300 cursor-pointer" title="Probe">
                          <RefreshCw className={`w-3 h-3 ${probingId === sid ? 'animate-spin' : ''}`} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-3">
          {visibleItems.map((ch, chIdx) => {
            const displayName = cleanDisplayName(ch.name);
            const showLogo = Boolean(ch.logo && !brokenLogos[ch.id]);
            const sid = getSourceId(ch);
            const checked = selectedIds.has(ch.id);
            const epgPct = epgProgressPct(ch.epgNow);
            const resBadgeClass =
              ch.bestResolution && /2160|4k|3840/i.test(ch.bestResolution)
                ? 'bg-amber-500/15 border-amber-400/35 text-amber-300'
                : ch.bestResolution && /1080/i.test(ch.bestResolution)
                  ? 'bg-sky-500/15 border-sky-500/30 text-sky-300'
                  : 'bg-emerald-500/12 border-emerald-500/25 text-emerald-300';
            return (
              <div
                key={ch.id}
                className={`oled-card oled-card-interactive flex flex-col justify-between rounded-xl p-3.5 min-w-0 overflow-hidden ${
                  checked ? 'border-sky-400/50 bg-sky-500/[0.04]' : ''
                }`}
              >
                <div className="flex items-start gap-3 min-w-0">
                  <div className="relative shrink-0">
                    {showLogo ? (
                      <img
                        src={ch.logo!}
                        alt={displayName}
                        loading="lazy"
                        onError={() => setBrokenLogos((prev) => ({ ...prev, [ch.id]: true }))}
                        className="h-11 w-11 rounded-lg border border-zinc-800 bg-black object-contain p-1"
                      />
                    ) : (
                      <div
                        className={`flex h-11 w-11 items-center justify-center rounded-lg border bg-gradient-to-br text-xs font-bold ${avatarGradient(
                          displayName
                        )}`}
                      >
                        {makeInitials(displayName)}
                      </div>
                    )}
                    <button
                      onClick={() => toggleSelect(ch.id)}
                      className={`absolute -top-1.5 -left-1.5 rounded bg-black/90 p-0.5 transition cursor-pointer ${
                        checked ? 'text-sky-400 opacity-100' : 'text-zinc-500 opacity-60 hover:opacity-100'
                      }`}
                      title="Select for bulk action"
                      aria-label={`Select ${displayName}`}
                    >
                      {checked ? <CheckSquare className="w-3.5 h-3.5" /> : <Square className="w-3.5 h-3.5" />}
                    </button>
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-1.5">
                      <h3 className="text-xs font-semibold text-zinc-100 truncate" title={ch.name}>
                        {displayName}
                      </h3>
                      <button
                        onClick={() => toggleFavorite(ch)}
                        className={`shrink-0 p-0.5 transition cursor-pointer ${
                          ch.isFavorite ? 'text-amber-400' : 'text-zinc-600 hover:text-zinc-300'
                        }`}
                        title={ch.isFavorite ? 'Unpin favorite' : 'Pin to favorites'}
                      >
                        <Star className={`w-3.5 h-3.5 ${ch.isFavorite ? 'fill-amber-400' : ''}`} />
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-1 text-[10px] text-zinc-500 mt-0.5">
                      {ch.country && (
                        <span className="rounded bg-zinc-900 border border-white/[0.08] px-1.5 py-0.5 font-mono text-[9px] text-zinc-300">
                          {ch.countryFlag ? `${ch.countryFlag} ` : ''}{ch.country}
                        </span>
                      )}
                      {ch.language && (
                        <span className="rounded bg-zinc-900 border border-white/[0.08] px-1.5 py-0.5 text-[9px] text-zinc-400">
                          {ch.language}
                        </span>
                      )}
                      <span className="truncate">{ch.category && ch.category !== 'General' ? ch.category : (ch.group || ch.genre || 'General')}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 mt-2">
                      {ch.bestResolution && (
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-mono ${resBadgeClass}`}>
                          {ch.bestResolution}
                        </span>
                      )}
                      {ch.bestVideoCodec && (
                        <span className="rounded bg-zinc-900 border border-zinc-800 px-1.5 py-0.5 text-[10px] font-mono text-zinc-400 uppercase">
                          {ch.bestVideoCodec}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => openEditor(ch)}
                        className="rounded bg-emerald-500/10 border border-emerald-500/25 px-1.5 py-0.5 text-[10px] font-mono text-emerald-300 hover:bg-emerald-500/20 cursor-pointer"
                        title="Inspect backup mirrors & edit channel"
                      >
                        {ch.streamCount ?? 1}x
                      </button>
                      {ch.inGrace && (
                        <span className="rounded bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 text-[9px] font-mono text-amber-300">
                          GRACE
                        </span>
                      )}
                      {ch.labelMismatch && (
                        <span
                          className="inline-flex items-center gap-1 rounded bg-amber-500/15 border border-amber-500/35 px-1.5 py-0.5 text-[9px] font-mono text-amber-300"
                          title={ch.labelMismatch}
                        >
                          <AlertTriangle className="w-2.5 h-2.5" />
                          {ch.labelMismatch}
                        </span>
                      )}
                      {ch.bestLatencyMs ? (
                        <span className="text-[10px] font-mono tabular-nums text-zinc-500">{ch.bestLatencyMs}ms</span>
                      ) : null}
                    </div>
                  </div>
                </div>

                {/* Inline EPG Now Playing Strip */}
                {ch.epgNow && (
                  <button
                    type="button"
                    onClick={() => openEpg(ch)}
                    className="mt-2.5 w-full rounded-lg border border-white/[0.06] bg-black/60 px-2.5 py-1.5 text-left hover:border-sky-500/35 transition cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-1.5 text-[10px]">
                      <span className="font-mono uppercase text-emerald-400 shrink-0">Now</span>
                      <span className="text-zinc-200 font-medium truncate flex-1">{ch.epgNow.title}</span>
                    </div>
                    {epgPct !== null && (
                      <div className="mt-1 h-1 w-full rounded-full bg-zinc-900 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-sky-400"
                          style={{ width: `${Math.max(4, epgPct)}%` }}
                        />
                      </div>
                    )}
                  </button>
                )}

                {/* Action Row */}
                <div className="mt-3 pt-2.5 border-t border-white/[0.06] flex flex-wrap items-center gap-1.5">
                  <button
                    onClick={() => openChannelPreview(ch)}
                    className="inline-flex items-center gap-1 rounded-md bg-sky-500/15 border border-sky-500/35 px-2 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25 transition cursor-pointer"
                  >
                    <Play className="w-3 h-3" />
                    Preview
                  </button>
                  <button
                    onClick={() => launchExternal('mpv', ch)}
                    className="rounded-md border border-white/[0.08] bg-black px-2 py-1 text-[11px] font-medium text-zinc-300 hover:border-emerald-500/40 hover:text-emerald-300 transition cursor-pointer"
                  >
                    MPV
                  </button>
                  <button
                    onClick={() => launchExternal('vlc', ch)}
                    className="inline-flex items-center gap-0.5 rounded-md border border-white/[0.08] bg-black px-2 py-1 text-[11px] font-medium text-zinc-400 hover:text-zinc-200 transition cursor-pointer"
                  >
                    VLC
                    <ExternalLink className="w-2.5 h-2.5" />
                  </button>
                  <button
                    onClick={() => openThumbLightbox(chIdx)}
                    className="rounded-md border border-white/[0.08] bg-black px-2 py-1 text-[11px] text-zinc-400 hover:text-emerald-300 transition cursor-pointer"
                    title="Capture live JPEG frame snapshot"
                  >
                    <Camera className="w-3 h-3" />
                  </button>
                  <button
                    onClick={() => openEpg(ch)}
                    className="rounded-md border border-white/[0.08] bg-black px-2 py-1 text-[11px] text-zinc-400 hover:text-sky-300 transition cursor-pointer"
                    title="View Now/Next EPG"
                  >
                    <CalendarClock className="w-3 h-3" />
                  </button>
                  <button
                    onClick={() => openEditor(ch)}
                    className="rounded-md border border-white/[0.08] bg-black px-2 py-1 text-[11px] text-zinc-400 hover:text-indigo-300 transition cursor-pointer"
                    title="Edit channel, EPG tvg-id & backup mirrors"
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                  <button
                    onClick={() => probeChannel(ch)}
                    disabled={probingId === sid}
                    className="ml-auto rounded-md border border-white/[0.08] bg-black px-2 py-1 text-[11px] text-zinc-400 hover:text-amber-300 transition cursor-pointer"
                    title="Run live 4-stage probe"
                  >
                    <RefreshCw className={`w-3 h-3 ${probingId === sid ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination */}
      <PaginationBar
        page={page}
        totalPages={totalPages}
        totalItems={total}
        pageSize={pageSize}
        pageSizeOptions={[24, 48, 96]}
        onPageChange={setPage}
        onPageSizeChange={(n) => {
          setPageSize(n);
          setPage(1);
        }}
      />

      {/* Channel Editor & Backup Mirrors Modal */}
      {editChannel && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
          onClick={() => setEditChannel(null)}
          role="dialog"
          aria-modal="true"
          aria-label="Edit Channel and Mirrors"
        >
          <div
            className="oled-card w-full max-w-2xl max-h-[85vh] flex flex-col rounded-2xl overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
              <div className="flex items-center gap-2 min-w-0">
                <Layers className="w-4 h-4 text-sky-400 shrink-0" />
                <h3 className="text-sm font-semibold text-zinc-100 truncate">
                  Channel Editor &amp; Mirrors — {cleanDisplayName(editChannel.ch.name)}
                </h3>
              </div>
              <button onClick={() => setEditChannel(null)} className="text-zinc-400 hover:text-zinc-100 cursor-pointer" aria-label="Close">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="overflow-y-auto p-5 space-y-5">
              <form onSubmit={saveChannelEdit} className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-400 mb-1">Display Name</label>
                    <input
                      value={editChannel.name}
                      onChange={(e) => setEditChannel((p) => (p ? { ...p, name: e.target.value } : p))}
                      className="w-full rounded-lg border border-white/[0.1] bg-black px-3 py-1.5 text-xs text-zinc-100 outline-none focus:border-sky-500/60"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-400 mb-1">Category / Group</label>
                    <input
                      value={editChannel.group}
                      onChange={(e) => setEditChannel((p) => (p ? { ...p, group: e.target.value } : p))}
                      className="w-full rounded-lg border border-white/[0.1] bg-black px-3 py-1.5 text-xs text-zinc-100 outline-none focus:border-sky-500/60"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-400 mb-1">Logo URL (optional)</label>
                    <input
                      value={editChannel.logo}
                      onChange={(e) => setEditChannel((p) => (p ? { ...p, logo: e.target.value } : p))}
                      placeholder="https://example.com/logo.png"
                      className="w-full rounded-lg border border-white/[0.1] bg-black px-3 py-1.5 text-xs font-mono text-zinc-100 placeholder-zinc-600 outline-none focus:border-sky-500/60"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-400 mb-1">Manual XMLTV tvg-id Override</label>
                    <input
                      value={editChannel.epgTvgId}
                      onChange={(e) => setEditChannel((p) => (p ? { ...p, epgTvgId: e.target.value } : p))}
                      placeholder="e.g. bbc1.uk or espn.us"
                      className="w-full rounded-lg border border-white/[0.1] bg-black px-3 py-1.5 text-xs font-mono text-zinc-100 placeholder-zinc-600 outline-none focus:border-sky-500/60"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between pt-1">
                  <span className="text-[11px] text-zinc-500">Custom edits are preserved across future scans.</span>
                  <button
                    type="submit"
                    disabled={editChannel.saving}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-black hover:bg-emerald-400 disabled:opacity-50 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    {editChannel.saving ? 'Saving…' : 'Save Channel'}
                  </button>
                </div>
              </form>

              {/* Backup Mirrors List */}
              <div className="border-t border-white/[0.08] pt-4 space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-semibold text-zinc-200">
                    Active Verified Mirrors ({editChannel.ch.streams?.length || 0})
                  </h4>
                  <span className="text-[10px] font-mono text-zinc-500">Ranked by QoS, resolution &amp; latency</span>
                </div>
                {(editChannel.ch.streams || []).map((m, idx) => (
                  <div
                    key={m.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-black/70 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-[10px] text-zinc-500">#{idx + 1}</span>
                        <span className="font-medium text-zinc-200 truncate">{m.rawName || `Source #${m.id}`}</span>
                        {idx === 0 && (
                          <span className="rounded bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 text-[9px] font-mono text-emerald-300">
                            PRIMARY
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] font-mono text-zinc-500 mt-0.5 flex flex-wrap gap-2">
                        <span>{m.resolution || 'Live'}</span>
                        {m.videoCodec && <span>{m.videoCodec}</span>}
                        {m.audioCodec && <span>{m.audioCodec}</span>}
                        {m.latencyMs != null && <span>{m.latencyMs}ms</span>}
                        {m.rawTvgId && <span>tvg-id: {m.rawTvgId}</span>}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          const ch = editChannel.ch;
                          setEditChannel(null);
                          onPreview({
                            kind: 'live',
                            id: String(m.id),
                            channelId: ch.id,
                            title: cleanDisplayName(ch.name),
                            subtitle: `Mirror #${idx + 1} · ${m.resolution || 'Live'}`,
                            logo: ch.logo || null,
                            mirrors: ch.streams,
                            epgNow: ch.epgNow || null,
                            epgNext: ch.epgNext || null,
                            queue: pageQueue
                          });
                        }}
                        className="rounded-md bg-sky-500/15 border border-sky-500/35 px-2 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25 cursor-pointer"
                      >
                        Preview
                      </button>
                      <button
                        type="button"
                        onClick={() => launchExternalSource('mpv', m.id, cleanDisplayName(editChannel.ch.name))}
                        className="rounded-md border border-white/[0.08] bg-black px-2 py-1 text-[11px] text-zinc-300 hover:text-emerald-300 cursor-pointer"
                      >
                        MPV
                      </button>
                      <button
                        type="button"
                        onClick={() => probeSourceId(m.id, m.rawName || `#${m.id}`)}
                        disabled={probingId === m.id}
                        className="rounded-md border border-white/[0.08] bg-black p-1 text-zinc-400 hover:text-amber-300 cursor-pointer"
                        title="Probe this mirror"
                      >
                        <RefreshCw className={`w-3 h-3 ${probingId === m.id ? 'animate-spin' : ''}`} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* EPG Modal */}
      {epgChannel && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
          onClick={closeEpg}
          role="dialog"
          aria-modal="true"
          aria-label={`EPG for ${cleanDisplayName(epgChannel.ch.name)}`}
        >
          <div
            className="oled-card w-full max-w-md rounded-2xl p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-semibold text-zinc-100">
                EPG — {cleanDisplayName(epgChannel.ch.name)}
              </h3>
              <button onClick={closeEpg} className="text-zinc-400 hover:text-zinc-100 cursor-pointer" aria-label="Close EPG">
                <X className="w-4 h-4" />
              </button>
            </div>
            {epgChannel.loading ? (
              <div className="py-8 text-center text-xs text-zinc-400">Fetching live EPG…</div>
            ) : !epgChannel.data?.now && !epgChannel.data?.next ? (
              <div className="py-8 text-center text-xs text-zinc-500">
                No EPG schedule available for this channel. You can map a manual XMLTV tvg-id via the channel editor.
              </div>
            ) : (
              <div className="space-y-3">
                {epgChannel.data.now && (
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/8 p-3">
                    <div className="flex items-center justify-between text-[10px] font-mono text-emerald-400 mb-1">
                      <span>ON NOW</span>
                      <span>
                        {fmtLocalHm(epgChannel.data.now.startIso || epgChannel.data.now.start)} –{' '}
                        {fmtLocalHm(epgChannel.data.now.endIso || epgChannel.data.now.end)}
                      </span>
                    </div>
                    <div className="text-sm font-semibold text-zinc-100">{epgChannel.data.now.title}</div>
                    {epgChannel.data.now.description && (
                      <p className="text-xs text-zinc-400 mt-1">{epgChannel.data.now.description}</p>
                    )}
                  </div>
                )}
                {epgChannel.data.next && (
                  <div className="rounded-lg border border-white/[0.08] bg-black/60 p-3">
                    <div className="flex items-center justify-between text-[10px] font-mono text-zinc-500 mb-1">
                      <span>UP NEXT</span>
                      <span>
                        {fmtLocalHm(epgChannel.data.next.startIso || epgChannel.data.next.start)} –{' '}
                        {fmtLocalHm(epgChannel.data.next.endIso || epgChannel.data.next.end)}
                      </span>
                    </div>
                    <div className="text-xs font-medium text-zinc-200">{epgChannel.data.next.title}</div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Manage Groups Modal */}
      {groupsModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
          onClick={() => setGroupsModalOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Manage Live TV Groups"
        >
          <div
            className="oled-card w-full max-w-lg max-h-[82vh] flex flex-col rounded-2xl overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
              <div>
                <h3 className="text-sm font-semibold text-zinc-100">Manage Live TV Groups</h3>
                <p className="text-xs text-zinc-500">Hide noisy categories from Stremio, Kodi &amp; IPTVnator</p>
              </div>
              <button onClick={() => setGroupsModalOpen(false)} className="text-zinc-400 hover:text-zinc-100 cursor-pointer" aria-label="Close">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex items-center gap-2 border-b border-white/[0.06] px-4 py-2.5 bg-[#040507]">
              <input
                value={groupSearch}
                onChange={(e) => setGroupSearch(e.target.value)}
                placeholder="Filter groups…"
                className="flex-1 rounded-lg border border-white/[0.08] bg-black px-2.5 py-1 text-xs text-zinc-200 placeholder-zinc-600 outline-none focus:border-sky-500/60"
              />
              <button
                onClick={() => setAllGroupsHidden(false)}
                disabled={groupsBusy}
                className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50 cursor-pointer"
              >
                {groupsBusy ? 'Updating…' : 'Show All'}
              </button>
              <button
                onClick={() => setAllGroupsHidden(true)}
                disabled={groupsBusy}
                className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/20 disabled:opacity-50 cursor-pointer"
              >
                {groupsBusy ? 'Updating…' : 'Hide All'}
              </button>
            </div>
            <div className="overflow-y-auto p-4 space-y-2">
              {groups
                .filter((g) => !groupSearch.trim() || g.group.toLowerCase().includes(groupSearch.trim().toLowerCase()))
                .map((g) => (
                  <div
                    key={g.group}
                    className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.06] bg-black/60 px-3.5 py-2.5"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-zinc-200 truncate">{g.group}</div>
                      <div className="text-[11px] font-mono text-zinc-500">
                        {g.channels} channels · {g.streams} streams
                      </div>
                    </div>
                    <button
                      onClick={() => toggleGroupHidden(g)}
                      className={`rounded-lg border px-3 py-1 text-xs font-semibold transition cursor-pointer ${
                        g.hidden
                          ? 'border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                          : 'border-emerald-500/35 bg-emerald-500/12 text-emerald-300 hover:bg-emerald-500/20'
                      }`}
                    >
                      {g.hidden ? 'Hidden (Restore)' : 'Visible (Hide)'}
                    </button>
                  </div>
                ))}
            </div>
          </div>
        </div>
      )}
      {/* Live Stream Snapshot Lightbox */}
      {thumbModal && visibleItems[thumbModal.idx] && (() => {
        const ch = visibleItems[thumbModal.idx];
        const sid = getSourceId(ch);
        const name = cleanDisplayName(ch.name);
        const thumbUrl = thumbBlobUrl || '';
        return (
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-black/85 backdrop-blur-sm p-4"
            data-modal-layer="top"
            data-modal-id="snapshot"
            onClick={() => setThumbModal(null)}
            role="dialog"
            aria-modal="true"
            aria-label={`Snapshot ${name}`}
          >
            <div
              className="oled-card w-full max-w-2xl rounded-2xl overflow-hidden shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-3">
                <div className="flex items-center gap-2 min-w-0">
                  {visibleItems.length > 1 && (
                    <div className="inline-flex items-center rounded-lg border border-white/[0.08] bg-black p-0.5 shrink-0">
                      <button
                        onClick={() =>
                          setThumbModal({
                            idx: (thumbModal.idx - 1 + visibleItems.length) % visibleItems.length,
                            nonce: 0,
                            loading: true,
                            error: null
                          })
                        }
                        className="p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer"
                        title="Previous channel (←)"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </button>
                      <span className="px-1.5 text-[10px] font-mono text-zinc-500">
                        {thumbModal.idx + 1}/{visibleItems.length}
                      </span>
                      <button
                        onClick={() =>
                          setThumbModal({
                            idx: (thumbModal.idx + 1) % visibleItems.length,
                            nonce: 0,
                            loading: true,
                            error: null
                          })
                        }
                        className="p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer"
                        title="Next channel (→)"
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-zinc-100 truncate">{name}</h3>
                    <div className="text-[11px] font-mono text-zinc-500 truncate">
                      {ch.bestResolution || 'Live'}{ch.bestVideoCodec ? ` · ${ch.bestVideoCodec.toUpperCase()}` : ''}
                      {ch.labelMismatch ? ` · ⚠ ${ch.labelMismatch}` : ''}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    onClick={() => setThumbModal((t) => (t ? { ...t, nonce: t.nonce + 1, loading: true, error: null } : null))}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-black px-2.5 py-1.5 text-xs text-zinc-300 hover:text-sky-300 cursor-pointer"
                    title="Capture fresh frame"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${thumbModal.loading ? 'animate-spin' : ''}`} /> Refresh
                  </button>
                  <button
                    onClick={() => {
                      setThumbModal(null);
                      openChannelPreview(ch);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-black hover:bg-sky-400 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" /> Watch
                  </button>
                  <button onClick={() => setThumbModal(null)} className="p-1.5 text-zinc-400 hover:text-zinc-100 cursor-pointer" aria-label="Close">
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="relative aspect-video bg-black flex items-center justify-center">
                {thumbUrl && !thumbModal.error && (
                  <img
                    key={thumbUrl}
                    src={thumbUrl}
                    alt={name}
                    className="w-full h-full object-contain"
                  />
                )}
                {thumbModal.loading && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center text-xs font-mono text-zinc-400">
                    <Camera className="w-7 h-7 mb-2 animate-pulse text-sky-400" />
                    Capturing live frame via FFmpeg…
                  </div>
                )}
                {thumbModal.error && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center text-xs text-amber-300">
                    <AlertTriangle className="w-7 h-7 mb-2" />
                    {thumbModal.error}
                  </div>
                )}
              </div>
              <div className="border-t border-white/[0.06] bg-[#040507] px-4 py-1.5 text-[10px] font-mono text-zinc-500">
                Use ← / → arrow keys to inspect adjacent channels · Esc to close
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
