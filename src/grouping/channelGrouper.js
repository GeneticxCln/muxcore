import crypto from 'node:crypto';

function cleanWhitespace(str) {
  return String(str || '').replace(/\s+/g, ' ').trim();
}

/**
 * Opt-in fuzzy normalization (ONLY used when GROUPING_MODE=fuzzy-name).
 * Strips trailing quality/backup tags while preserving the original rawName on the source row.
 */
export function fuzzyNormalizeChannelName(name) {
  let s = cleanWhitespace(name).toLowerCase();
  // Strip bracketed/parenthesized quality or backup markers like (HD), [FHD], [Backup 2]
  s = s.replace(/\s*[\[(]\s*(hd|fhd|uhd|4k|sd|hevc|h\.?265|h\.?264|backup\s*\d*|mirror\s*\d*)\s*[\])]/gi, '');
  // Strip trailing standalone quality tokens like " HD", " FHD", " 4K"
  s = s.replace(/\s+(hd|fhd|uhd|4k|sd|hevc)\b$/gi, '');
  return cleanWhitespace(s);
}

/**
 * Computes a stable canonical grouping key and deterministic Stremio channel ID.
 * Modes:
 *   - 'tvg-id' (default, conservative):
 *       Group by normalized non-empty rawTvgId; otherwise exact case/whitespace-normalized rawName.
 *       Does NOT strip HD/FHD/4K so distinct feeds are never merged accidentally.
 *   - 'none':
 *       Strict 1:1 — each unique URL forms its own channel.
 *   - 'fuzzy-name' (opt-in):
 *       Group by rawTvgId if present, else fuzzy-normalized channel name.
 */
export function computeChannelIdentity(entry, { groupingMode = 'tvg-id', idPrefix = 'docsrc_' } = {}) {
  const rawName = cleanWhitespace(entry.rawName) || 'Untitled Channel';
  const rawTvgId = cleanWhitespace(entry.rawTvgId);
  const rawGroup = cleanWhitespace(entry.rawGroup) || 'General';

  let canonicalKey;
  let displayName = rawName;

  if (groupingMode === 'none') {
    canonicalKey = `url:${entry.url}`;
  } else if (groupingMode === 'fuzzy-name') {
    if (rawTvgId) {
      canonicalKey = `tvg:${rawTvgId.toLowerCase()}`;
    } else {
      const fuzzy = fuzzyNormalizeChannelName(rawName);
      canonicalKey = `fuzzy:${fuzzy || rawName.toLowerCase()}`;
    }
  } else {
    // Default conservative mode: 'tvg-id'
    if (rawTvgId) {
      canonicalKey = `tvg:${rawTvgId.toLowerCase()}`;
    } else {
      canonicalKey = `exact:${rawName.toLowerCase()}`;
    }
  }

  const hash = crypto.createHash('sha256').update(canonicalKey).digest('hex').slice(0, 12);
  const channelId = `${idPrefix}${hash}`;

  return {
    channelId,
    canonicalKey,
    displayName,
    groupName: rawGroup,
    logoUrl: cleanWhitespace(entry.rawLogo) || null
  };
}

/**
 * Enriches parsed entries with stable channel identities while preserving every raw source field.
 */
export function groupParsedEntries(entries, options = {}) {
  return entries.map((entry) => {
    const identity = computeChannelIdentity(entry, options);
    return {
      ...entry,
      ...identity
    };
  });
}
