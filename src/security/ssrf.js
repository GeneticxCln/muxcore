import dns from 'node:dns/promises';
import net from 'node:net';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Agent, request as undiciRequest } from 'undici';

const pinnedDnsStore = new AsyncLocalStorage();

// Shared undici Agent with strict fail-closed pinned lookup.
// keepAliveTimeout is minimal because probe requests are short-lived and
// pinning guarantees every fresh socket connects only to a pre-validated IP.
const pinnedAgent = new Agent({
  connections: 64,
  pipelining: 1,
  keepAliveTimeout: 1000,
  keepAliveMaxTimeout: 2000,
  connect: {
    lookup(hostname, options, callback) {
      const store = pinnedDnsStore.getStore();
      const target = store?.get(hostname.toLowerCase());
      if (!target) {
        callback(new Error(`SSRF_UNPINNED_LOOKUP: Refused unvalidated DNS lookup for ${hostname}`));
        return;
      }
      if (options && options.all) {
        callback(null, [{ address: target.address, family: target.family }]);
        return;
      }
      callback(null, target.address, target.family);
    }
  }
});

export class SsrfError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SsrfError';
    this.code = code;
  }
}

function ipv4ToInt(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    value = (value * 256) + n;
  }
  return value >>> 0;
}

function expandIpv6ToBigInt(ip) {
  let normalized = ip.toLowerCase();
  const zoneIdx = normalized.indexOf('%');
  if (zoneIdx !== -1) normalized = normalized.slice(0, zoneIdx);

  // Handle embedded IPv4 suffix (e.g. ::ffff:127.0.0.1)
  const lastColon = normalized.lastIndexOf(':');
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes('.')) {
    const v4Part = normalized.slice(lastColon + 1);
    const v4Int = ipv4ToInt(v4Part);
    if (v4Int === null) return null;
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const sides = normalized.split('::');
  if (sides.length > 2) return null;

  const left = sides[0] ? sides[0].split(':') : [];
  const right = sides.length === 2 && sides[1] ? sides[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (sides.length === 1 && missing !== 0) return null;
  if (sides.length === 2 && missing < 0) return null;

  const groups = [...left, ...Array(Math.max(0, missing)).fill('0'), ...right];
  if (groups.length !== 8) return null;

  let value = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    value = (value << 16n) | BigInt(Number.parseInt(g, 16));
  }
  return value;
}

function parseCidr(cidr) {
  const [rawIp, rawPrefix] = String(cidr).trim().split('/');
  const version = net.isIP(rawIp);
  if (version === 4) {
    const prefix = rawPrefix === undefined ? 32 : Number.parseInt(rawPrefix, 10);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
    const base = ipv4ToInt(rawIp);
    const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
    return { version: 4, base: (base & mask) >>> 0, mask };
  }
  if (version === 6) {
    const prefix = rawPrefix === undefined ? 128 : Number.parseInt(rawPrefix, 10);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 128) return null;
    const base = expandIpv6ToBigInt(rawIp);
    if (base === null) return null;
    const shift = BigInt(128 - prefix);
    const mask = prefix === 0 ? 0n : (((1n << 128n) - 1n) >> shift) << shift;
    return { version: 6, base: base & mask, mask };
  }
  return null;
}

function ipMatchesCidr(ip, parsedCidr) {
  if (!parsedCidr) return false;
  const version = net.isIP(ip);
  if (version === 4 && parsedCidr.version === 4) {
    const v = ipv4ToInt(ip);
    return v !== null && ((v & parsedCidr.mask) >>> 0) === parsedCidr.base;
  }
  if (version === 6 && parsedCidr.version === 6) {
    const v = expandIpv6ToBigInt(ip);
    return v !== null && (v & parsedCidr.mask) === parsedCidr.base;
  }
  return false;
}

const CLOUD_METADATA_CIDRS = [
  '169.254.169.254/32',
  '169.254.170.2/32',
  '100.100.100.200/32',
  'fd00:ec2::254/128'
].map(parseCidr);

const BLOCKED_IPV4_CIDRS = [
  '0.0.0.0/8',          // Unspecified / current network
  '10.0.0.0/8',         // RFC1918 private
  '100.64.0.0/10',      // CGNAT
  '127.0.0.0/8',        // Loopback
  '169.254.0.0/16',     // Link-local & cloud metadata
  '172.16.0.0/12',      // RFC1918 private
  '192.0.0.0/24',       // IETF protocol assignments
  '192.0.2.0/24',       // TEST-NET-1
  '192.168.0.0/16',     // RFC1918 private
  '198.18.0.0/15',      // Benchmarking
  '198.51.100.0/24',    // TEST-NET-2
  '203.0.113.0/24',     // TEST-NET-3
  '224.0.0.0/4',        // Multicast
  '240.0.0.0/4'         // Reserved / broadcast
].map(parseCidr);

const BLOCKED_IPV6_CIDRS = [
  '::/96',              // Unspecified, loopback and deprecated IPv4-compatible (e.g. ::127.0.0.1)
  '::1/128',            // Loopback (explicit, subset of ::/96)
  '100::/64',           // Discard
  '2001:db8::/32',      // Documentation
  'fc00::/7',           // Unique local (private, incl. fd00:ec2::254)
  'fe80::/10',          // Link-local
  'ff00::/8'            // Multicast
].map(parseCidr);

const IPV4_MAPPED_V6 = parseCidr('::ffff:0:0/96');
const IPV4_TRANSLATED_V6 = parseCidr('::ffff:0:0:0/96');
const NAT64_WELL_KNOWN = parseCidr('64:ff9b::/96');

function extractEmbeddedIpv4(ipv6) {
  const v = expandIpv6ToBigInt(ipv6);
  if (v === null) return null;
  const low32 = Number(v & 0xffffffffn);
  return [
    (low32 >>> 24) & 0xff,
    (low32 >>> 16) & 0xff,
    (low32 >>> 8) & 0xff,
    low32 & 0xff
  ].join('.');
}

export function isIpAllowed(ip, options = {}) {
  const version = net.isIP(ip);
  if (!version) return { allowed: false, reason: `Invalid IP address: ${ip}` };

  const trustedCidrs = (options.trustedPrivateCidrs || []).map(parseCidr).filter(Boolean);
  const explicitlyTrusted = trustedCidrs.some((c) => ipMatchesCidr(ip, c));

  // Unwrap IPv4-embedded IPv6 prefixes so ::ffff:127.0.0.1 and NAT64 forms cannot bypass IPv4 blocks.
  let embeddedV4 = null;
  if (
    version === 6 &&
    (ipMatchesCidr(ip, IPV4_MAPPED_V6) ||
      ipMatchesCidr(ip, IPV4_TRANSLATED_V6) ||
      ipMatchesCidr(ip, NAT64_WELL_KNOWN))
  ) {
    embeddedV4 = extractEmbeddedIpv4(ip);
  }

  // Cloud metadata endpoints stay blocked even under an over-broad trusted CIDR.
  const targetsMetadata =
    CLOUD_METADATA_CIDRS.some((c) => ipMatchesCidr(ip, c)) ||
    (embeddedV4 !== null && CLOUD_METADATA_CIDRS.some((c) => ipMatchesCidr(embeddedV4, c)));
  if (targetsMetadata) {
    return { allowed: false, reason: `Blocked cloud metadata IP: ${ip}` };
  }

  if (explicitlyTrusted) return { allowed: true };

  if (embeddedV4 !== null) return isIpAllowed(embeddedV4, options);

  if (options.allowPrivateHosts) return { allowed: true };

  const blocklist = version === 4 ? BLOCKED_IPV4_CIDRS : BLOCKED_IPV6_CIDRS;
  if (blocklist.some((c) => ipMatchesCidr(ip, c))) {
    return { allowed: false, reason: `Blocked non-public IP: ${ip}` };
  }

  return { allowed: true };
}

export function parseAndValidateUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfError('SSRF_INVALID_URL', `Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SsrfError('SSRF_BLOCKED_SCHEME', `Blocked URL scheme: ${parsed.protocol}`);
  }

  if (!parsed.hostname) {
    throw new SsrfError('SSRF_INVALID_URL', `Missing hostname in URL: ${rawUrl}`);
  }

  return parsed;
}

export async function resolveAndValidateHost(hostname, options = {}) {
  // Strip IPv6 URL brackets if present (e.g. "[::1]" -> "::1")
  const cleanHost = hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname;

  const literalFamily = net.isIP(cleanHost);
  if (literalFamily) {
    const check = isIpAllowed(cleanHost, options);
    if (!check.allowed) {
      throw new SsrfError('SSRF_BLOCKED_IP', check.reason);
    }
    return { address: cleanHost, family: literalFamily, all: [{ address: cleanHost, family: literalFamily }] };
  }

  const lookupFn = options.lookupFn || ((host) => dns.lookup(host, { all: true, verbatim: true }));
  let records;
  try {
    records = await lookupFn(cleanHost);
  } catch (err) {
    throw new SsrfError('DNS_RESOLUTION_FAILED', `DNS lookup failed for ${cleanHost}: ${err.message}`);
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new SsrfError('DNS_RESOLUTION_FAILED', `No DNS records returned for ${cleanHost}`);
  }

  // Reject if ANY resolved address is blocked (prevents mixed public/private DNS round-robin bypass)
  for (const rec of records) {
    const check = isIpAllowed(rec.address, options);
    if (!check.allowed) {
      throw new SsrfError('SSRF_BLOCKED_IP', `${cleanHost} resolved to blocked address: ${check.reason}`);
    }
  }

  return {
    address: records[0].address,
    family: records[0].family || net.isIP(records[0].address),
    all: records
  };
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Performs an SSRF-validated, DNS-pinned HTTP request with manual redirect revalidation.
 * Returns { statusCode, headers, body, finalUrl, redirects, resolvedIp }.
 * Caller MUST consume or cancel/destroy `body` to avoid leaking sockets.
 */
export async function safeHttpRequest(rawUrl, reqOptions = {}, ssrfOptions = {}) {
  const maxRedirects = ssrfOptions.maxRedirects ?? 5;
  const timeoutMs = reqOptions.timeoutMs ?? 5000;
  const baseHeaders = { ...(reqOptions.headers || {}) };
  let currentUrl = rawUrl;
  let redirects = 0;

  while (true) {
    const parsed = parseAndValidateUrl(currentUrl);
    const cleanHost = parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']')
      ? parsed.hostname.slice(1, -1)
      : parsed.hostname;
    const resolved = await resolveAndValidateHost(parsed.hostname, ssrfOptions);
    const pinMap = new Map([[cleanHost.toLowerCase(), { address: resolved.address, family: resolved.family }]]);

    // Merge caller signal with per-request timeout signal
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('HTTP_TIMEOUT')), timeoutMs);
    const onExternalAbort = () => controller.abort(reqOptions.signal?.reason || new Error('ABORTED'));
    if (reqOptions.signal) {
      if (reqOptions.signal.aborted) {
        clearTimeout(timer);
        throw reqOptions.signal.reason || new Error('ABORTED');
      }
      reqOptions.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    let response;
    try {
      response = await pinnedDnsStore.run(pinMap, () =>
        undiciRequest(parsed.toString(), {
          method: reqOptions.method || 'GET',
          headers: {
            connection: 'close',
            ...baseHeaders
          },
          dispatcher: pinnedAgent,
          signal: controller.signal,
          headersTimeout: timeoutMs,
          bodyTimeout: timeoutMs,
          maxRedirections: 0
        })
      );
    } catch (err) {
      clearTimeout(timer);
      if (reqOptions.signal) reqOptions.signal.removeEventListener('abort', onExternalAbort);
      if (err instanceof SsrfError) throw err;
      throw err;
    }

    clearTimeout(timer);
    if (reqOptions.signal) reqOptions.signal.removeEventListener('abort', onExternalAbort);

    if (REDIRECT_STATUSES.has(response.statusCode)) {
      const location = response.headers.location;
      // Drain/discard redirect body cleanly without triggering unhandled AbortError
      response.body.on('error', () => {});
      await response.body.dump().catch(() => {});
      if (!location) {
        // The body was already drained/destroyed above, so never hand it back to callers.
        throw new SsrfError('INVALID_REDIRECT', `Redirect from ${parsed.toString()} is missing a Location header`);
      }
      if (redirects >= maxRedirects) {
        throw new SsrfError('TOO_MANY_REDIRECTS', `Exceeded max redirects (${maxRedirects}) from ${rawUrl}`);
      }
      const nextUrl = new URL(Array.isArray(location) ? location[0] : location, parsed).toString();
      // Strip sensitive headers when redirecting cross-origin
      const nextParsed = parseAndValidateUrl(nextUrl);
      if (nextParsed.origin !== parsed.origin) {
        delete baseHeaders.authorization;
        delete baseHeaders.Authorization;
        delete baseHeaders.cookie;
        delete baseHeaders.Cookie;
      }
      currentUrl = nextUrl;
      redirects += 1;
      continue;
    }

    return {
      statusCode: response.statusCode,
      headers: response.headers,
      body: response.body,
      finalUrl: parsed.toString(),
      redirects,
      resolvedIp: resolved.address
    };
  }
}

export async function closePinnedAgent() {
  await pinnedAgent.close();
}
