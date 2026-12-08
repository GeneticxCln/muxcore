import { useCallback, useEffect, useState } from 'react';
import type { RecentWatchItem, TabId, UiAccent, UiDensity } from '../types';

export interface UiPreferences {
  density: UiDensity;
  accent: UiAccent;
  pinnedTabs: TabId[];
  liveViewMode: 'grid' | 'list';
}

const PREFS_KEY = 'doc_iptv_ui_prefs_v1';
const RECENT_KEY = 'doc_iptv_recent_watch_v1';
const PREFS_EVENT = 'doc-iptv-prefs-changed';
const RECENT_EVENT = 'doc-iptv-recent-changed';

export const DEFAULT_UI_PREFS: UiPreferences = {
  density: 'comfortable',
  accent: 'sky',
  pinnedTabs: [],
  liveViewMode: 'grid'
};

export function loadUiPreferences(): UiPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_UI_PREFS };
    const parsed = JSON.parse(raw) as Partial<UiPreferences>;
    return {
      density: parsed.density === 'compact' ? 'compact' : 'comfortable',
      accent: ['sky', 'emerald', 'violet', 'amber'].includes(String(parsed.accent))
        ? (parsed.accent as UiAccent)
        : 'sky',
      pinnedTabs: Array.isArray(parsed.pinnedTabs)
        ? (parsed.pinnedTabs.filter((x) => typeof x === 'string') as TabId[]).slice(0, 6)
        : [],
      liveViewMode: parsed.liveViewMode === 'list' ? 'list' : 'grid'
    };
  } catch {
    return { ...DEFAULT_UI_PREFS };
  }
}

export function applyUiPreferencesToDom(prefs: UiPreferences) {
  const root = document.documentElement;
  root.setAttribute('data-density', prefs.density);
  root.setAttribute('data-accent', prefs.accent);
}

export function saveUiPreferences(patch: Partial<UiPreferences>): UiPreferences {
  const next = { ...loadUiPreferences(), ...patch };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  applyUiPreferencesToDom(next);
  window.dispatchEvent(new CustomEvent(PREFS_EVENT, { detail: next }));
  return next;
}

export function useUiPreferences(): [UiPreferences, (patch: Partial<UiPreferences>) => void] {
  const [prefs, setPrefs] = useState<UiPreferences>(() => {
    const initial = loadUiPreferences();
    applyUiPreferencesToDom(initial);
    return initial;
  });

  useEffect(() => {
    applyUiPreferencesToDom(prefs);
  }, [prefs]);

  useEffect(() => {
    const onChange = (e: Event) => {
      const detail = (e as CustomEvent<UiPreferences>).detail;
      setPrefs(detail || loadUiPreferences());
    };
    window.addEventListener(PREFS_EVENT, onChange);
    return () => window.removeEventListener(PREFS_EVENT, onChange);
  }, []);

  const update = useCallback((patch: Partial<UiPreferences>) => {
    setPrefs(saveUiPreferences(patch));
  }, []);

  return [prefs, update];
}

export function loadRecentWatches(): RecentWatchItem[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x) => x && x.id && x.title && x.kind).slice(0, 16);
  } catch {
    return [];
  }
}

export function recordRecentWatch(item: Omit<RecentWatchItem, 'watchedAt'>): RecentWatchItem[] {
  const prev = loadRecentWatches();
  const key = `${item.kind}:${item.channelId || item.id}`;
  const filtered = prev.filter((x) => `${x.kind}:${x.channelId || x.id}` !== key);
  const next: RecentWatchItem[] = [{ ...item, watchedAt: Date.now() }, ...filtered].slice(0, 16);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
  window.dispatchEvent(new CustomEvent(RECENT_EVENT, { detail: next }));
  return next;
}

export function clearRecentWatches(scope: 'all' | 'live' | 'vod' = 'all'): void {
  try {
    if (scope === 'all') {
      localStorage.removeItem(RECENT_KEY);
    } else {
      const keep = loadRecentWatches().filter((x) =>
        scope === 'live' ? x.kind !== 'live' : x.kind === 'live'
      );
      localStorage.setItem(RECENT_KEY, JSON.stringify(keep));
    }
  } catch {
    // ignore
  }
  window.dispatchEvent(new CustomEvent(RECENT_EVENT, { detail: loadRecentWatches() }));
}

export function useRecentWatches(): RecentWatchItem[] {
  const [items, setItems] = useState<RecentWatchItem[]>(loadRecentWatches);
  useEffect(() => {
    const onChange = (e: Event) => {
      const detail = (e as CustomEvent<RecentWatchItem[]>).detail;
      setItems(Array.isArray(detail) ? detail : loadRecentWatches());
    };
    window.addEventListener(RECENT_EVENT, onChange);
    return () => window.removeEventListener(RECENT_EVENT, onChange);
  }, []);
  return items;
}
