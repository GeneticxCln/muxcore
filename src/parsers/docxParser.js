import mammoth from 'mammoth';
import { deriveFallbackNameFromUrl } from './m3uParser.js';
import { parseTextContent } from './textParser.js';

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function stripTags(html) {
  return decodeHtmlEntities(String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

/**
 * Extracts links from a .docx Word document:
 *   1. Embedded <a href="https://..."> hyperlinks (preserving anchor text as rawName).
 *   2. Plain text URLs / pipe-formatted lines / embedded #EXTM3U blocks.
 */
export async function parseDocxFile(filePath, { sourceFile = null } = {}) {
  const [htmlResult, textResult] = await Promise.all([
    mammoth.convertToHtml({ path: filePath }),
    mammoth.extractRawText({ path: filePath })
  ]);

  const entries = [];
  const seenUrls = new Set();

  // 1. Extract embedded Word hyperlinks from converted HTML
  const anchorRegex = /<a\s+[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = anchorRegex.exec(htmlResult.value || '')) !== null) {
    const url = decodeHtmlEntities(match[1]).trim();
    if (!/^https?:\/\//i.test(url)) continue;
    const anchorText = stripTags(match[2]);
    const isAnchorJustUrl = /^https?:\/\//i.test(anchorText);
    seenUrls.add(url);
    entries.push({
      url,
      sourceFile,
      rawName: !anchorText || isAnchorJustUrl ? deriveFallbackNameFromUrl(url, entries.length + 1) : anchorText,
      rawGroup: null,
      rawTvgId: null,
      rawTvgName: null,
      rawLogo: null,
      headers: null
    });
  }

  // 2. Extract any plain-text links / M3U entries from raw text not already captured
  const textEntries = parseTextContent(textResult.value || '', { sourceFile });
  for (const item of textEntries) {
    if (!seenUrls.has(item.url)) {
      seenUrls.add(item.url);
      entries.push(item);
    }
  }

  return entries;
}
