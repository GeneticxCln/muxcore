import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { classifyM3uDocument, parseIptvM3u } from '../src/parsers/m3uParser.js';
import { parseTextContent, parseCsvContent } from '../src/parsers/textParser.js';
import { loadDocDirectory, deduplicateEntries, decodeTextBuffer } from '../src/parsers/index.js';

function createMinimalDocx(outputPath) {
  // Build a valid minimal .docx containing one embedded hyperlink and one plain-text pipe line
  const script = `
import zipfile, sys
out = sys.argv[1]
content_types = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>'''
rels = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>'''
doc_rels = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdLink1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://docx.example/live/hyper.m3u8" TargetMode="External"/>
</Relationships>'''
doc_xml = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p><w:hyperlink r:id="rIdLink1"><w:r><w:t>Docx Hyper Channel</w:t></w:r></w:hyperlink></w:p>
    <w:p><w:r><w:t>Sports | Docx Text Channel | https://docx.example/live/plain.ts</w:t></w:r></w:p>
  </w:body>
</w:document>'''
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    z.writestr('[Content_Types].xml', content_types)
    z.writestr('_rels/.rels', rels)
    z.writestr('word/_rels/document.xml.rels', doc_rels)
    z.writestr('word/document.xml', doc_xml)
`;
  execFileSync('python3', ['-c', script, outputPath]);
}

describe('M3U classification and multi-format doc/ parsers', () => {
  it('explicitly distinguishes IPTV M3U, HLS master, HLS media, empty M3U, and non-M3U', () => {
    const iptv = `#EXTM3U
#EXTINF:-1 tvg-id="bbc1.uk" group-title="UK",BBC One
https://provider.example/live/bbc1.ts
#EXTINF:-1 tvg-id="bbc2.uk" group-title="UK",BBC Two
https://provider.example/live/bbc2.ts`;
    assert.equal(classifyM3uDocument(iptv).format, 'iptv_m3u');

    const hlsMaster = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720
variant_720p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080
variant_1080p.m3u8`;
    const masterClass = classifyM3uDocument(hlsMaster);
    assert.equal(masterClass.format, 'hls_master');
    assert.equal(masterClass.variants.length, 2);

    const hlsMedia = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:6
#EXT-X-MEDIA-SEQUENCE:100
#EXTINF:6.0,
seg100.ts
#EXTINF:6.0,
seg101.ts`;
    const mediaClass = classifyM3uDocument(hlsMedia);
    assert.equal(mediaClass.format, 'hls_media');
    assert.equal(mediaClass.segments.length, 2);

    assert.equal(classifyM3uDocument('#EXTM3U\n').format, 'empty_m3u');
    assert.equal(classifyM3uDocument('<html><body>404</body></html>').format, 'not_m3u');
  });

  it('parses IPTV M3U preserving raw metadata, #EXTVLCOPT, #EXTHTTP, and Kodi pipe headers', () => {
    const m3u = `#EXTM3U
#EXTINF:-1 tvg-id="news.1" tvg-name="News One" tvg-logo="https://img.example/n1.png" group-title="News",News One, Live HD
#EXTVLCOPT:http-user-agent=MyPlayer/2.0
#EXTVLCOPT:http-referrer=https://ref.example/
https://cdn.example/news1.m3u8
#EXTINF:-1 group-title="Sports",Sports Feed
https://cdn.example/sports.ts|User-Agent=KodiUA&Referer=https://sports.example`;

    const entries = parseIptvM3u(m3u, { sourceFile: 'sample.m3u' });
    assert.equal(entries.length, 2);
    assert.equal(entries[0].rawName, 'News One, Live HD');
    assert.equal(entries[0].rawTvgId, 'news.1');
    assert.equal(entries[0].rawGroup, 'News');
    assert.equal(entries[0].rawLogo, 'https://img.example/n1.png');
    assert.deepEqual(entries[0].headers, {
      'User-Agent': 'MyPlayer/2.0',
      Referer: 'https://ref.example/'
    });

    assert.equal(entries[1].url, 'https://cdn.example/sports.ts');
    assert.deepEqual(entries[1].headers, {
      'User-Agent': 'KodiUA',
      Referer: 'https://sports.example'
    });
  });

  it('parses .txt, .csv, and .docx files in a doc/ directory and deduplicates URLs cleanly', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'm3u-doc-test-'));
    try {
      await fs.writeFile(path.join(tmpDir, 'README.md'), 'https://ignored-readme.example/live.m3u8');
      await fs.writeFile(
        path.join(tmpDir, 'links.txt'),
        [
          '# comment',
          'News | Alpha News | https://a.example/alpha.m3u8',
          'Beta TV | https://a.example/beta.ts',
          'https://a.example/gamma_stream.m3u8'
        ].join('\n')
      );
      await fs.writeFile(
        path.join(tmpDir, 'more.csv'),
        [
          'name,url,group,logo,tvg_id,user_agent',
          '"Alpha News HD",https://a.example/alpha.m3u8,News,https://img.example/a.png,alpha.id,CsvUA/1.0',
          '"CSV Only",https://a.example/csvonly.m3u8,Movies,,,'
        ].join('\n')
      );
      createMinimalDocx(path.join(tmpDir, 'channels.docx'));

      const result = await loadDocDirectory(tmpDir);
      assert.equal(result.snapshotComplete, true);
      assert.equal(result.fileErrors.length, 0);
      assert.equal(result.filesParsed.length, 3); // README.md ignored!

      // alpha.m3u8 appeared in both links.txt and more.csv -> deduplicated & enriched
      const urls = result.entries.map((e) => e.url);
      assert.equal(urls.includes('https://ignored-readme.example/live.m3u8'), false);
      assert.equal(result.entries.length, 6);

      const alpha = result.entries.find((e) => e.url === 'https://a.example/alpha.m3u8');
      assert.equal(alpha.rawTvgId, 'alpha.id');
      assert.equal(alpha.rawLogo, 'https://img.example/a.png');
      assert.deepEqual(alpha.headers, { 'User-Agent': 'CsvUA/1.0' });

      const docxHyper = result.entries.find((e) => e.url === 'https://docx.example/live/hyper.m3u8');
      assert.equal(docxHyper.rawName, 'Docx Hyper Channel');

      const docxPlain = result.entries.find((e) => e.url === 'https://docx.example/live/plain.ts');
      assert.equal(docxPlain.rawName, 'Docx Text Channel');
      assert.equal(docxPlain.rawGroup, 'Sports');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('ingests UTF-16 encoded .txt and .m3u files instead of silently skipping them', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'm3u-utf16-test-'));
    try {
      const txtBody = Buffer.from(
        [
          'News | UTF16 Channel | https://u16.example/live.ts',
          'Sporter | UTF16 Pipe Channel | https://u16.example/other.m3u8'
        ].join('\r\n'),
        'utf16le'
      );
      await fs.writeFile(
        path.join(tmpDir, 'windows-export.txt'),
        Buffer.concat([Buffer.from([0xff, 0xfe]), txtBody])
      );

      const m3uBody = Buffer.from(
        [
          '#EXTM3U',
          '#EXTINF:-1 tvg-id="u16.tv" group-title="News",UTF16 M3U Channel',
          'https://u16.example/m3u.ts'
        ].join('\r\n'),
        'utf16le'
      );
      await fs.writeFile(
        path.join(tmpDir, 'windows-export.m3u'),
        Buffer.concat([Buffer.from([0xff, 0xfe]), m3uBody])
      );

      const result = await loadDocDirectory(tmpDir);
      assert.equal(result.snapshotComplete, true);
      assert.equal(result.fileErrors.length, 0);

      const txtEntry = result.entries.find((e) => e.url === 'https://u16.example/live.ts');
      assert.ok(txtEntry, 'UTF-16 .txt channel should be ingested');
      assert.equal(txtEntry.rawName, 'UTF16 Channel');
      assert.equal(txtEntry.rawGroup, 'News');

      const pipeEntry = result.entries.find((e) => e.url === 'https://u16.example/other.m3u8');
      assert.ok(pipeEntry, 'UTF-16 pipe-delimited channel should be ingested');
      assert.equal(pipeEntry.rawName, 'UTF16 Pipe Channel');

      const m3uEntry = result.entries.find((e) => e.url === 'https://u16.example/m3u.ts');
      assert.ok(m3uEntry, 'UTF-16 .m3u channel should be ingested');
      assert.equal(m3uEntry.rawName, 'UTF16 M3U Channel');
      assert.equal(m3uEntry.rawTvgId, 'u16.tv');

      // UTF-16BE with BOM must decode as well
      const beBody = Buffer.from('https://u16.example/be.ts', 'utf16le');
      const be = Buffer.alloc(2 + beBody.length);
      be[0] = 0xfe;
      be[1] = 0xff;
      for (let i = 0; i < beBody.length; i += 2) {
        be[2 + i] = beBody[i + 1];
        be[3 + i] = beBody[i];
      }
      assert.equal(decodeTextBuffer(be), 'https://u16.example/be.ts');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('marks snapshotComplete=false if doc/ directory does not exist', async () => {
    const res = await loadDocDirectory('/nonexistent/path/for/doc/test');
    assert.equal(res.snapshotComplete, false);
    assert.equal(res.entries.length, 0);
  });

  it('handles parseTextContent and parseCsvContent edge cases cleanly', () => {
    const txt = parseTextContent('- [My Channel](https://md.example/ch.m3u8)\nnot a url');
    assert.equal(txt.length, 1);
    assert.equal(txt[0].rawName, 'My Channel');

    const csv = parseCsvContent('https://noheader.example/1.ts');
    assert.equal(csv.length, 1);
    assert.equal(deduplicateEntries([...txt, ...txt]).length, 1);
  });
});
