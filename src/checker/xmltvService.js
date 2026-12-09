import zlib from 'node:zlib';
import { safeHttpRequest } from '../security/ssrf.js';

const MAX_XMLTV_BYTES = 40 * 1024 * 1024; // 40 MB uncompressed cap

export function normalizeEpgKey(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/^[a-z]{2,3}\s*[:|]\s*/i, '')
    .replace(/\b(4k|uhd|fhd|hd|sd|hevc|h265|vip|backup|raw|low)\b/gi, ' ')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}

function stripCdata(str) {
  return String(str || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

function decodeXmlEntities(str) {
  const safeCodePoint = (cp) => (Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '');
  return stripCdata(str)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => safeCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => safeCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&')
    .trim();
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Parses standard XMLTV timestamps: YYYYMMDDHHmmss [±HHMM]
 */
export function parseXmltvTimestamp(raw) {
  const m = String(raw || '').trim().match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\s*([+-]\d{2})(\d{2}))?/);
  if (!m) return null;
  const [, yr, mo, da, hr, mi, sc, tzH, tzM] = m;
  const utc = Date.UTC(Number(yr), Number(mo) - 1, Number(da), Number(hr), Number(mi), Number(sc));
  if (!tzH) return utc;
  const sign = tzH.startsWith('-') ? -1 : 1;
  const offsetMin = sign * (Math.abs(Number(tzH)) * 60 + Number(tzM || 0));
  return utc - offsetMin * 60 * 1000;
}

function formatXmltvTimestamp(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())} +0000`
  );
}

/**
 * Lightweight, zero-dependency XMLTV parser supporting both <channel> and <programme>.
 * Retains programs overlapping [now - 6h, now + 48h] to keep SQLite fast and lean.
 */
export function parseXmltvText(xmlText, { nowMs = Date.now(), windowHoursBack = 6, windowHoursAhead = 48 } = {}) {
  const minMs = nowMs - windowHoursBack * 3600 * 1000;
  const maxMs = nowMs + windowHoursAhead * 3600 * 1000;

  // Map raw channel id -> display name (supports both single and double quotes)
  const channelNames = new Map();
  const chRe = /<channel\b[^>]*\bid=["']([^"']+)["'][^>]*>([\s\S]*?)<\/channel>/gi;
  let chMatch;
  while ((chMatch = chRe.exec(xmlText)) !== null) {
    const chId = decodeXmlEntities(chMatch[1]);
    const nameM = chMatch[2].match(/<display-name\b[^>]*>([\s\S]*?)<\/display-name>/i);
    const disp = nameM ? decodeXmlEntities(nameM[1]) : chId;
    channelNames.set(chId, disp);
  }

  const programs = [];
  const progRe = /<programme\b([^>]*)>([\s\S]*?)<\/programme>/gi;
  let m;
  while ((m = progRe.exec(xmlText)) !== null) {
    const attrs = m[1];
    const body = m[2];
    const startM = attrs.match(/\bstart=["']([^"']+)["']/i);
    const stopM = attrs.match(/\bstop=["']([^"']+)["']/i);
    const chM = attrs.match(/\bchannel=["']([^"']+)["']/i);
    if (!startM || !stopM || !chM) continue;

    const startMs = parseXmltvTimestamp(startM[1]);
    const endMs = parseXmltvTimestamp(stopM[1]);
    if (!startMs || !endMs || endMs <= startMs) continue;
    if (endMs < minMs || startMs > maxMs) continue;

    const titleM = body.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    if (!titleM) continue;
    const descM = body.match(/<desc\b[^>]*>([\s\S]*?)<\/desc>/i);
    const catM = body.match(/<category\b[^>]*>([\s\S]*?)<\/category>/i);

    const rawChannelId = decodeXmlEntities(chM[1]);
    const channelName = channelNames.get(rawChannelId) || rawChannelId;
    const keysToIndex = new Set([normalizeEpgKey(rawChannelId), normalizeEpgKey(channelName)].filter(Boolean));
    if (keysToIndex.size === 0) continue;

    for (const channelKey of keysToIndex) {
      programs.push({
        channelKey,
        channelName,
        title: decodeXmlEntities(titleM[1]).slice(0, 200),
        description: descM ? decodeXmlEntities(descM[1]).slice(0, 500) : null,
        category: catM ? decodeXmlEntities(catM[1]).slice(0, 80) : null,
        startMs,
        endMs
      });
    }

    if (programs.length >= 150000) break;
  }

  return programs;
}

export class XmltvService {
  constructor({ repo, config, logActivity = null }) {
    this.repo = repo;
    this.config = config;
    this.logActivity = logActivity;
    this.refreshing = false;
    this._timer = null;
  }

  startScheduler(intervalHours = 12) {
    this.stopScheduler();
    const hours = Math.max(1, Number(intervalHours) || 12);
    this._timer = setInterval(() => {
      if (this.repo.listXmltvSources().some((s) => s.enabled)) {
        this.refreshAll().catch(() => {});
      }
    }, hours * 3600 * 1000);
    this._timer.unref?.();
  }

  stopScheduler() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  async fetchSource(source) {
    const res = await safeHttpRequest(
      source.url,
      {
        method: 'GET',
        headers: { 'User-Agent': this.config.defaultUserAgent, Accept: '*/*' },
        timeoutMs: 30000
      },
      {
        allowPrivateHosts: this.config.allowPrivateHosts,
        trustedPrivateCidrs: this.config.trustedPrivateCidrs,
        maxRedirects: this.config.maxRedirects
      }
    );

    if (res.statusCode < 200 || res.statusCode >= 300) {
      res.body.on('error', () => {});
      res.body.destroy();
      throw new Error(`HTTP ${res.statusCode}`);
    }

    const chunks = [];
    let total = 0;
    let bodyTimedOut = false;
    const bodyTimer = setTimeout(() => {
      bodyTimedOut = true;
      res.body.on('error', () => {});
      res.body.destroy();
    }, 30_000);
    try {
      for await (const c of res.body) {
        const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
        total += buf.length;
        if (total > MAX_XMLTV_BYTES) {
          res.body.on('error', () => {});
          res.body.destroy();
          throw new Error('XMLTV feed exceeds 40 MB limit');
        }
        chunks.push(buf);
      }
      if (bodyTimedOut) throw new Error('XMLTV download timed out after 30s');
    } finally {
      clearTimeout(bodyTimer);
    }

    const rawBuf = Buffer.concat(chunks, total);
    const isGzip = rawBuf.length >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b;
    const xmlBuf = isGzip ? zlib.gunzipSync(rawBuf, { maxOutputLength: MAX_XMLTV_BYTES }) : rawBuf;
    return parseXmltvText(xmlBuf.toString('utf8'));
  }

  async refreshAll() {
    if (this.refreshing) return { alreadyRunning: true };
    this.refreshing = true;
    const sources = this.repo.listXmltvSources().filter((s) => s.enabled);
    const results = [];
    try {
      for (const src of sources) {
        try {
          const programs = await this.fetchSource(src);
          const count = this.repo.replaceXmltvPrograms(src.id, programs);
          results.push({ id: src.id, name: src.name, ok: true, count });
          this.logActivity?.(`XMLTV "${src.name}": imported ${count} programs`, 'ok');
        } catch (err) {
          this.repo.replaceXmltvPrograms(src.id, [], { error: err.message });
          results.push({ id: src.id, name: src.name, ok: false, error: err.message });
          this.logActivity?.(`XMLTV "${src.name}" failed: ${err.message}`, 'warn');
        }
      }
    } finally {
      this.refreshing = false;
    }
    return { ok: true, results };
  }

  /**
   * Look up Now & Next for a channel from local SQLite XMLTV programs.
   */
  getNowNextForChannel(channel, sources = []) {
    const keys = [
      normalizeEpgKey(channel?.epg_tvg_id || channel?.epgTvgId),
      normalizeEpgKey(channel?.display_name || channel?.name),
      ...sources.map((s) => normalizeEpgKey(s.raw_tvg_id || s.rawTvgId)),
      ...sources.map((s) => normalizeEpgKey(s.raw_name || s.rawName))
    ].filter(Boolean);
    if (keys.length === 0) return null;

    const nowMs = Date.now();
    const progs = this.repo.queryEpgForKeys(keys, { fromMs: nowMs - 1800000, toMs: nowMs + 12 * 3600000 });
    if (progs.length === 0) return null;

    const nowProg = progs.find((p) => p.start_ms <= nowMs && p.end_ms > nowMs) || null;
    const nextProg = progs.find((p) => p.start_ms >= (nowProg ? nowProg.end_ms : nowMs)) || null;
    if (!nowProg && !nextProg) return null;

    const fmt = (p) =>
      p
        ? {
            title: p.title,
            description: p.description || '',
            category: p.category || '',
            start: new Date(p.start_ms).toISOString(),
            end: new Date(p.end_ms).toISOString(),
            startMs: p.start_ms,
            endMs: p.end_ms
          }
        : null;

    return { source: 'xmltv', now: fmt(nowProg), next: fmt(nextProg) };
  }

  /**
   * Builds a unified XMLTV XML document for `/xmltv.php` matched against active Live TV channels.
   */
  buildXmltvDocument() {
    const channels = this.repo.listActiveChannelsForEpg();
    const channelKeysById = new Map();
    const allKeys = new Set();

    for (const ch of channels) {
      const keys = [
        normalizeEpgKey(ch.epgTvgId),
        normalizeEpgKey(ch.name),
        ...(ch.rawTvgIds || []).map((k) => normalizeEpgKey(k)),
        ...(ch.rawNames || []).map((k) => normalizeEpgKey(k))
      ].filter(Boolean);
      const uniqueKeys = [...new Set(keys)];
      channelKeysById.set(ch.id, uniqueKeys);
      for (const k of uniqueKeys) allKeys.add(k);
    }

    const nowMs = Date.now();
    const rows =
      allKeys.size > 0
        ? this.repo.queryEpgForKeys([...allKeys], {
            fromMs: nowMs - 3600000,
            toMs: nowMs + 36 * 3600000,
            limit: 40000
          })
        : [];

    const byKey = new Map();
    for (const r of rows) {
      if (!byKey.has(r.channel_key)) byKey.set(r.channel_key, []);
      byKey.get(r.channel_key).push(r);
    }

    const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<tv generator-info-name="Doc M3U IPTV">'];
    const progLines = [];

    for (const ch of channels) {
      const keys = channelKeysById.get(ch.id) || [];
      lines.push(`  <channel id="${escapeXml(ch.id)}">`);
      lines.push(`    <display-name>${escapeXml(ch.name)}</display-name>`);
      if (ch.logo) lines.push(`    <icon src="${escapeXml(ch.logo)}" />`);
      lines.push(`  </channel>`);

      let matched = [];
      for (const k of keys) {
        if (byKey.has(k)) {
          matched = byKey.get(k);
          break;
        }
      }
      for (const p of matched.slice(0, 60)) {
        progLines.push(
          `  <programme start="${formatXmltvTimestamp(p.start_ms)}" stop="${formatXmltvTimestamp(p.end_ms)}" channel="${escapeXml(ch.id)}">` +
            `<title>${escapeXml(p.title)}</title>` +
            (p.description ? `<desc>${escapeXml(p.description)}</desc>` : '') +
            `</programme>`
        );
      }
    }

    lines.push(...progLines, '</tv>');
    return lines.join('\n') + '\n';
  }
}
