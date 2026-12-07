import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  isIpAllowed,
  parseAndValidateUrl,
  resolveAndValidateHost,
  safeHttpRequest,
  closePinnedAgent,
  SsrfError
} from '../src/security/ssrf.js';

describe('SSRF protection & DNS pinning', () => {
  after(async () => {
    await closePinnedAgent();
  });

  it('rejects non-http(s) schemes', () => {
    for (const bad of ['file:///etc/passwd', 'ftp://example.com/a.m3u', 'gopher://127.0.0.1:70', 'rtsp://example.com/live']) {
      assert.throws(() => parseAndValidateUrl(bad), (err) => err instanceof SsrfError && err.code === 'SSRF_BLOCKED_SCHEME');
    }
    assert.equal(parseAndValidateUrl('https://example.com/stream.m3u8').protocol, 'https:');
  });

  it('blocks loopback, private, link-local, CGNAT, cloud metadata, and IPv4-mapped IPv6 by default', () => {
    const blocked = [
      '127.0.0.1',
      '127.255.255.254',
      '10.0.0.1',
      '172.16.5.10',
      '192.168.1.50',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      'fe80::1',
      'fc00::1',
      'fd00:ec2::254',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:192.168.1.1',
      '64:ff9b::127.0.0.1'
    ];
    for (const ip of blocked) {
      const res = isIpAllowed(ip);
      assert.equal(res.allowed, false, `Expected ${ip} to be blocked`);
    }

    assert.equal(isIpAllowed('93.184.216.34').allowed, true);
    assert.equal(isIpAllowed('2606:2800:220:1:248:1893:25c8:1946').allowed, true);
  });

  it('supports explicit trustedPrivateCidrs while still blocking metadata IPs', () => {
    const opts = { trustedPrivateCidrs: ['192.168.10.0/24'] };
    assert.equal(isIpAllowed('192.168.10.42', opts).allowed, true);
    assert.equal(isIpAllowed('192.168.11.42', opts).allowed, false);
    assert.equal(isIpAllowed('169.254.169.254', opts).allowed, false);
    assert.equal(isIpAllowed('169.254.169.254', { allowPrivateHosts: true }).allowed, false);
  });

  it('blocks IPv4-compatible/translated IPv6 bypasses and keeps metadata blocked under trusted CIDRs', () => {
    // Deprecated IPv4-compatible form must not reach IPv4 loopback
    assert.equal(isIpAllowed('::127.0.0.1').allowed, false);
    assert.equal(isIpAllowed('::0.0.0.0').allowed, false);

    // IPv4-translated form (::ffff:0:a.b.c.d)
    assert.equal(isIpAllowed('::ffff:0:127.0.0.1').allowed, false);
    assert.equal(isIpAllowed('::ffff:0:169.254.169.254').allowed, false);

    // Cloud metadata is a hard block, even when an over-broad trusted CIDR covers it
    assert.equal(
      isIpAllowed('169.254.169.254', { trustedPrivateCidrs: ['169.254.0.0/16'] }).allowed,
      false
    );
    assert.equal(
      isIpAllowed('::ffff:169.254.169.254', { trustedPrivateCidrs: ['::/0'] }).allowed,
      false
    );

    // Trusted LAN ranges still work
    assert.equal(
      isIpAllowed('192.168.10.42', { trustedPrivateCidrs: ['192.168.10.0/24'] }).allowed,
      true
    );
  });

  it('rejects hostnames if ANY DNS record resolves to a blocked IP (round-robin bypass)', async () => {
    const mixedLookup = async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 }
    ];
    await assert.rejects(
      () => resolveAndValidateHost('rebind.example', { lookupFn: mixedLookup }),
      (err) => err instanceof SsrfError && err.code === 'SSRF_BLOCKED_IP'
    );
  });

  it('revalidates redirect destinations and pins DNS lookup on outbound requests', async () => {
    const server = http.createServer((req, res) => {
      if (req.url === '/to-metadata') {
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
        return;
      }
      if (req.url === '/to-file') {
        res.writeHead(302, { Location: 'file:///etc/passwd' });
        res.end();
        return;
      }
      if (req.url === '/ok') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('pinned-ok');
        return;
      }
      if (req.url === '/redirect-ok') {
        res.writeHead(302, { Location: '/ok' });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    try {
      const testOpts = {
        trustedPrivateCidrs: ['127.0.0.1/32'],
        lookupFn: async () => [{ address: '127.0.0.1', family: 4 }]
      };

      // DNS pinning works for a synthetic hostname not in /etc/hosts!
      const okRes = await safeHttpRequest(`http://synthetic-pinned.invalid:${port}/redirect-ok`, {}, testOpts);
      const bodyText = await okRes.body.text();
      assert.equal(okRes.statusCode, 200);
      assert.equal(okRes.redirects, 1);
      assert.equal(okRes.resolvedIp, '127.0.0.1');
      assert.equal(bodyText, 'pinned-ok');

      // Redirect to cloud metadata is blocked
      await assert.rejects(
        () => safeHttpRequest(`http://synthetic-pinned.invalid:${port}/to-metadata`, {}, testOpts),
        (err) => err instanceof SsrfError && err.code === 'SSRF_BLOCKED_IP'
      );

      // Redirect to file:// scheme is blocked
      await assert.rejects(
        () => safeHttpRequest(`http://synthetic-pinned.invalid:${port}/to-file`, {}, testOpts),
        (err) => err instanceof SsrfError && err.code === 'SSRF_BLOCKED_SCHEME'
      );
    } finally {
      server.close();
    }
  });
});
