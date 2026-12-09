import { useEffect, useState } from 'react';
import type { SseTickPayload } from '../types';

const TOKEN_STORAGE_KEY = 'doc_iptv_admin_token';

export function getCustomServerBase(): string {
  return localStorage.getItem('doc_iptv_server_base') || '';
}

export function setCustomServerBase(url: string): void {
  const clean = url.trim().replace(/\/+$/, '');
  if (clean) localStorage.setItem('doc_iptv_server_base', clean);
  else localStorage.removeItem('doc_iptv_server_base');
}

export function resolveApiBase(
  locationLike: { protocol: string; hostname: string },
  hasTauriInternals: boolean,
  customBase: string | null
): string {
  if (customBase) return customBase.replace(/\/+$/, '');
  // Tauri v2 injects __TAURI_INTERNALS__ on every page, including the backend UI
  // loaded after navigate_to_backend(). Only the boot shell uses the tauri: origin.
  if (locationLike.protocol === 'tauri:' || locationLike.hostname === 'tauri.localhost') {
    return 'http://127.0.0.1:7000';
  }
  if (locationLike.protocol === 'http:' || locationLike.protocol === 'https:') return '';
  return hasTauriInternals ? 'http://127.0.0.1:7000' : '';
}

export function getApiBase(): string {
  const custom = localStorage.getItem('doc_iptv_server_base');
  const hasTauriInternals =
    typeof window !== 'undefined' && Boolean((window as unknown as Record<string, unknown>).__TAURI_INTERNALS__);
  const locationLike =
    typeof window !== 'undefined' ? window.location : { protocol: '', hostname: '' };
  return resolveApiBase(locationLike, hasTauriInternals, custom);
}

export function getStoredToken(): string {
  return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
}

export function setStoredToken(token: string): void {
  if (token.trim()) localStorage.setItem(TOKEN_STORAGE_KEY, token.trim());
  else localStorage.removeItem(TOKEN_STORAGE_KEY);
}

export function getBootstrapMeta() {
  const getMeta = (name: string, fallback: string) =>
    document.querySelector(`meta[name="${name}"]`)?.getAttribute('content') || fallback;
  const customBase = (localStorage.getItem('doc_iptv_server_base') || '').replace(/\/+$/, '');
  const origin = customBase
    ? customBase
    : window.location.origin.startsWith('http')
      ? window.location.origin
      : getApiBase() || 'http://127.0.0.1:7000';
  // Server-injected meta may contain an unroutable wildcard bind address (0.0.0.0 / [::]) or be stale
  // relative to a user-chosen custom backend URL; in those cases derive URLs from the real origin.
  const metaIsUsable = (value: string) => Boolean(value) && !/\/\/(0\.0\.0\.0|\[::\])(:|\/|$)/.test(value);
  const pick = (name: string, fallback: string) => {
    if (customBase) return fallback;
    const v = getMeta(name, '');
    return metaIsUsable(v) ? v : fallback;
  };
  return {
    addonName: getMeta('addon-name', 'MuxCore'),
    manifestHttp: pick('addon-manifest-http', `${origin}/manifest.json`),
    manifestStremio: pick('addon-manifest-stremio', `stremio://${origin.replace(/^https?:\/\//, '')}/manifest.json`),
    serverBase: pick('addon-server-base', origin)
  };
}

export async function apiFetch<T = unknown>(
  endpoint: string,
  options: RequestInit & { json?: unknown } = {}
): Promise<T> {
  const base = getApiBase();
  const headers = new Headers(options.headers || {});
  const token = getStoredToken();
  if (token && !headers.has('x-admin-token')) {
    headers.set('x-admin-token', token);
  }

  let body = options.body;
  if (options.json !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(options.json);
  }

  const res = await fetch(`${base}${endpoint}`, {
    ...options,
    headers,
    body
  });

  if (res.status === 401) {
    const err = new Error('Unauthorized — enter ADMIN_TOKEN to continue') as Error & { status?: number };
    err.status = 401;
    throw err;
  }

  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { raw: text };
  }

  if (!res.ok) {
    const msg: string =
      parsed && typeof parsed === 'object' && 'error' in parsed
        ? String((parsed as { error: unknown }).error)
        : `HTTP ${res.status}`;
    const err = new Error(msg) as Error & { status?: number; payload?: unknown };
    err.status = res.status;
    err.payload = parsed;
    throw err;
  }

  return parsed as T;
}

export async function downloadWithAuth(endpoint: string, fallbackFilename = 'download'): Promise<void> {
  const base = getApiBase();
  const headers = new Headers();
  const token = getStoredToken();
  if (token) headers.set('x-admin-token', token);
  const res = await fetch(`${base}${endpoint}`, { headers });
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
  const blob = await res.blob();
  const disp = res.headers.get('content-disposition') || '';
  const match = disp.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] || fallbackFilename;
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
}

export function useLiveEvents(tokenVersion = 0) {
  const [tick, setTick] = useState<SseTickPayload | null>(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const token = getStoredToken();
    const qs = token ? `?token=${encodeURIComponent(token)}` : '';
    const url = `${getApiBase()}/api/events${qs}`;
    let es: EventSource | null = null;
    let closed = false;

    const connect = () => {
      if (closed) return;
      es = new EventSource(url);
      es.onopen = () => setConnected(true);
      es.addEventListener('tick', (ev) => {
        try {
          setTick(JSON.parse((ev as MessageEvent).data) as SseTickPayload);
          setConnected(true);
        } catch {
          // ignore malformed event
        }
      });
      es.onerror = () => {
        setConnected(false);
      };
    };

    connect();
    return () => {
      closed = true;
      es?.close();
    };
  }, [tokenVersion]);

  return { tick, connected };
}

export function fmtNum(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '0';
  return Number(n).toLocaleString();
}

export function fmtBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let v = bytes;
  while (v >= 1024 && idx < units.length - 1) {
    v /= 1024;
    idx++;
  }
  return `${v.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function fmtRelativeTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const diffSec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (diffSec < 5) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return d.toLocaleDateString();
}

export function cleanDisplayName(raw: string): string {
  return String(raw || '')
    .replace(/^[A-Z]{2,3}\s*[:|]\s*/i, '')
    .replace(/\s*\((4K|UHD|FHD|HD|SD|HEVC|H265|VIP|BACKUP|LOW)\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim() || raw;
}

export function makeInitials(name: string): string {
  const cleaned = cleanDisplayName(name).replace(/[^a-zA-Z0-9\s]/g, ' ').trim();
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'TV';
  if (words.length === 1) return words[0].slice(0, 3).toUpperCase();
  return (words[0][0] + words[1][0] + (words[2]?.[0] || '')).toUpperCase();
}

const AVATAR_GRADIENTS = [
  'from-sky-500/30 to-cyan-900/40 text-sky-300 border-sky-500/30',
  'from-emerald-500/30 to-teal-900/40 text-emerald-300 border-emerald-500/30',
  'from-indigo-500/30 to-blue-900/40 text-indigo-300 border-indigo-500/30',
  'from-amber-500/30 to-orange-900/40 text-amber-300 border-amber-500/30',
  'from-fuchsia-500/30 to-purple-900/40 text-fuchsia-300 border-fuchsia-500/30',
  'from-rose-500/30 to-red-900/40 text-rose-300 border-rose-500/30'
];

export function avatarGradient(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = ((hash << 5) - hash + name.charCodeAt(i)) | 0;
  return AVATAR_GRADIENTS[Math.abs(hash) % AVATAR_GRADIENTS.length];
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  }
}
