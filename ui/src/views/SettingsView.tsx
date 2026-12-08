import { useCallback, useEffect, useState } from 'react';
import { RotateCcw, Save } from 'lucide-react';
import type { SettingsSchemaField } from '../types';
import { apiFetch } from '../lib/api';

interface SettingsViewProps {
  onToast: (msg: string, level?: 'ok' | 'warn' | 'bad' | 'info') => void;
  onRefreshGlobal: () => void;
}

const GROUPS: Array<{ title: string; subtitle: string; keys: string[] }> = [
  {
    title: 'Quality & Live TV Hygiene',
    subtitle: 'Control which streams make it into Stremio, Kodi & IPTVnator',
    keys: ['minLiveHeight', 'requireVideoStream', 'filterPromoDividers', 'filterVodInLiveTv', 'groupingMode']
  },
  {
    title: 'Relay, HLS & EPG Streaming',
    subtitle: 'Signed stream relay, segment proxying, and live Xtream EPG',
    keys: ['enableStreamRelay', 'relayMaxConcurrent', 'relayProxyHlsSegments', 'xtreamPreferHls', 'enableEpg']
  },
  {
    title: 'VOD Import & Language Filters',
    subtitle: 'Speed threshold and language filters for Movies & TV Shows',
    keys: ['vodMinSpeedKbps', 'vodIncludeLanguages', 'vodExcludeLanguages']
  },
  {
    title: 'Scanner & Automation',
    subtitle: 'Concurrency, startup speedups, and automatic doc outputs',
    keys: ['httpConcurrency', 'playbackConcurrency', 'scanIntervalMinutes', 'smartStartupScan', 'autoRegenerateDoc', 'autoGenerateWorkingDocs']
  }
];

export function SettingsView({ onToast, onRefreshGlobal }: SettingsViewProps) {
  const [schema, setSchema] = useState<Record<string, SettingsSchemaField>>({});
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{
        values: Record<string, unknown>;
        schema: Record<string, SettingsSchemaField>;
      }>('/api/settings');
      setSchema(res.schema || {});
      setValues(res.values || {});
      setDraft(res.values || {});
    } catch (err) {
      onToast((err as Error).message, 'bad');
    }
  }, [onToast]);

  useEffect(() => {
    load();
  }, [load]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await apiFetch<{ updatedKeys: string[]; values: Record<string, unknown> }>('/api/settings', {
        method: 'PUT',
        json: draft
      });
      setValues(res.values);
      setDraft(res.values);
      onToast(
        res.updatedKeys.length
          ? `Saved ${res.updatedKeys.length} setting(s) to data/settings.json & applied live`
          : 'No changes to save',
        'ok'
      );
      onRefreshGlobal();
    } catch (err) {
      onToast((err as Error).message, 'bad');
    } finally {
      setSaving(false);
    }
  };

  const dirty = JSON.stringify(values) !== JSON.stringify(draft);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-900 bg-[#090a0d] p-4">
        <div>
          <h2 className="text-sm font-semibold text-zinc-100">Runtime Settings Studio</h2>
          <p className="text-xs text-zinc-500">
            Changes apply immediately in-memory and persist to <code className="text-zinc-300">data/settings.json</code> across restarts
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setDraft(values)}
            disabled={!dirty}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-black px-3 py-2 text-xs text-zinc-300 disabled:opacity-40 hover:bg-zinc-900 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Reset
          </button>
          <button
            onClick={handleSave}
            disabled={saving || !dirty}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-black hover:bg-emerald-400 disabled:opacity-40 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving…' : 'Save & Apply'}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        {GROUPS.map((g) => (
          <section key={g.title} className="rounded-xl border border-zinc-900 bg-[#090a0d] p-4 space-y-3">
            <div className="border-b border-zinc-900 pb-2.5">
              <h3 className="text-sm font-semibold text-zinc-100">{g.title}</h3>
              <p className="text-xs text-zinc-500">{g.subtitle}</p>
            </div>
            <div className="space-y-3">
              {g.keys.map((key) => {
                const spec = schema[key];
                if (!spec) return null;
                const val = draft[key];

                return (
                  <div key={key} className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-zinc-200">{spec.label}</div>
                      <div className="text-[10px] font-mono text-zinc-500">{spec.envKey}</div>
                    </div>

                    {spec.type === 'bool' ? (
                      <button
                        type="button"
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
                        value={Number(val ?? 0)}
                        onChange={(e) => setDraft((prev) => ({ ...prev, [key]: Number(e.target.value) }))}
                        className="w-28 rounded-lg border border-zinc-800 bg-black px-2.5 py-1.5 text-right font-mono text-xs text-zinc-100 outline-none focus:border-sky-500/60"
                      />
                    ) : spec.type === 'enum' ? (
                      <select
                        value={String(val ?? '')}
                        onChange={(e) => setDraft((prev) => ({ ...prev, [key]: e.target.value }))}
                        className="w-36 rounded-lg border border-zinc-800 bg-black px-2.5 py-1.5 font-mono text-xs text-zinc-100 outline-none"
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
                              .split(',')
                              .map((s) => s.trim())
                              .filter(Boolean)
                          }))
                        }
                        placeholder="e.g. en, us, uk"
                        className="w-44 rounded-lg border border-zinc-800 bg-black px-2.5 py-1.5 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-sky-500/60"
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
