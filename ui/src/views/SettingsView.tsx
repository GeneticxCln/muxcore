import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Palette,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Terminal,
  Trash2
} from 'lucide-react';
import type { SettingsSchemaField, SseTickPayload, UiAccent, UpdaterStatus } from '../types';
import { apiFetch, copyToClipboard, fmtRelativeTime } from '../lib/api';
import { clearRecentWatches, useUiPreferences } from '../lib/preferences';
import { confirmAction } from '../components/ConfirmModal';

interface SettingsViewProps {
  sseTick: SseTickPayload | null;
  onToast: (msg: string, level?: 'ok' | 'warn' | 'bad' | 'info') => void;
  onRefreshGlobal: () => void;
}

const GROUPS: Array<{ title: string; subtitle: string; keys: string[] }> = [
  {
    title: 'Quality & Live TV Hygiene',
    subtitle: 'Control which streams make it into Stremio, Kodi & IPTVnator',
    keys: [
      'minLiveHeight',
      'requireVideoStream',
      'filterPromoDividers',
      'filterVodInLiveTv',
      'minServeStage',
      'groupingMode'
    ]
  },
  {
    title: 'Relay, HLS & EPG Streaming',
    subtitle: 'Signed stream relay, 1→N multiplexing, segment proxying, and live EPG',
    keys: [
      'enableStreamRelay',
      'relayMaxConcurrent',
      'relayMultiplex',
      'relayProxyHlsSegments',
      'xtreamPreferHls',
      'enableEpg',
      'enableCinemetaLookup'
    ]
  },
  {
    title: 'VOD Import & Language Filters',
    subtitle: 'Speed threshold and language filters for Movies & TV Shows',
    keys: ['vodMinSpeedKbps', 'vodIncludeLanguages', 'vodExcludeLanguages']
  },
  {
    title: 'Scanner, Expansion & Grace Policy',
    subtitle: 'Concurrency, timeouts, expansion budget, and channel lifecycle',
    keys: [
      'httpConcurrency',
      'playbackConcurrency',
      'httpTimeoutMs',
      'remoteM3uMaxChannels',
      'deadRecheckHours',
      'graceWindowMinutes',
      'maxConsecutiveFails',
      'removedFromDocPolicy',
      'scanIntervalMinutes',
      'smartStartupScan',
      'autoRegenerateDoc',
      'autoGenerateWorkingDocs',
      'updateRepo'
    ]
  }
];

function ScopeBadge({ scope }: { scope?: SettingsSchemaField['scope'] }) {
  if (!scope) return null;
  const map = {
    live: { label: 'LIVE', cls: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' },
    next_scan: { label: 'NEXT SCAN', cls: 'border-sky-500/30 bg-sky-500/10 text-sky-300' },
    next_import: { label: 'NEXT IMPORT', cls: 'border-indigo-500/30 bg-indigo-500/10 text-indigo-300' },
    restart: { label: 'RESTART', cls: 'border-amber-500/30 bg-amber-500/10 text-amber-300' }
  }[scope];
  return (
    <span className={`ml-1.5 rounded border px-1 py-0.5 text-[9px] font-mono ${map.cls}`}>{map.label}</span>
  );
}

async function detectTauriDesktopVersion(): Promise<string | null> {
  try {
    const tauri = (window as unknown as { __TAURI__?: { core?: { invoke?: (cmd: string) => Promise<unknown> } } }).__TAURI__;
    if (typeof tauri?.core?.invoke !== 'function') return null;
    const v = await tauri.core.invoke('get_desktop_version');
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  } catch {
    return null;
  }
}

export function SettingsView({ sseTick, onToast, onRefreshGlobal }: SettingsViewProps) {
  const [prefs, updatePrefs] = useUiPreferences();
  const [schema, setSchema] = useState<Record<string, SettingsSchemaField>>({});
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [savedOverrides, setSavedOverrides] = useState<Record<string, unknown>>({});
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [saving, setSaving] = useState(false);
  const [filterText, setFilterText] = useState('');

  // Auto-Updater state
  const [updater, setUpdater] = useState<UpdaterStatus | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [applyingUpdate, setApplyingUpdate] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const desktopVersionRef = useRef<string | null>(null);
  const awaitingReloadRef = useRef(false);

  const formatForDraft = useCallback((raw: Record<string, unknown>) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw || {})) {
      out[k] = Array.isArray(v) ? v.join(', ') : v;
    }
    return out;
  }, []);

  const loadSettings = useCallback(async () => {
    try {
      const res = await apiFetch<{
        values: Record<string, unknown>;
        savedOverrides?: Record<string, unknown>;
        schema: Record<string, SettingsSchemaField>;
      }>('/api/settings');
      setSchema(res.schema || {});
      setValues(res.values || {});
      setSavedOverrides(res.savedOverrides || {});
      setDraft(formatForDraft(res.values || {}));
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  }, [formatForDraft, onToast]);

  const loadUpdater = useCallback(async () => {
    try {
      const dv = desktopVersionRef.current ?? (await detectTauriDesktopVersion());
      desktopVersionRef.current = dv;
      const qs = dv ? `?desktopVersion=${encodeURIComponent(dv)}` : '';
      const res = await apiFetch<UpdaterStatus>(`/api/updater/status${qs}`);
      setUpdater(res);
    } catch {
      // ignore if updater endpoint not reachable yet
    }
  }, []);

  useEffect(() => {
    loadSettings();
    loadUpdater();
  }, [loadSettings, loadUpdater]);

  // Refresh full updater status/logs when SSE ticks show progress or status change
  useEffect(() => {
    if (sseTick?.updater) {
      loadUpdater();
    }
  }, [
    sseTick?.updater?.updating,
    sseTick?.updater?.checking,
    sseTick?.updater?.progress,
    sseTick?.updater?.latestVersion,
    sseTick?.updater?.restartRequired,
    sseTick?.updater?.desktopRestartRequired,
    loadUpdater
  ]);

  // Auto-reload the UI once the backend finishes restarting after an update so new JS bundles load immediately
  useEffect(() => {
    if (!updater?.restartRequired) return;
    awaitingReloadRef.current = true;
    let cancelled = false;
    const id = window.setInterval(async () => {
      if (cancelled) return;
      try {
        const res = await apiFetch<UpdaterStatus>('/api/updater/status');
        if (!cancelled && res && !res.restartRequired && !res.updating && awaitingReloadRef.current) {
          awaitingReloadRef.current = false;
          window.clearInterval(id);
          window.location.reload();
        }
      } catch {
        // Backend is mid-restart — keep polling until it comes back up
      }
    }, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [updater?.restartRequired]);

  const saveKeys = useCallback(
    async (
      payload: Record<string, unknown>,
      customMsg?: string | ((savedValues: Record<string, unknown>) => string),
      partial = false
    ) => {
      setSaving(true);
      try {
        const normalizedPayload: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(payload)) {
          const spec = schema[k];
          const isCsv = spec?.type === 'list' || Array.isArray(values[k]);
          if (isCsv && typeof v === 'string') {
            normalizedPayload[k] = v
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean);
          } else if (spec?.type === 'int') {
            const parsed = Number.parseInt(String(v ?? ''), 10);
            if (!Number.isFinite(parsed)) continue;
            normalizedPayload[k] = parsed;
          } else {
            normalizedPayload[k] = v;
          }
        }
        const res = await apiFetch<{
          updatedKeys: string[];
          values: Record<string, unknown>;
          savedOverrides?: Record<string, unknown>;
        }>('/api/settings', {
          method: 'PUT',
          json: normalizedPayload
        });
        setValues(res.values);
        if (res.savedOverrides) setSavedOverrides(res.savedOverrides);
        const formattedNext = formatForDraft(res.values);
        if (partial) {
          setDraft((prev) => {
            const merged = { ...prev };
            for (const k of Object.keys(payload)) {
              merged[k] = formattedNext[k];
            }
            return merged;
          });
        } else {
          setDraft(formattedNext);
        }
        const resolvedMsg = typeof customMsg === 'function' ? customMsg(res.values) : customMsg;
        onToast(
          resolvedMsg ||
            (res.updatedKeys.length
              ? `Saved ${res.updatedKeys.length} setting(s) to data/settings.json`
              : 'No changes to save'),
          'ok'
        );
        onRefreshGlobal();
        loadUpdater();
      } catch (err) {
        if (partial) {
          const rollback = formatForDraft(values);
          setDraft((prev) => {
            const restored = { ...prev };
            for (const k of Object.keys(payload)) {
              restored[k] = rollback[k];
            }
            return restored;
          });
        }
        onToast((err as Error).message, 'bad');
      } finally {
        setSaving(false);
      }
    },
    [schema, values, formatForDraft, onToast, onRefreshGlobal, loadUpdater]
  );

  const resetAllOverrides = async () => {
    const ok = await confirmAction({
      title: 'Reset Saved Settings Overrides?',
      message: 'Removes data/settings.json so environment defaults take effect on next restart.',
      confirmLabel: 'Reset Overrides',
      tone: 'warn'
    });
    if (!ok) return;
    try {
      await apiFetch('/api/settings/reset', { method: 'POST' });
      setSavedOverrides({});
      onToast('Cleared saved overrides in data/settings.json', 'ok');
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  };

  const checkForUpdates = async () => {
    setCheckingUpdate(true);
    try {
      const dv = desktopVersionRef.current ?? (await detectTauriDesktopVersion());
      desktopVersionRef.current = dv;
      const res = await apiFetch<UpdaterStatus>('/api/updater/check', {
        method: 'POST',
        json: { allowAutoInstall: false, ...(dv ? { desktopVersion: dv } : {}) }
      });
      setUpdater(res);
      if (res.error) {
        onToast(`Update check error: ${res.error}`, 'warn');
      } else if (res.desktopUpdateAvailable && !res.serverUpdateAvailable) {
        onToast(
          `Desktop app update v${res.latestVersion} available (desktop: v${res.desktopVersion}, server: v${res.serverVersion || res.currentVersion})`,
          'info'
        );
      } else if (res.updateAvailable) {
        onToast(`New release v${res.latestVersion} available!`, 'ok');
      } else {
        const dPart = res.desktopVersion ? ` · Desktop v${res.desktopVersion}` : '';
        onToast(`Up to date — Server v${res.serverVersion || res.currentVersion}${dPart}`, 'ok');
      }
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setCheckingUpdate(false);
    }
  };

  const applyUpdateNow = async (force = false) => {
    const desktopOnly = Boolean(updater?.desktopUpdateAvailable && !updater?.serverUpdateAvailable && !force);
    const ok = await confirmAction({
      title: force
        ? `Reinstall Release v${updater?.latestVersion || updater?.currentVersion || ''}?`
        : desktopOnly
          ? `Update Desktop App to v${updater?.latestVersion || ''}?`
          : `Install Update v${updater?.latestVersion || ''}?`,
      message: desktopOnly
        ? 'Downloads and SHA-256 verifies the desktop release package from GitHub Releases and updates the installed desktop binary (may prompt for your system password if installed in /usr/bin).'
        : 'Downloads the release archive from GitHub Releases, verifies SHA-256 checksums, applies the update safely without touching data/ or doc/, updates the desktop package if installed, and restarts the service.',
      confirmLabel: force
        ? `Reinstall v${updater?.latestVersion || 'Latest'}`
        : desktopOnly
          ? `Update Desktop to v${updater?.latestVersion || 'Latest'}`
          : `Install v${updater?.latestVersion || 'Latest'}`,
      tone: 'warn'
    });
    if (!ok) return;
    setApplyingUpdate(true);
    try {
      const dv = desktopVersionRef.current ?? (await detectTauriDesktopVersion());
      desktopVersionRef.current = dv;
      await apiFetch('/api/updater/apply', {
        method: 'POST',
        json: { force, ...(dv ? { desktopVersion: dv } : {}) }
      });
      onToast('Downloading & verifying SHA-256 release package…', 'info');
      loadUpdater();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setApplyingUpdate(false);
    }
  };

  const normalizeComparable = useCallback(
    (k: string, v: unknown) => {
      if (schema[k]?.type === 'int') {
        const parsed = Number.parseInt(String(v ?? ''), 10);
        return Number.isFinite(parsed) ? parsed : v;
      }
      return v;
    },
    [schema]
  );

  // Only send keys the user actually changed so untouched settings never become persisted overrides
  const changedDraft = useCallback((): Record<string, unknown> => {
    const baseline = formatForDraft(values) as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(draft)) {
      if (JSON.stringify(normalizeComparable(k, baseline[k])) !== JSON.stringify(normalizeComparable(k, v))) {
        out[k] = v;
      }
    }
    return out;
  }, [values, draft, formatForDraft, normalizeComparable]);

  const dirty = Object.keys(changedDraft()).length > 0;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && dirty && !saving) {
        e.preventDefault();
        saveKeys(changedDraft());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dirty, saving, changedDraft, saveKeys]);
  const q = filterText.trim().toLowerCase();
  const isUpdating = Boolean(updater?.updating || sseTick?.updater?.updating || applyingUpdate);
  const isChecking = Boolean(updater?.checking || checkingUpdate);

  // Live-poll updater progress & logs while an update is actively downloading/applying
  useEffect(() => {
    if (!isUpdating) return;
    const id = window.setInterval(() => {
      loadUpdater();
    }, 1200);
    return () => window.clearInterval(id);
  }, [isUpdating, loadUpdater]);

  return (
    <div className="space-y-5">
      {/* Appearance & Interface Preferences */}
      <section className="oled-card rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Palette className="w-5 h-5 accent-text" />
            <div>
              <h2 className="text-sm font-bold text-zinc-100">Appearance &amp; Interface</h2>
              <p className="text-xs text-zinc-400">
                Customize OLED density, accent highlight color, pinned navigation tabs &amp; watch history
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {prefs.pinnedTabs.length > 0 && (
              <button
                onClick={() => {
                  updatePrefs({ pinnedTabs: [] });
                  onToast('Reset pinned sidebar tabs', 'ok');
                }}
                className="rounded-lg border border-white/[0.1] bg-black px-2.5 py-1.5 text-xs text-zinc-300 hover:text-zinc-100 cursor-pointer"
              >
                Reset Pinned Tabs ({prefs.pinnedTabs.length})
              </button>
            )}
            <button
              onClick={() => {
                clearRecentWatches();
                onToast('Cleared Recently Watched history', 'ok');
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-black px-2.5 py-1.5 text-xs text-zinc-300 hover:text-rose-300 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" /> Clear Watch History
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
          <div className="rounded-xl border border-white/[0.06] bg-black/50 p-3.5 space-y-2">
            <div className="text-xs font-semibold text-zinc-200">Layout Density</div>
            <div className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-black p-1">
              {(['comfortable', 'compact'] as const).map((d) => (
                <button
                  key={d}
                  onClick={() => updatePrefs({ density: d })}
                  className={`rounded-md px-3 py-1 text-xs font-semibold capitalize transition cursor-pointer ${
                    prefs.density === d ? 'accent-bg text-black' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {d}
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-white/[0.06] bg-black/50 p-3.5 space-y-2">
            <div className="text-xs font-semibold text-zinc-200">Accent Preset</div>
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  { id: 'sky', label: 'Sky', dot: '#38bdf8' },
                  { id: 'emerald', label: 'Emerald', dot: '#34d399' },
                  { id: 'violet', label: 'Violet', dot: '#a78bfa' },
                  { id: 'amber', label: 'Amber', dot: '#fbbf24' }
                ] as Array<{ id: UiAccent; label: string; dot: string }>
              ).map((preset) => (
                <button
                  key={preset.id}
                  onClick={() => updatePrefs({ accent: preset.id })}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                    prefs.accent === preset.id
                      ? 'accent-border accent-soft-bg text-zinc-100'
                      : 'border-white/[0.08] bg-black text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: preset.dot }} />
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Software Updates & Auto-Updater Hero Panel */}
      <section className="oled-card rounded-xl p-5 space-y-4 border-sky-500/20">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <div
              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border ${
                updater?.updateAvailable
                  ? 'border-sky-400/40 bg-sky-500/15 text-sky-300'
                  : 'border-emerald-500/35 bg-emerald-500/12 text-emerald-300'
              }`}
            >
              {updater?.updateAvailable ? (
                <ArrowUpCircle className="w-6 h-6 animate-pulse" />
              ) : (
                <ShieldCheck className="w-6 h-6" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-bold text-zinc-100">Software Updates &amp; Auto-Updater</h2>
                <span className="rounded-full border border-white/[0.1] bg-white/[0.04] px-2 py-0.5 text-[10px] font-mono text-zinc-200">
                  Server: v{updater?.serverVersion || updater?.currentVersion || '2.5.0'}
                </span>
                {updater?.desktopVersion && (
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-mono ${
                      updater.desktopUpdateAvailable
                        ? 'border-amber-400/40 bg-amber-500/15 text-amber-300'
                        : 'border-white/[0.1] bg-white/[0.04] text-zinc-300'
                    }`}
                  >
                    Desktop: v{updater.desktopVersion}
                  </span>
                )}
                {updater?.updateAvailable ? (
                  <span className="rounded-full border border-sky-400/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-mono font-semibold text-sky-300">
                    {updater.desktopUpdateAvailable && !updater.serverUpdateAvailable
                      ? `Desktop Update: v${updater.latestVersion}`
                      : `New Release: v${updater.latestVersion}`}
                  </span>
                ) : updater?.lastCheckedAt ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2 py-0.5 text-[10px] font-mono text-emerald-300">
                    <CheckCircle2 className="w-3 h-3" /> Up to Date
                  </span>
                ) : null}
              </div>
              <p className="text-xs text-zinc-400 mt-1">
                Watches GitHub Releases (<code className="text-zinc-300">{updater?.repo || 'GeneticxCln/stremio-doc-iptv-addon'}</code>), verifies{' '}
                <code className="text-zinc-300">SHA256SUMS.txt</code>, updates server + OLED UI + desktop binary, and restarts cleanly.
              </p>
              <div className="text-[11px] font-mono text-zinc-500 mt-1">
                Last checked: {updater?.lastCheckedAt ? fmtRelativeTime(updater.lastCheckedAt) : 'Not checked yet'}
                {updater?.publishedAt ? ` · Latest published ${fmtRelativeTime(updater.publishedAt)}` : ''}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              onClick={checkForUpdates}
              disabled={isChecking || isUpdating}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] px-3.5 py-2 text-xs font-semibold text-zinc-200 hover:bg-white/[0.08] disabled:opacity-50 transition cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isChecking ? 'animate-spin' : ''}`} />
              {isChecking ? 'Checking…' : 'Check for Updates'}
            </button>

            {updater?.updateAvailable ? (
              <button
                onClick={() => applyUpdateNow(false)}
                disabled={isUpdating}
                className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-sky-500 to-emerald-500 px-4 py-2 text-xs font-bold text-black hover:opacity-95 disabled:opacity-50 transition cursor-pointer shadow-lg shadow-sky-500/20"
              >
                <Download className="w-3.5 h-3.5" />
                {isUpdating
                  ? 'Installing…'
                  : updater.desktopUpdateAvailable && !updater.serverUpdateAvailable
                    ? `Update Desktop to v${updater.latestVersion}`
                    : `Install v${updater.latestVersion} Now`}
              </button>
            ) : updater?.latestVersion ? (
              <button
                onClick={() => applyUpdateNow(true)}
                disabled={isUpdating || isChecking}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-black px-3 py-2 text-xs font-medium text-zinc-400 hover:border-sky-500/40 hover:text-sky-300 disabled:opacity-50 transition cursor-pointer"
                title="Re-download and reinstall the latest GitHub Release"
              >
                <Download className="w-3.5 h-3.5" />
                Reinstall v{updater.latestVersion}
              </button>
            ) : null}

            {updater?.releaseUrl && (
              <a
                href={updater.releaseUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-black px-3 py-2 text-xs text-zinc-400 hover:text-sky-300 transition"
              >
                Release
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
        </div>

        {/* Auto-Updater Policy Controls (instant-save toggles) */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-3 border-t border-white/[0.06]">
          <div className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.06] bg-black/50 px-3.5 py-2.5">
            <div className="min-w-0">
              <div className="text-xs font-medium text-zinc-200">Check Automatically</div>
              <div className="text-[10px] text-zinc-500">Poll GitHub Releases in background</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(draft.autoUpdateEnabled)}
              aria-label="Check Automatically"
              onClick={() => {
                const next = !draft.autoUpdateEnabled;
                setDraft((p) => ({ ...p, autoUpdateEnabled: next }));
                saveKeys({ autoUpdateEnabled: next }, `Automatic update checks ${next ? 'enabled' : 'disabled'}`, true);
              }}
              className={`relative h-6 w-11 shrink-0 rounded-full transition cursor-pointer ${
                draft.autoUpdateEnabled ? 'bg-emerald-500' : 'bg-zinc-800'
              }`}
            >
              <span
                className={`block h-4 w-4 rounded-full bg-black transition-transform ${
                  draft.autoUpdateEnabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.06] bg-black/50 px-3.5 py-2.5">
            <div className="min-w-0">
              <div className="text-xs font-medium text-zinc-200">Auto-Install Releases</div>
              <div className="text-[10px] text-zinc-500">Download, SHA-256 verify &amp; restart</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(draft.autoUpdateInstall)}
              aria-label="Auto-Install Releases"
              onClick={() => {
                const next = !draft.autoUpdateInstall;
                setDraft((p) => ({ ...p, autoUpdateInstall: next }));
                saveKeys(
                  { autoUpdateInstall: next },
                  `Unattended auto-install ${next ? 'enabled' : 'disabled'}`,
                  true
                );
              }}
              className={`relative h-6 w-11 shrink-0 rounded-full transition cursor-pointer ${
                draft.autoUpdateInstall ? 'bg-sky-500' : 'bg-zinc-800'
              }`}
            >
              <span
                className={`block h-4 w-4 rounded-full bg-black transition-transform ${
                  draft.autoUpdateInstall ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.06] bg-black/50 px-3.5 py-2.5">
            <div className="min-w-0">
              <div className="text-xs font-medium text-zinc-200">Check Interval</div>
              <div className="text-[10px] text-zinc-500">Hours between release checks</div>
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                min={1}
                max={168}
                value={draft.autoUpdateIntervalHours === '' ? '' : String(draft.autoUpdateIntervalHours ?? 6)}
                onChange={(e) => setDraft((p) => ({ ...p, autoUpdateIntervalHours: e.target.value }))}
                onBlur={() => {
                  const parsed = Number.parseInt(String(draft.autoUpdateIntervalHours ?? ''), 10);
                  if (!Number.isFinite(parsed)) {
                    setDraft((p) => ({ ...p, autoUpdateIntervalHours: values.autoUpdateIntervalHours ?? 6 }));
                    return;
                  }
                  if (parsed !== values.autoUpdateIntervalHours) {
                    saveKeys(
                      { autoUpdateIntervalHours: parsed },
                      (savedVals) => `Update check interval set to every ${savedVals.autoUpdateIntervalHours ?? parsed}h`,
                      true
                    );
                  } else {
                    setDraft((p) => ({ ...p, autoUpdateIntervalHours: parsed }));
                  }
                }}
                className="w-16 rounded-md border border-white/[0.1] bg-black px-2 py-1 text-right font-mono text-xs text-zinc-100 outline-none focus:border-sky-500/60"
              />
              <span className="text-[11px] font-mono text-zinc-500">hrs</span>
            </div>
          </div>
        </div>

        {/* Live Progress Banner */}
        {(isUpdating || updater?.progress) && (
          <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-3.5 py-2 text-xs font-mono text-sky-200 flex items-center gap-2">
            {isUpdating && <RefreshCw className="w-3.5 h-3.5 animate-spin text-sky-400 shrink-0" />}
            <span>{sseTick?.updater?.progress || updater?.progress}</span>
          </div>
        )}

        {updater?.desktopRestartRequired && (
          <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2 text-xs font-mono text-emerald-200">
            Desktop package upgraded — close and reopen Doc IPTV Control Center to run the new native binary.
          </div>
        )}

        {updater?.manualInstallCommand && (
          <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200 space-y-1.5">
            <div className="font-semibold">
              Verified desktop package downloaded — run this command to finish upgrading /usr/bin/doc-iptv-control-center:
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 rounded bg-black/80 px-2.5 py-1.5 font-mono text-[11px] text-amber-100 overflow-x-auto">
                {updater.manualInstallCommand}
              </code>
              <button
                type="button"
                onClick={async () => {
                  await copyToClipboard(updater.manualInstallCommand || '');
                  onToast('Copied system desktop install command', 'ok');
                }}
                className="inline-flex items-center gap-1 rounded-md border border-amber-400/40 bg-amber-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25 shrink-0 cursor-pointer"
              >
                <Copy className="w-3 h-3" />
                Copy
              </button>
            </div>
          </div>
        )}

        {updater?.error && (
          <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3.5 py-2 text-xs font-mono text-rose-300">
            {updater.error}
          </div>
        )}

        {/* Release Notes Toggle + Live Updater Console */}
        {updater?.releaseNotes && (
          <div className="pt-1">
            <button
              onClick={() => setNotesOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-zinc-200 cursor-pointer"
            >
              {notesOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              {updater.releaseName || `Release v${updater.latestVersion}`} Notes
            </button>
            {notesOpen && (
              <pre className="mt-2 max-h-48 overflow-y-auto rounded-lg border border-white/[0.06] bg-black/80 p-3 font-mono text-[11px] text-zinc-300 whitespace-pre-wrap">
                {updater.releaseNotes}
              </pre>
            )}
          </div>
        )}

        {(updater?.logs || []).length > 0 && (
          <div className="rounded-lg border border-white/[0.06] bg-black/80 p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-400 mb-1.5">
              <Terminal className="w-3.5 h-3.5 text-sky-400" />
              Updater Log
            </div>
            <pre className="max-h-36 overflow-y-auto font-mono text-[11px] leading-relaxed text-zinc-400 whitespace-pre-wrap">
              {updater!.logs.slice(-15).join('\n')}
            </pre>
          </div>
        )}
      </section>

      {/* Runtime Settings Filter & Save Bar */}
      <div className="oled-card flex flex-wrap items-center justify-between gap-3 rounded-xl p-3.5">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Filter runtime settings or ENV keys…"
            className="w-full rounded-lg border border-white/[0.08] bg-black pl-9 pr-3 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-sky-500/60"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {Object.keys(savedOverrides).length > 0 && (
            <button
              type="button"
              onClick={resetAllOverrides}
              className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] font-medium text-amber-300 hover:bg-amber-500/20 cursor-pointer"
              title="Clear saved overrides in data/settings.json"
            >
              Reset {Object.keys(savedOverrides).length} Override{Object.keys(savedOverrides).length === 1 ? '' : 's'}
            </button>
          )}
          {dirty && (
            <span className="text-xs font-medium text-amber-300 mr-1">Unsaved (Ctrl+S)</span>
          )}
          <button
            onClick={() => setDraft(formatForDraft(values))}
            disabled={!dirty}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-black px-3 py-1.5 text-xs text-zinc-300 disabled:opacity-40 hover:bg-white/[0.05] cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Reset
          </button>
          <button
            onClick={() => saveKeys(changedDraft())}
            disabled={saving || !dirty}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-black hover:bg-emerald-400 disabled:opacity-40 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving…' : 'Save & Apply'}
          </button>
        </div>
      </div>

      {/* Settings Groups */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        {GROUPS.map((g) => {
          const matchingKeys = g.keys.filter((k) => {
            const spec = schema[k];
            if (!spec) return false;
            if (!q) return true;
            return (
              spec.label.toLowerCase().includes(q) ||
              spec.envKey.toLowerCase().includes(q) ||
              g.title.toLowerCase().includes(q)
            );
          });
          if (matchingKeys.length === 0) return null;

          return (
            <section key={g.title} className="oled-card rounded-xl p-4 space-y-3">
              <div className="border-b border-white/[0.06] pb-2.5">
                <h3 className="text-sm font-semibold text-zinc-100">{g.title}</h3>
                <p className="text-xs text-zinc-500">{g.subtitle}</p>
              </div>
              <div className="space-y-3">
                {matchingKeys.map((key) => {
                  const spec = schema[key];
                  const val = draft[key];

                  return (
                    <div key={key} className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <div className="flex items-center flex-wrap text-xs font-medium text-zinc-200">
                          <span>{spec.label}</span>
                          <ScopeBadge scope={spec.scope} />
                          {key in savedOverrides && (
                            <span
                              className="ml-1.5 h-1.5 w-1.5 rounded-full bg-amber-400 inline-block"
                              title="Overridden in data/settings.json"
                            />
                          )}
                        </div>
                        <div className="text-[10px] font-mono text-zinc-500">{spec.envKey}</div>
                      </div>

                      {spec.type === 'bool' ? (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={Boolean(val)}
                          aria-label={spec.label}
                          onClick={() => setDraft((prev) => ({ ...prev, [key]: !prev[key] }))}
                          className={`relative h-6 w-11 shrink-0 rounded-full transition cursor-pointer ${
                            val ? 'bg-emerald-500' : 'bg-zinc-800'
                          }`}
                        >
                          <span
                            className={`block h-4 w-4 rounded-full bg-black transition-transform ${
                              val ? 'translate-x-6' : 'translate-x-1'
                            }`}
                          />
                        </button>
                      ) : spec.type === 'int' ? (
                        <input
                          type="number"
                          min={spec.min}
                          max={spec.max}
                          value={val === '' ? '' : String(val ?? 0)}
                          onChange={(e) => setDraft((prev) => ({ ...prev, [key]: e.target.value }))}
                          className="w-28 rounded-lg border border-white/[0.08] bg-black px-2.5 py-1.5 text-right font-mono tabular-nums text-xs text-zinc-100 outline-none focus:border-sky-500/60"
                        />
                      ) : spec.type === 'enum' ? (
                        <select
                          value={String(val ?? '')}
                          onChange={(e) => setDraft((prev) => ({ ...prev, [key]: e.target.value }))}
                          className="w-36 rounded-lg border border-white/[0.08] bg-black px-2.5 py-1.5 font-mono text-xs text-zinc-100 outline-none"
                        >
                          {(spec.values || []).map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          value={Array.isArray(val) ? val.join(', ') : String(val ?? '')}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              [key]: e.target.value
                            }))
                          }
                          placeholder={spec.type === 'string' ? 'owner/repo' : 'e.g. en, us, uk'}
                          className="w-48 rounded-lg border border-white/[0.08] bg-black px-2.5 py-1.5 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-sky-500/60"
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
