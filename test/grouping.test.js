import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeChannelIdentity, groupParsedEntries } from '../src/grouping/channelGrouper.js';

describe('Configurable channel grouping & stable IDs', () => {
  it('default tvg-id mode does NOT accidentally merge distinct channels like Channel 4 and Channel 4 HD', () => {
    const ch4 = computeChannelIdentity(
      { url: 'https://a.example/ch4.m3u8', rawName: 'Channel 4', rawGroup: 'UK', rawTvgId: null },
      { groupingMode: 'tvg-id' }
    );
    const ch4Hd = computeChannelIdentity(
      { url: 'https://a.example/ch4hd.m3u8', rawName: 'Channel 4 HD', rawGroup: 'UK', rawTvgId: null },
      { groupingMode: 'tvg-id' }
    );
    assert.notEqual(ch4.channelId, ch4Hd.channelId);
  });

  it('default tvg-id mode groups sources sharing the same tvg-id while preserving each rawName', () => {
    const entries = [
      { url: 'https://a.example/1.m3u8', rawName: 'BBC One SD', rawGroup: 'UK', rawTvgId: 'BBC1.uk' },
      { url: 'https://b.example/2.m3u8', rawName: 'BBC One FHD', rawGroup: 'UK', rawTvgId: 'bbc1.uk' }
    ];
    const grouped = groupParsedEntries(entries, { groupingMode: 'tvg-id' });
    assert.equal(grouped[0].channelId, grouped[1].channelId);
    assert.equal(grouped[0].rawName, 'BBC One SD');
    assert.equal(grouped[1].rawName, 'BBC One FHD');
  });

  it('generates identical stable IDs regardless of input file order', () => {
    const a = { url: 'https://a.example/a.m3u8', rawName: 'EuroNews', rawTvgId: 'euronews.eu' };
    const b = { url: 'https://b.example/b.m3u8', rawName: 'France 24', rawTvgId: 'f24.fr' };

    const order1 = groupParsedEntries([a, b], { groupingMode: 'tvg-id' });
    const order2 = groupParsedEntries([b, a], { groupingMode: 'tvg-id' });

    assert.equal(order1[0].channelId, order2[1].channelId);
    assert.equal(order1[1].channelId, order2[0].channelId);
  });

  it('supports none (1:1) and opt-in fuzzy-name grouping modes', () => {
    const entries = [
      { url: 'https://a.example/1.m3u8', rawName: 'Sports One', rawTvgId: null },
      { url: 'https://b.example/2.m3u8', rawName: 'Sports One (HD)', rawTvgId: null }
    ];

    const noneGrouped = groupParsedEntries(entries, { groupingMode: 'none' });
    assert.notEqual(noneGrouped[0].channelId, noneGrouped[1].channelId);

    const fuzzyGrouped = groupParsedEntries(entries, { groupingMode: 'fuzzy-name' });
    assert.equal(fuzzyGrouped[0].channelId, fuzzyGrouped[1].channelId);
    // Original raw names are still preserved!
    assert.equal(fuzzyGrouped[0].rawName, 'Sports One');
    assert.equal(fuzzyGrouped[1].rawName, 'Sports One (HD)');
  });
});
