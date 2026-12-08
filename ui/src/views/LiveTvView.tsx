import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CalendarClock,
  ExternalLink,
  Eye,
  EyeOff,
  FolderCog,
  Layers,
  Pencil,
  Play,
  RefreshCw,
  Save,
  Search,
  Star,
  Tv,
  X
} from 'lucide-react';
import type { ChannelItem, GroupStat } from '../types';
import { apiFetch, avatarGradient, cleanDisplayName, fmtNum, makeInitials } from '../lib/api';
import type { PreviewTarget } from '../components/HlsPreviewModal';
import { PaginationBar } from '../components/PaginationBar';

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
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [genre, setGenre] = useState('');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [includeHidden, setIncludeHidden] = useState(false);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [brokenLogos, setBrokenLogos] = useState<Record<string, boolean>>({});
  const [groupsModalOpen, setGroupsModalOpen] = useState(false);
  const [groupSearch, setGroupSearch] = useState('');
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
  const epgReqRef = useRef(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (editChannel) setEditChannel(null);
      else if (epgChannel) closeEpg();
      else if (groupsModalOpen) setGroupsModalOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editChannel, epgChannel, groupsModalOpen]);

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
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize)
      });
      if (genre) qs.set('genre', genre);
      if (debouncedSearch) qs.set('search', debouncedSearch);
      if (includeHidden) qs.set('includeHidden', '1');
      if (favoritesOnly) qs.set('favoritesOnly', '1');
      const data = await apiFetch<{
        items: ChannelItem[];
        total: number;
        genres: string[];
        groups: GroupStat[];
      }>(`/api/channels?${qs.toString()}`);
      setItems(data.items || []);
      setTotal(data.total || 0);
      setGenres(data.genres || []);
      setGroups(data.groups || []);
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, genre, debouncedSearch, includeHidden, favoritesOnly, onToast]);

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
    const targets = groups.filter((g) => g.hidden !== hidden);
    if (targets.length === 0) return;
    for (const g of targets) {
      await apiFetch('/api/groups/toggle', { method: 'POST', json: { group: g.group, hidden } }).catch(() => {});
    }
    onToast(`${hidden ? 'Hidden' : 'Restored'} ${targets.length} group(s)`, 'ok');
    load();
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

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="oled-card flex flex-wrap items-center gap-2.5 rounded-xl p-3">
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
          value={genre}
          onChange={(e) => {
            setGenre(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-zinc-800 bg-black px-3 py-1.5 text-xs text-zinc-200 outline-none max-w-[200px]"
        >
          <option value="">All Categories ({genres.length})</option>
          {genres.map((g) => (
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
          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
            favoritesOnly
              ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
              : 'border-white/[0.08] bg-black text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <Star className={`w-3.5 h-3.5 ${favoritesOnly ? 'fill-amber-400 text-amber-400' : ''}`} />
          Favorites
        </button>

        <button
          onClick={() => {
            setIncludeHidden((v) => !v);
            setPage(1);
          }}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
            includeHidden
              ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
              : 'border-zinc-800 bg-black text-zinc-400 hover:text-zinc-200'
          }`}
        >
          {includeHidden ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
          Show Hidden
        </button>

        <button
          onClick={() => setGroupsModalOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-black px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-sky-500/40 hover:text-sky-300 transition cursor-pointer"
        >
          <FolderCog className="w-3.5 h-3.5" />
          Manage Groups ({groups.length})
        </button>

        <span className="ml-auto text-xs font-mono text-zinc-500">{fmtNum(total)} channels</span>
      </div>

      {/* Grid */}
      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-3">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="oled-card h-36 rounded-xl animate-pulse" />
          ))}
        </div>
      ) : visibleItems.length === 0 ? (
        <div className="oled-card rounded-xl py-16 text-center">
          <Tv className="w-8 h-8 text-zinc-700 mx-auto mb-2" />
          <div className="text-sm text-zinc-400">
            {favoritesOnly ? 'No favorite channels pinned yet — click ★ on any channel to pin it' : 'No matching Live TV channels'}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-3">
          {visibleItems.map((ch) => {
            const displayName = cleanDisplayName(ch.name);
            const showLogo = Boolean(ch.logo && !brokenLogos[ch.id]);
            const sid = getSourceId(ch);
            const resBadgeClass =
              ch.bestResolution && /2160|4k|3840/i.test(ch.bestResolution)
                ? 'bg-amber-500/15 border-amber-400/35 text-amber-300'
                : ch.bestResolution && /1080/i.test(ch.bestResolution)
                  ? 'bg-sky-500/15 border-sky-500/30 text-sky-300'
                  : 'bg-emerald-500/12 border-emerald-500/25 text-emerald-300';
            return (
              <div
                key={ch.id}
                className="oled-card oled-card-interactive flex flex-col justify-between rounded-xl p-3.5 min-w-0 overflow-hidden"
              >
                <div className="flex items-start gap-3 min-w-0">
                  {showLogo ? (
                    <img
                      src={ch.logo!}
                      alt={displayName}
                      loading="lazy"
                      onError={() => setBrokenLogos((prev) => ({ ...prev, [ch.id]: true }))}
                      className="h-11 w-11 shrink-0 rounded-lg border border-zinc-800 bg-black object-contain p-1"
                    />
                  ) : (
                    <div
                      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border bg-gradient-to-br text-xs font-bold ${avatarGradient(
                        displayName
                      )}`}
                    >
                      {makeInitials(displayName)}
                    </div>
                  )}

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
                    <div className="text-[11px] text-zinc-500 truncate mt-0.5">{ch.group || ch.genre || 'General'}</div>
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
                      {ch.bestLatencyMs ? (
                        <span className="text-[10px] font-mono tabular-nums text-zinc-500">{ch.bestLatencyMs}ms</span>
                      ) : null}
                    </div>
                  </div>
                </div>

                {/* Action Row */}
                <div className="mt-3 pt-2.5 border-t border-white/[0.06] flex flex-wrap items-center gap-1.5">
                  <button
                    onClick={() =>
                      sid &&
                      onPreview({
                        kind: 'live',
                        id: String(sid),
                        title: displayName,
                        subtitle: `${ch.group || ch.genre || 'Live TV'} · ${ch.bestResolution || 'Stream'}`,
                        mirrors: ch.streams
                      })
                    }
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
                          setEditChannel(null);
                          onPreview({
                            kind: 'live',
                            id: String(m.id),
                            title: cleanDisplayName(editChannel.ch.name),
                            subtitle: `Mirror #${idx + 1} · ${m.resolution || 'Live'}`,
                            mirrors: editChannel.ch.streams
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
                className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/20 cursor-pointer"
              >
                Show All
              </button>
              <button
                onClick={() => setAllGroupsHidden(true)}
                className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/20 cursor-pointer"
              >
                Hide All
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
    </div>
  );
}
