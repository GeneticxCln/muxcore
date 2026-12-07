import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { openDatabase, recoverInterruptedScans } from '../src/db/database.js';
import { AddonRepository } from '../src/db/repository.js';

function makeTestRepo(envOverrides = {}) {
  const config = loadConfig({ DB_PATH: ':memory:', ...envOverrides });
  const db = openDatabase(':memory:');
  const repo = new AddonRepository(db, config);
  return { db, repo, config };
}

function makeSampleEntries(count, originType = 'local_doc', parentSourceId = null) {
  return Array.from({ length: count }, (_, i) => ({
    channelId: `docsrc_ch_${String(i + 1).padStart(3, '0')}`,
    canonicalKey: `ch_${i + 1}`,
    displayName: `Channel ${i + 1}`,
    groupName: i % 2 === 0 ? 'News' : 'Sports',
    logoUrl: `https://logos.example/${i + 1}.png`,
    url: `https://stream.example/live/${originType}_${i + 1}.m3u8`,
    originType,
    parentSourceId,
    sourceFile: originType === 'local_doc' ? 'doc/test.m3u' : 'remote',
    rawName: `Channel ${i + 1} HD`,
    rawGroup: i % 2 === 0 ? 'News' : 'Sports',
    rawTvgId: `ch${i + 1}.tv`,
    rawTvgName: `Channel ${i + 1}`,
    rawLogo: `https://logos.example/${i + 1}.png`,
    headers: { 'User-Agent': 'CustomUA/1.0' }
  }));
}

describe('SQLite repository, two-phase scan commits & crash recovery', () => {
  it('enforces UNIQUE(scan_id, source_id), recovers interrupted scans without deactivating sources, and retains diagnostics', () => {
    const { db, repo } = makeTestRepo();
    const saved = repo.upsertChannelsAndSourcesBatch(makeSampleEntries(3));

    // Scan 1 succeeds and activates all 3
    const t0 = '2026-12-07T10:00:00.000Z';
    const scan1 = repo.createScan({ trigger: 'startup', totalUrls: 3, startedAt: t0 });
    repo.recordScanResultsBatch(
      scan1,
      saved.map((s) => ({
        sourceId: s.sourceId,
        stage: 'playable',
        sourceType: 'hls',
        latencyMs: 120,
        resolution: '1080p',
        checkedAt: t0
      }))
    );
    const res1 = repo.finalizeScan(scan1, {
      nowIso: t0,
      docSnapshotComplete: true,
      seenLocalSourceIds: saved.map((s) => s.sourceId)
    });
    assert.equal(res1.status, 'committed');
    assert.equal(repo.getSummaryCounts().active_sources, 3);

    // Scan 2 crashes mid-run after writing dead results (including duplicate observation)
    const t1 = '2026-12-07T11:00:00.000Z';
    const scan2 = repo.createScan({ trigger: 'scheduled', totalUrls: 3, startedAt: t1 });
    repo.recordScanResultsBatch(
      scan2,
      [
        { sourceId: saved[0].sourceId, stage: 'dead', sourceType: 'unknown', error: 'timeout', checkedAt: t1 },
        { sourceId: saved[0].sourceId, stage: 'dead', sourceType: 'unknown', error: 'timeout-2', checkedAt: t1 }
      ],
      { promotePassing: true }
    );

    // UNIQUE(scan_id, source_id) ensures only 1 staged row exists for source 0
    const stagedCount = db.prepare(`SELECT COUNT(*) AS c FROM scan_results WHERE scan_id = ?`).get(scan2).c;
    assert.equal(stagedCount, 1);

    // Simulate process restart crash recovery
    const recovered = recoverInterruptedScans(db, '2026-12-07T11:05:00.000Z');
    assert.equal(recovered, 1);

    const scan2Row = db.prepare(`SELECT status FROM scans WHERE id = ?`).get(scan2);
    assert.equal(scan2Row.status, 'interrupted');

    // Diagnostic scan_results are retained, and active sources remain untouched!
    assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM scan_results WHERE scan_id = ?`).get(scan2).c, 1);
    assert.equal(repo.getSummaryCounts().active_sources, 3);

    // Attempting to finalize an interrupted scan is a safe no-op
    const retryFinalize = repo.finalizeScan(scan2, { docSnapshotComplete: true });
    assert.equal(retryFinalize.alreadyFinalized, true);
    db.close();
  });

  it('trips circuit breaker on widespread outage and preserves last-known-good catalog', () => {
    const { db, repo } = makeTestRepo({ CIRCUIT_BREAKER_FAILURE_RATIO: '0.75', CIRCUIT_BREAKER_MIN_ACTIVE: '4' });
    const saved = repo.upsertChannelsAndSourcesBatch(makeSampleEntries(5));

    const t0 = '2026-12-07T10:00:00.000Z';
    const s1 = repo.createScan({ trigger: 'startup', totalUrls: 5, startedAt: t0 });
    repo.recordScanResultsBatch(
      s1,
      saved.map((x) => ({ sourceId: x.sourceId, stage: 'playable', sourceType: 'hls', latencyMs: 100, checkedAt: t0 }))
    );
    repo.finalizeScan(s1, { nowIso: t0, docSnapshotComplete: true, seenLocalSourceIds: saved.map((x) => x.sourceId) });
    assert.equal(repo.getSummaryCounts().active_sources, 5);

    // Outage: 4 of 5 fail (80% >= 75%)
    const t1 = '2026-12-07T15:00:00.000Z';
    const s2 = repo.createScan({ trigger: 'scheduled', totalUrls: 5, startedAt: t1 });
    repo.recordScanResultsBatch(
      s2,
      saved.map((x, idx) => ({
        sourceId: x.sourceId,
        stage: idx === 0 ? 'playable' : 'dead',
        sourceType: idx === 0 ? 'hls' : 'unknown',
        error: idx === 0 ? null : 'ECONNREFUSED',
        checkedAt: t1
      })),
      { promotePassing: false }
    );
    const out = repo.finalizeScan(s2, { nowIso: t1, docSnapshotComplete: true, seenLocalSourceIds: saved.map((x) => x.sourceId) });
    assert.equal(out.status, 'degraded_preserved');
    assert.equal(out.circuitTripped, true);
    assert.equal(out.deactivatedCount, 0);
    // All 5 remain active and consecutive_failures was not incremented
    assert.equal(repo.getSummaryCounts().active_sources, 5);
    const fails = db.prepare(`SELECT SUM(consecutive_failures) AS f FROM sources`).get().f;
    assert.equal(fails, 0);

    // Calling finalizeScan again is idempotent
    assert.equal(repo.finalizeScan(s2).alreadyFinalized, true);
    db.close();
  });

  it('enforces grace period and separates present_in_doc from is_active and stage', () => {
    const { db, repo } = makeTestRepo({
      MAX_CONSECUTIVE_FAILS: '2',
      GRACE_WINDOW_MINUTES: '120',
      REMOVED_FROM_DOC_POLICY: 'grace',
      CIRCUIT_BREAKER_MIN_ACTIVE: '10'
    });
    const saved = repo.upsertChannelsAndSourcesBatch(makeSampleEntries(2));
    const allIds = saved.map((s) => s.sourceId);

    const t0 = '2026-12-07T10:00:00.000Z';
    const s1 = repo.createScan({ startedAt: t0, totalUrls: 2 });
    repo.recordScanResultsBatch(
      s1,
      allIds.map((id) => ({ sourceId: id, stage: 'playable', sourceType: 'direct_media', latencyMs: 50, checkedAt: t0 }))
    );
    repo.finalizeScan(s1, { nowIso: t0, docSnapshotComplete: true, seenLocalSourceIds: allIds });

    // Source 0 fails once after 30 mins -> stays active (grace period + failCount=1)
    const t1 = '2026-12-07T10:30:00.000Z';
    const s2 = repo.createScan({ startedAt: t1, totalUrls: 2 });
    repo.recordScanResultsBatch(s2, [
      { sourceId: allIds[0], stage: 'reachable', sourceType: 'direct_media', error: 'stage4_failed', checkedAt: t1 },
      { sourceId: allIds[1], stage: 'playable', sourceType: 'direct_media', latencyMs: 55, checkedAt: t1 }
    ]);
    repo.finalizeScan(s2, { nowIso: t1, docSnapshotComplete: true, seenLocalSourceIds: allIds });
    let src0 = db.prepare(`SELECT * FROM sources WHERE id = ?`).get(allIds[0]);
    assert.equal(src0.is_active, 1);
    assert.equal(src0.consecutive_failures, 1);
    assert.equal(src0.stage, 'reachable');

    // Source 1 disappears from doc/ at t2 (still within grace), Source 0 fails 2nd time after 150 mins -> Source 0 deactivates, Source 1 stays active with present_in_doc=0
    const t2 = '2026-12-07T12:30:00.000Z';
    const s3 = repo.createScan({ startedAt: t2, totalUrls: 1 });
    repo.recordScanResultsBatch(s3, [
      { sourceId: allIds[0], stage: 'dead', sourceType: 'unknown', error: '404', checkedAt: t2 }
    ]);
    repo.finalizeScan(s3, { nowIso: t2, docSnapshotComplete: true, seenLocalSourceIds: [allIds[0]] });

    src0 = db.prepare(`SELECT * FROM sources WHERE id = ?`).get(allIds[0]);
    const src1 = db.prepare(`SELECT * FROM sources WHERE id = ?`).get(allIds[1]);
    assert.equal(src0.is_active, 0);
    assert.equal(src0.consecutive_failures, 2);
    assert.equal(src1.present_in_doc, 0);
    assert.equal(src1.stage, 'playable'); // Disappearing from doc/ did NOT falsely mark it dead!
    assert.equal(src1.is_active, 1);      // Preserved under grace policy!

    // Failed doc snapshot (docSnapshotComplete=false) never marks existing local sources missing
    const t3 = '2026-12-07T13:00:00.000Z';
    const s4 = repo.createScan({ startedAt: t3, totalUrls: 0 });
    repo.finalizeScan(s4, { nowIso: t3, docSnapshotComplete: false, seenLocalSourceIds: [] });
    assert.equal(db.prepare(`SELECT present_in_doc FROM sources WHERE id = ?`).get(allIds[0]).present_in_doc, 1);
    db.close();
  });
});
