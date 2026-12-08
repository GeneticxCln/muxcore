import { spawn } from 'node:child_process';

/**
 * Parse vertical pixel height from a resolution string such as "1920x1080", "1080p", or "720".
 */
export function parseResolutionHeight(resolution) {
  if (!resolution) return null;
  const s = String(resolution).trim();
  const wxh = s.match(/(\d{3,4})\s*[x×]\s*(\d{3,4})/i);
  if (wxh) {
    const h = Number.parseInt(wxh[2], 10);
    return Number.isFinite(h) && h > 0 ? h : null;
  }
  const pMatch = s.match(/\b(\d{3,4})\s*p\b/i) || s.match(/^(\d{3,4})$/);
  if (pMatch) {
    const h = Number.parseInt(pMatch[1], 10);
    return Number.isFinite(h) && h > 0 ? h : null;
  }
  return null;
}

/**
 * Flags channels whose display name claims a higher resolution tier (4K/UHD, FHD/1080p, HD/720p)
 * than what FFprobe actually detected on the stream.
 */
export function detectLabelMismatch(name, resolution) {
  const height = parseResolutionHeight(resolution);
  if (!height || !name) return null;
  const upper = String(name).toUpperCase();

  if (/\b(4K|UHD|2160P?)\b/.test(upper) && height < 1800) {
    return `Claims 4K · Actual ${height}p`;
  }
  if (/\b(FHD|1080P|FULL\s*HD)\b/.test(upper) && height < 900) {
    return `Claims FHD · Actual ${height}p`;
  }
  if (/\b(HD|720P)\b/.test(upper) && !/\b(SD|480P)\b/.test(upper) && height < 640) {
    return `Claims HD · Actual ${height}p`;
  }
  return null;
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function roundTenth(v) {
  return Math.round(v * 10) / 10;
}

function scoreToGrade(score) {
  if (score >= 9.0) return 'A+';
  if (score >= 8.0) return 'A';
  if (score >= 7.0) return 'B';
  if (score >= 5.5) return 'C';
  if (score >= 4.0) return 'D';
  return 'F';
}

function codecTierScore(codec) {
  if (!codec) return 0.45;
  const c = String(codec).toLowerCase();
  if (c.includes('hevc') || c.includes('h265') || c.includes('av1')) return 1.0;
  if (c.includes('h264') || c.includes('avc')) return 0.8;
  if (c.includes('vp9') || c.includes('mpeg')) return 0.6;
  return 0.5;
}

function computeGroupMetric(bucket) {
  const total = bucket.total;
  if (total === 0) return null;
  const aliveRatio = bucket.alive / total;

  // Latency component (0..10): <=150ms -> 10, >=2000ms -> 0
  let latencyScore = 5.0;
  if (bucket.latencies.length > 0) {
    const sorted = [...bucket.latencies].sort((a, b) => a - b);
    const mid = sorted[Math.floor(sorted.length / 2)];
    latencyScore = clamp01(1 - (mid - 150) / 1850) * 10;
  }

  // Content / reliability component (0..10)
  const contentScore = clamp01(aliveRatio) * 10;

  // Quality tier component (0..10): 60% HD/UHD ratio + 40% codec tier among alive streams
  let qualityScore = 0;
  if (bucket.alive > 0) {
    const hdRatio = bucket.hdCount / bucket.alive;
    const avgCodec = bucket.codecSum / bucket.alive;
    qualityScore = (0.6 * clamp01(hdRatio) + 0.4 * clamp01(avgCodec)) * 10;
  }

  const composite = roundTenth(0.25 * latencyScore + 0.4 * contentScore + 0.35 * qualityScore);
  return {
    key: bucket.key,
    score: composite,
    grade: scoreToGrade(composite),
    total,
    alive: bucket.alive,
    alivePct: Math.round(aliveRatio * 100),
    hdPct: bucket.alive > 0 ? Math.round((bucket.hdCount / bucket.alive) * 100) : 0,
    medianLatencyMs:
      bucket.latencies.length > 0
        ? [...bucket.latencies].sort((a, b) => a - b)[Math.floor(bucket.latencies.length / 2)]
        : null,
    mismatches: bucket.mismatches
  };
}

/**
 * Computes 0..10 composite health scores per provider hostname and per channel group
 * using IPTVChecker's weighted model: 0.25 * latency + 0.40 * aliveRatio + 0.35 * qualityTier.
 */
export function computeHealthScores(rows = []) {
  const byProvider = new Map();
  const byGroup = new Map();

  const touch = (map, key) => {
    let b = map.get(key);
    if (!b) {
      b = { key, total: 0, alive: 0, hdCount: 0, codecSum: 0, latencies: [], mismatches: 0 };
      map.set(key, b);
    }
    return b;
  };

  for (const r of rows) {
    const isAlive = r.is_active === 1 || r.stage === 'playable';
    const height = parseResolutionHeight(r.resolution);
    const isHd = height !== null && height >= 720;
    const codecScore = codecTierScore(r.video_codec);
    const mismatch = isAlive && detectLabelMismatch(r.display_name || r.raw_name, r.resolution) ? 1 : 0;

    let host = 'unknown';
    try {
      host = new URL(r.url).hostname.toLowerCase();
    } catch {
      host = 'unknown';
    }
    const group = String(r.group_name || 'General').trim() || 'General';

    for (const [map, key] of [
      [byProvider, host],
      [byGroup, group]
    ]) {
      const b = touch(map, key);
      b.total += 1;
      if (isAlive) {
        b.alive += 1;
        if (isHd) b.hdCount += 1;
        b.codecSum += codecScore;
        if (Number.isFinite(r.latency_ms) && r.latency_ms > 0) b.latencies.push(r.latency_ms);
        b.mismatches += mismatch;
      }
    }
  }

  const providerScores = [...byProvider.values()]
    .filter((b) => b.total >= 2)
    .map(computeGroupMetric)
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || b.alive - a.alive)
    .slice(0, 20);

  const groupScores = [...byGroup.values()]
    .filter((b) => b.alive >= 1)
    .map(computeGroupMetric)
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || b.alive - a.alive)
    .slice(0, 20);

  return { providerScores, groupScores };
}

/**
 * Sends a non-blocking native Linux desktop notification via `notify-send` when available.
 * Safe no-op during automated tests or on headless servers without a display/D-Bus session.
 */
export function sendDesktopNotification(title, body, { urgency = 'normal' } = {}) {
  if (process.env.NODE_ENV === 'test' || process.env.DISABLE_DESKTOP_NOTIFICATIONS === '1') return;
  if (process.platform !== 'linux') return;
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY && !process.env.DBUS_SESSION_BUS_ADDRESS) return;
  try {
    const child = spawn(
      'notify-send',
      [
        '--app-name=Doc M3U IPTV',
        '--urgency',
        urgency,
        String(title || 'Doc M3U IPTV').slice(0, 120),
        String(body || '').slice(0, 260)
      ],
      { stdio: 'ignore', detached: true }
    );
    child.on('error', () => {});
    child.unref();
  } catch {
    // Ignore if notify-send is unavailable
  }
}
