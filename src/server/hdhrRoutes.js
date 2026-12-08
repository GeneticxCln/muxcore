import crypto from 'node:crypto';
import express from 'express';
import { isLoopbackAddress } from '../security/controlAuth.js';
import { resolveRelayBaseUrl } from './streamRelay.js';

function stableDeviceId(addonId) {
  return crypto.createHash('sha1').update(String(addonId || 'doc-iptv')).digest('hex').slice(0, 8).toUpperCase();
}

/**
 * Dispatcharr-style HDHomeRun tuner emulation so Plex, Jellyfin, and Emby
 * can auto-discover verified Live TV channels natively for Live TV & DVR.
 */
export function createHdhrRouter({ repo, config, relaySigner = null }) {
  const router = express.Router();
  const deviceId = stableDeviceId(config.addonId);

  // Restrict HDHomeRun discovery/lineup strictly to loopback (never use outbound allowPrivateHosts for inbound auth)
  router.use(['/discover.json', '/lineup_status.json', '/lineup.json', '/lineup.post'], (req, res, next) => {
    const remote = req.socket?.remoteAddress || '';
    if (isLoopbackAddress(remote)) {
      next();
      return;
    }
    res.status(403).json({ error: 'HDHomeRun tuner is restricted to localhost' });
  });

  router.get('/discover.json', (req, res) => {
    const base = resolveRelayBaseUrl(req, config);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      FriendlyName: config.addonName || 'Doc M3U IPTV',
      Manufacturer: 'Silicondust',
      ModelNumber: 'HDHR4-2US',
      FirmwareName: 'hdhomerun4_atsc',
      TunerCount: Math.max(1, Number(config.relayMaxConcurrent) || 8),
      FirmwareVersion: String(config.addonVersion || '2.2.1'),
      DeviceID: deviceId,
      DeviceAuth: 'doc-iptv-local',
      BaseURL: base,
      LineupURL: `${base}/lineup.json`
    });
  });

  router.get('/lineup_status.json', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ScanInProgress: 0,
      ScanPossible: 1,
      Source: 'Cable',
      SourceList: ['Cable']
    });
  });

  router.get('/lineup.json', (req, res) => {
    const base = resolveRelayBaseUrl(req, config);
    const pass = encodeURIComponent(config.adminToken || 'local');
    const items = [];
    for (let page = 1; page <= 25; page += 1) {
      const result = repo.queryChannelsPaginated({ page, pageSize: 100, includeHidden: false });
      const batch = result.items || [];
      items.push(...batch);
      if (batch.length < 100) break;
    }

    const lineup = items
      .map((ch) => ({ ch, bestId: ch.bestSourceId || ch.streams?.[0]?.id || null }))
      .filter((x) => x.bestId)
      .map(({ ch, bestId }, idx) => {
        let url;
        if (config.enableStreamRelay && relaySigner) {
          const token = relaySigner.sign({ k: 'tv', id: bestId });
          url = `${base}/play/${token}`;
        } else {
          url = `${base}/live/local/${pass}/${bestId}.ts`;
        }
        return {
          GuideNumber: String(idx + 1),
          GuideName: ch.name,
          HD: /2160|1080|720|4k/i.test(String(ch.bestResolution || '')) ? 1 : 0,
          Favorite: ch.isFavorite ? 1 : 0,
          URL: url
        };
      });

    res.setHeader('Cache-Control', 'no-store');
    res.json(lineup);
  });

  router.post('/lineup.post', (_req, res) => {
    res.status(200).json({ ok: true });
  });

  return router;
}
