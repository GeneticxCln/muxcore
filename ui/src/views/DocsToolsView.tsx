import { useCallback, useEffect, useState } from 'react';
import {
  ArchiveRestore,
  Download,
  FileText,
  FolderOpen,
  Play,
  RefreshCw,
  Scissors,
  Trash2,
  Upload
} from 'lucide-react';
import type { BackupFileItem, DocCleanJob, SseTickPayload } from '../types';
import { apiFetch, downloadWithAuth, fmtBytes, fmtRelativeTime } from '../lib/api';
import { confirmAction } from '../components/ConfirmModal';

interface DocsToolsViewProps {
  sseTick: SseTickPayload | null;
  onToast: (msg: string, level?: 'ok' | 'warn' | 'bad' | 'info') => void;
  onRefreshGlobal: () => void;
}

interface AnalyticsDocsPayload {
  docFiles: Array<{ name: string; size: number; mtime: string }>;
  workingDocs: Array<{ name: string; size: number; mtime: string }>;
  docCleanJob: DocCleanJob;
  backupCount: number;
  liveGenres: string[];
}

export function DocsToolsView({ sseTick, onToast, onRefreshGlobal }: DocsToolsViewProps) {
  const [data, setData] = useState<AnalyticsDocsPayload | null>(null);
  const [backups, setBackups] = useState<BackupFileItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  // Cleaner form
  const [cleanMode, setCleanMode] = useState<'pick' | 'paste'>('pick');
  const [selectedDoc, setSelectedDoc] = useState('');
  const [pasteName, setPasteName] = useState('pasted-links.txt');
  const [pasteText, setPasteText] = useState('');
  const [outputName, setOutputName] = useState('');
  const [saveInputToDoc, setSaveInputToDoc] = useState(false);
  const [format, setFormat] = useState<'m3u' | 'txt'>('m3u');
  const [onePerChannel, setOnePerChannel] = useState(false);

  // Regen & Export M3U form
  const [regenOnePer, setRegenOnePer] = useState(false);
  const [exportGenre, setExportGenre] = useState('');
  const [exportOnePer, setExportOnePer] = useState(true);

  const load = useCallback(async () => {
    try {
      const [res, bRes] = await Promise.all([
        apiFetch<AnalyticsDocsPayload>('/api/analytics'),
        apiFetch<{ backups: BackupFileItem[] }>('/api/backups').catch(() => ({ backups: [] }))
      ]);
      setData(res);
      setBackups(bRes.backups || []);
      const selectable = (res.docFiles || []).filter((f) => f.name.toLowerCase() !== 'readme.md');
      setSelectedDoc((cur) => {
        if (cur && selectable.some((f) => f.name === cur)) return cur;
        return selectable[0]?.name || '';
      });
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (sseTick?.docCleanJob) load();
  }, [sseTick?.docCleanJob?.running, sseTick?.docCleanJob?.lastResult?.outputFile, load]);

  const uploadFile = async (file: File) => {
    const MAX_CLIENT_UPLOAD_BYTES = 11 * 1024 * 1024;
    if (file.size > MAX_CLIENT_UPLOAD_BYTES) {
      onToast(`File exceeds 11 MB browser upload limit (${fmtBytes(file.size)})`, 'bad');
      return;
    }
    setUploading(true);
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      }
      const contentBase64 = btoa(binary);
      await apiFetch('/api/doc/upload', {
        method: 'POST',
        json: { filename: file.name, contentBase64 }
      });
      onToast(`Uploaded ${file.name} to doc/`, 'ok');
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setUploading(false);
    }
  };

  const deleteDocFile = async (filename: string) => {
    const ok = await confirmAction({
      title: `Delete doc/${filename}?`,
      message: 'This permanently deletes the playlist file from your local doc/ directory.',
      confirmLabel: 'Delete File',
      tone: 'danger'
    });
    if (!ok) return;
    try {
      await apiFetch(`/api/doc/files/${encodeURIComponent(filename)}`, { method: 'DELETE' });
      onToast(`Deleted doc/${filename}`, 'warn');
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  };

  const deleteWorkingDoc = async (filename: string) => {
    const ok = await confirmAction({
      title: `Delete doc/working/${filename}?`,
      message: 'Removes this generated working playlist file from disk.',
      confirmLabel: 'Delete',
      tone: 'danger'
    });
    if (!ok) return;
    try {
      await apiFetch(`/api/working-docs/${encodeURIComponent(filename)}`, { method: 'DELETE' });
      onToast(`Deleted doc/working/${filename}`, 'warn');
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  };

  const restoreBackup = async (name: string) => {
    const ok = await confirmAction({
      title: 'Restore Backup to doc/tv.txt?',
      message: `Overwrite doc/tv.txt with "${name}"? Trigger a scan afterward to re-sync SQLite.`,
      confirmLabel: 'Restore Backup',
      tone: 'warn'
    });
    if (!ok) return;
    try {
      await apiFetch(`/api/backups/${encodeURIComponent(name)}/restore`, { method: 'POST' });
      onToast(`Restored ${name} → doc/tv.txt`, 'ok');
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  };

  const startCleaner = async () => {
    try {
      const body: Record<string, unknown> = { format, onePerChannel };
      if (outputName.trim()) body.outputName = outputName.trim();
      if (cleanMode === 'pick') {
        if (!selectedDoc) {
          onToast('Select a file in doc/ first', 'warn');
          return;
        }
        body.docFile = selectedDoc;
      } else {
        if (!pasteText.trim()) {
          onToast('Paste links or M3U text first', 'warn');
          return;
        }
        body.filename = pasteName || 'pasted-links.txt';
        body.contentText = pasteText;
        body.saveInputToDoc = saveInputToDoc;
      }
      await apiFetch('/api/doc/scan-to-working', { method: 'POST', json: body });
      onToast('Started doc clean scan → doc/working/', 'ok');
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  };

  const regenDoc = async (dryRun: boolean) => {
    if (!dryRun) {
      const ok = await confirmAction({
        title: 'Flatten & Overwrite doc/tv.txt?',
        message: 'A timestamped backup will be saved in data/backups/, then doc/tv.txt will be rewritten with verified channels only.',
        confirmLabel: 'Write doc/tv.txt',
        tone: 'warn'
      });
      if (!ok) return;
    }
    try {
      const res = await apiFetch<{ streamUrls: number; channels: number; mode: string }>('/api/doc/regenerate', {
        method: 'POST',
        json: { dryRun, onePerChannel: regenOnePer }
      });
      onToast(
        `${dryRun ? 'Dry-run' : 'Flattened doc/tv.txt'}: ${res.streamUrls} streams / ${res.channels} channels`,
        'ok'
      );
      load();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  };

  const pruneDead = async () => {
    const ok = await confirmAction({
      title: 'Prune Orphaned Dead Rows?',
      message: 'Permanently removes inactive sources and empty channels that are no longer present in doc/.',
      confirmLabel: 'Prune Database',
      tone: 'danger'
    });
    if (!ok) return;
    try {
      const res = await apiFetch<{ deletedSources: number; deletedChannels: number }>('/api/sources/prune-dead', {
        method: 'POST'
      });
      onToast(`Pruned ${res.deletedSources} orphaned rows & ${res.deletedChannels} empty channels`, 'ok');
      onRefreshGlobal();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  };

  const job = sseTick?.docCleanJob || data?.docCleanJob;
  const exportEndpoint = `/api/export/m3u?onePerChannel=${exportOnePer ? '1' : '0'}${
    exportGenre ? `&genre=${encodeURIComponent(exportGenre)}` : ''
  }`;

  const handleAuthDownload = async (endpoint: string, fallbackName: string) => {
    try {
      await downloadWithAuth(endpoint, fallbackName);
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  };

  return (
    <div className="space-y-5">
      {/* Row 1: Upload + doc/ Manager */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <section className="xl:col-span-5 oled-card rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-zinc-100">Upload Playlist to doc/</h2>
            <span className="text-[10px] font-mono text-zinc-500">M3U · M3U8 · TXT · DOCX</span>
          </div>
          <label
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              const f = e.dataTransfer.files?.[0];
              if (f) uploadFile(f);
            }}
            className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed p-8 text-center transition cursor-pointer ${
              dragOver ? 'border-sky-400 bg-sky-500/10' : 'border-white/[0.1] bg-black/60 hover:border-white/[0.2]'
            }`}
          >
            <Upload className="w-7 h-7 text-sky-400 mb-2" />
            <span className="text-xs font-semibold text-zinc-200">
              {uploading ? 'Uploading…' : 'Drop playlist file here or click to browse'}
            </span>
            <span className="text-[11px] text-zinc-500 mt-1">Max 11 MB · Saved directly into local doc/ folder</span>
            <input
              type="file"
              accept=".m3u,.m3u8,.txt,.docx,.md,.csv"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) uploadFile(f);
                e.target.value = '';
              }}
            />
          </label>
        </section>

        <section className="xl:col-span-7 oled-card rounded-xl p-4">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <FolderOpen className="w-4 h-4 text-sky-400" />
              <h2 className="text-sm font-semibold text-zinc-100">Active Files in doc/</h2>
            </div>
            <span className="text-xs font-mono text-zinc-500">{data?.docFiles?.length ?? 0} files</span>
          </div>
          {loading ? (
            <div className="py-10 text-center text-xs text-zinc-500">Loading doc/ files…</div>
          ) : (
            <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
              {(data?.docFiles || []).map((f) => (
                <div
                  key={f.name}
                  className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.06] bg-black/60 px-3 py-2 text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <FileText className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                    <span className="font-mono text-zinc-200 truncate">{f.name}</span>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="font-mono text-[11px] text-zinc-500">{fmtBytes(f.size)}</span>
                    <span className="text-[11px] text-zinc-600 hidden sm:inline">{fmtRelativeTime(f.mtime)}</span>
                    {f.name.toLowerCase() !== 'readme.md' && (
                      <button
                        onClick={() => deleteDocFile(f.name)}
                        className="text-zinc-500 hover:text-rose-400 transition cursor-pointer"
                        title={`Delete doc/${f.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Row 2: Scan Doc -> Working Links Doc */}
      <section className="oled-card rounded-xl p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Scan Doc → Generate Clean Working Links File</h2>
            <p className="text-xs text-zinc-500">
              Runs full 4-stage verification on any raw doc/ or pasted list and writes only playable links to doc/working/
            </p>
          </div>
          <div className="flex items-center gap-1 rounded-lg bg-black border border-white/[0.08] p-1">
            <button
              onClick={() => setCleanMode('pick')}
              className={`rounded-md px-3 py-1 text-xs font-semibold cursor-pointer ${
                cleanMode === 'pick' ? 'bg-sky-500 text-black' : 'text-zinc-400'
              }`}
            >
              Pick from doc/
            </button>
            <button
              onClick={() => setCleanMode('paste')}
              className={`rounded-md px-3 py-1 text-xs font-semibold cursor-pointer ${
                cleanMode === 'paste' ? 'bg-sky-500 text-black' : 'text-zinc-400'
              }`}
            >
              Paste Links
            </button>
          </div>
        </div>

        {cleanMode === 'pick' ? (
          <div className="flex flex-wrap items-center gap-3">
            <select
              value={selectedDoc}
              onChange={(e) => setSelectedDoc(e.target.value)}
              className="flex-1 min-w-[220px] rounded-lg border border-white/[0.08] bg-black px-3 py-2 text-xs font-mono text-zinc-200 outline-none"
            >
              {(data?.docFiles || [])
                .filter((f) => f.name.toLowerCase() !== 'readme.md')
                .map((f) => (
                  <option key={f.name} value={f.name}>
                    {f.name} ({fmtBytes(f.size)})
                  </option>
                ))}
            </select>
            <input
              value={outputName}
              onChange={(e) => setOutputName(e.target.value)}
              placeholder="Custom output name (optional)"
              className="w-56 rounded-lg border border-white/[0.08] bg-black px-3 py-2 text-xs font-mono text-zinc-200 placeholder-zinc-600 outline-none"
            />
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={pasteName}
                onChange={(e) => setPasteName(e.target.value)}
                placeholder="Input base filename (e.g. sports-raw.txt)"
                className="w-full sm:w-64 rounded-lg border border-white/[0.08] bg-black px-3 py-1.5 text-xs font-mono text-zinc-200 outline-none"
              />
              <input
                value={outputName}
                onChange={(e) => setOutputName(e.target.value)}
                placeholder="Custom output name (optional)"
                className="w-full sm:w-56 rounded-lg border border-white/[0.08] bg-black px-3 py-1.5 text-xs font-mono text-zinc-200 placeholder-zinc-600 outline-none"
              />
              <label className="flex items-center gap-1.5 text-xs text-zinc-400 cursor-pointer ml-1">
                <input
                  type="checkbox"
                  checked={saveInputToDoc}
                  onChange={(e) => setSaveInputToDoc(e.target.checked)}
                  className="accent-sky-500"
                />
                Also save raw input to doc/
              </label>
            </div>
            <textarea
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              rows={4}
              placeholder="Paste raw M3U entries or stream URLs here…"
              className="w-full rounded-lg border border-white/[0.08] bg-black p-3 text-xs font-mono text-zinc-200 placeholder-zinc-600 outline-none"
            />
          </div>
        )}

        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2 text-xs text-zinc-300">
            Format:
            <select
              value={format}
              onChange={(e) => setFormat(e.target.value as 'm3u' | 'txt')}
              className="rounded-md border border-white/[0.08] bg-black px-2 py-1 text-xs font-mono text-zinc-200"
            >
              <option value="m3u">.m3u (Playlist)</option>
              <option value="txt">.txt (Plain URLs)</option>
            </select>
          </label>
          <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
            <input
              type="checkbox"
              checked={onePerChannel}
              onChange={(e) => setOnePerChannel(e.target.checked)}
              className="accent-sky-500"
            />
            Best stream only per channel
          </label>
          <button
            onClick={startCleaner}
            disabled={Boolean(job?.running)}
            className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-black hover:bg-emerald-400 disabled:opacity-50 cursor-pointer"
          >
            {job?.running ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
            {job?.running ? 'Scanning…' : 'Scan & Generate Working File'}
          </button>
        </div>

        {job?.running && (
          <div className="rounded-lg border border-amber-500/35 bg-amber-500/8 px-3 py-2 text-xs font-mono text-amber-300">
            Scanning {job.inputFile} · {job.progress?.phase || 'running'} ·{' '}
            {job.progress?.httpCompleted ?? job.progress?.tested ?? 0}/
            {job.progress?.totalQueued ?? job.progress?.total ?? 0} tested ·{' '}
            {job.progress?.playableFound ?? job.progress?.playable ?? 0} playable
          </div>
        )}

        {!job?.running && job?.lastError && (
          <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs font-mono text-rose-300">
            Last scan failed ({job.inputFile || 'input'}): {job.lastError}
          </div>
        )}

        {!job?.running && !job?.lastError && job?.lastResult && (
          <div
            className={`rounded-lg border px-3 py-2 text-xs font-mono ${
              job.lastResult.written
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                : 'border-amber-500/35 bg-amber-500/10 text-amber-300'
            }`}
          >
            {job.lastResult.written
              ? `Generated ${job.lastResult.outputFile} · ${job.lastResult.workingStreams ?? 0} working streams (${job.lastResult.workingChannels ?? 0} channels) / ${job.lastResult.testedUrls ?? 0} tested`
              : job.lastResult.message || `Scan finished for ${job.inputFile || 'input'}: 0 working streams (${job.lastResult.testedUrls ?? 0} tested)`}
          </div>
        )}

        {/* Working Docs List */}
        {(data?.workingDocs || []).length > 0 && (
          <div className="pt-2 border-t border-white/[0.06]">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 mb-2">
              Generated Files in doc/working/
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {data!.workingDocs.map((wf) => (
                <div
                  key={wf.name}
                  className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-black/60 px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-mono text-emerald-300 truncate">{wf.name}</div>
                    <div className="text-[10px] text-zinc-500">
                      {fmtBytes(wf.size)} · {fmtRelativeTime(wf.mtime)}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        handleAuthDownload(`/api/working-docs/${encodeURIComponent(wf.name)}/download`, wf.name)
                      }
                      className="inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/12 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/25 cursor-pointer"
                    >
                      <Download className="w-3 h-3" /> Download
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteWorkingDoc(wf.name)}
                      className="rounded-md border border-white/[0.08] bg-black p-1 text-zinc-500 hover:text-rose-400 cursor-pointer"
                      title={`Delete doc/working/${wf.name}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Row 3: Export M3U + Regenerate doc/tv.txt + Prune */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <section className="oled-card rounded-xl p-4 space-y-3">
          <h3 className="text-sm font-semibold text-zinc-100">Export Clean M3U Playlist</h3>
          <p className="text-xs text-zinc-500">Download verified active Live TV streams for external players.</p>
          <select
            value={exportGenre}
            onChange={(e) => setExportGenre(e.target.value)}
            className="w-full rounded-lg border border-white/[0.08] bg-black px-3 py-1.5 text-xs text-zinc-200"
          >
            <option value="">All Genres</option>
            {(data?.liveGenres || []).map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
            <input
              type="checkbox"
              checked={exportOnePer}
              onChange={(e) => setExportOnePer(e.target.checked)}
              className="accent-sky-500"
            />
            One best stream per channel
          </label>
          <button
            type="button"
            onClick={() => handleAuthDownload(exportEndpoint, 'doc-iptv-live.m3u')}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-sky-500 px-3 py-2 text-xs font-semibold text-black hover:bg-sky-400 transition cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" /> Download M3U
          </button>
        </section>

        <section className="oled-card rounded-xl p-4 space-y-3">
          <h3 className="text-sm font-semibold text-zinc-100">Flatten &amp; Backup doc/tv.txt</h3>
          <p className="text-xs text-zinc-500">
            Rewrite doc/ with verified channels only. Existing backups:{' '}
            <strong className="text-zinc-300">{backups.length || data?.backupCount || 0}</strong>.
          </p>
          <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
            <input
              type="checkbox"
              checked={regenOnePer}
              onChange={(e) => setRegenOnePer(e.target.checked)}
              className="accent-sky-500"
            />
            Keep only best stream per channel
          </label>
          <div className="flex items-center gap-2 pt-1">
            <button
              onClick={() => regenDoc(true)}
              className="flex-1 rounded-lg border border-white/[0.08] bg-black px-3 py-2 text-xs font-medium text-zinc-300 hover:bg-white/[0.05] cursor-pointer"
            >
              Dry-Run
            </button>
            <button
              onClick={() => regenDoc(false)}
              className="flex-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/25 cursor-pointer"
            >
              Write doc/tv.txt
            </button>
          </div>
        </section>

        <section className="oled-card rounded-xl p-4 space-y-3">
          <h3 className="text-sm font-semibold text-zinc-100">Database Maintenance</h3>
          <p className="text-xs text-zinc-500">
            Remove orphaned inactive rows that are no longer present in doc/ to keep SQLite lean.
          </p>
          <button
            onClick={pruneDead}
            className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-rose-500/35 bg-rose-500/12 px-3 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 cursor-pointer"
          >
            <Scissors className="w-3.5 h-3.5" /> Prune Orphaned Dead Rows
          </button>
        </section>
      </div>

      {/* Row 4: Backups & One-Click Restore */}
      {backups.length > 0 && (
        <section className="oled-card rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ArchiveRestore className="w-4 h-4 text-amber-400" />
              <h3 className="text-sm font-semibold text-zinc-100">Saved doc/tv.txt Backups (data/backups/)</h3>
            </div>
            <span className="text-xs font-mono text-zinc-500">{backups.length} snapshot{backups.length === 1 ? '' : 's'}</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-52 overflow-y-auto pr-1">
            {backups.map((b) => (
              <div
                key={b.name}
                className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-black/60 px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-mono text-zinc-200 truncate">{b.name}</div>
                  <div className="text-[10px] text-zinc-500">
                    {fmtBytes(b.size)} · {fmtRelativeTime(b.mtime)}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    onClick={() => handleAuthDownload(`/api/backups/${encodeURIComponent(b.name)}/download`, b.name)}
                    className="rounded-md border border-white/[0.08] bg-black px-2 py-1 text-[11px] text-zinc-300 hover:text-sky-300 cursor-pointer"
                  >
                    Download
                  </button>
                  <button
                    onClick={() => restoreBackup(b.name)}
                    className="rounded-md border border-amber-500/35 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/25 cursor-pointer"
                  >
                    Restore
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
