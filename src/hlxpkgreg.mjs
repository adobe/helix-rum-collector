/*
 * Copyright 2025 Adobe. All rights reserved.
 * This file is licensed to you under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License. You may obtain a copy
 * of the License at http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software distributed under
 * the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
 * OF ANY KIND, either express or implied. See the License for the specific language
 * governing permissions and limitations under the License.
 */
/* eslint-env serviceworker */
import { cleanupHeaders } from './cdnutils.mjs';
import { LEGACY_RELEASES } from './legacy-releases.mjs';
import { backendSuffix } from './utils.mjs';

// Versions whose branch name (non-alphanumerics replaced by '-') is unambiguous; the
// release tooling only publishes these.
const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$/;
// The parts of an alias spec that name its branch (major, and minor for ~). The spec comes
// from the request path and becomes part of an aem.live hostname, so anything else is
// refused before any lookup (seen: SQL injection probes such as ^20'xor(...)).
const NUMBER = /^[0-9]+$/;
const PACKAGES = ['helix-rum-js', 'helix-rum-enhancer'];

// Note we don't check for the fact that an older version could potentially be returned
// if a compatible version with a version that is not yet released is requested. For
// example if ~1.2.3 is requested but the latest released version is 1.2.1 then just 1-2-x
// is used which will return 1.2.1 as that what it's mapped to. So the precondition to using
// this function is that the version string input should be at least a released version.
// We also don't handle version 0.x specially, as the supported packages all have versions
// higher than 0.x
export function getReleaseVersion(verstr) {
  const trimmed = verstr.trim();
  const prefix = trimmed[0];
  const va = trimmed.split('.');
  const orgva = va.slice(); // keep original version too
  if (va.length === 1) {
    va.push('0'); // Always have at least 2 version components
  }

  const wildcardCC = 'public, max-age=3600';
  switch (prefix) { // prefix
    case '~':
      // ignore micro
      if (!NUMBER.test(va[0].substring(1)) || !NUMBER.test(va[1])) {
        return null;
      }
      return { ver: `${va[0].substring(1)}-${va[1]}-x`, cc: wildcardCC };
    case '^':
      // ignore micro and minor
      if (!NUMBER.test(va[0].substring(1))) {
        return null;
      }
      return { ver: `${va[0].substring(1)}-x`, cc: wildcardCC };
    default:
      if (prefix >= '0' && prefix <= '9') {
        // exact version
        return {
          ver: orgva.join('-'),
          cc: 'public, max-age=31536000, immutable',
          exact: trimmed,
        };
      } else {
        return null;
      }
  }
}

export function branchFor(version) {
  return `release-${version.replace(/[^0-9A-Za-z]/g, '-')}`;
}

function base64(buffer) {
  let binary = '';
  new Uint8Array(buffer).forEach((b) => {
    binary += String.fromCharCode(b);
  });
  return btoa(binary);
}

export async function sha384(bytes) {
  return `sha384-${base64(await crypto.subtle.digest('SHA-384', bytes))}`;
}

/**
 * aem.live sends gzip-encoded bodies even when the request doesn't ask for it. Depending on
 * the platform, fetch() may or may not have decoded it already, so decide by the gzip magic
 * number rather than the Content-Encoding header. JavaScript and JSON never start with it.
 */
export async function decodeBody(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const stream = new Response(bytes).body.pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  return bytes;
}

function refuse(status, message, details) {
  if (details) {
    console.error(JSON.stringify({
      metric: 'rum-package-refused', status, message, ...details,
    }));
  }
  return new Response(`error: ${message}`, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY',
      'x-error': message,
    },
  });
}

// Cloudflare caching for the JSON lookups: the alias manifest and package.json, and the exact
// release's manifest. Workers cache a subrequest only for default-cacheable file types (.js,
// not .json), so without this every package request on Cloudflare fetched up to three JSON
// files from aem.live. After 3.6.0 that was millions of requests a day, until aem.live
// rate-limited the Workers egress IP, and its 429s refused package requests (there is no
// fallback). An hour per data center keeps it to a trickle; a moved alias reaches Cloudflare
// within the hour. Fastly's readthrough cache already keeps aem.live's max-age, so Fastly
// fetches stay as they were.
//
// A 4xx is kept as long as aem.live lets CDNs keep a 404 (surrogate-control: max-age=300).
// It answers a question about this URL that doesn't change in minutes: a release without a
// manifest (everything before rum-js 2.18.0 and rum-enhancer 2.53.0), the frozen 1.x
// aliases, a branch that doesn't exist, a malformed name. The exceptions are refusals that
// lift on their own (access 401-403, timeout 408, rate limit 429): caching those would turn a
// moment's refusal into minutes. Nor are server errors cached. Ranges must not overlap; 304
// takes the 2xx time.
export const LOOKUP_CACHE = {
  cacheEverything: true,
  cacheTtlByStatus: {
    '200-299': 3600,
    400: 300,
    '401-403': -1,
    '404-407': 300,
    408: -1,
    '409-428': 300,
    429: -1,
    '430-499': 300,
    '500-599': -1,
  },
};

// Fastly's runtime defines CacheOverride; the edge adapter detects Fastly the same way.
const onFastly = () => typeof globalThis.CacheOverride !== 'undefined';

// How long Fastly keeps a verified response (seconds). An alias as long as Cloudflare keeps
// its lookups; an exact release's files never change (write-once branches).
export const VERIFIED_TTL = { alias: 3600, exact: 86400 };

/**
 * The verified-response cache on Fastly, over Fastly's CoreCache (per POP). Keyed by the
 * service version, so every deploy starts from an empty cache and a changed approval (for
 * example a revoked legacy digest) applies at once. Each request otherwise repeats the
 * lookups (two round trips) and the digest check. Only verified 200s are stored; a hit is
 * checked against its stored digest again before it is served. `put` overwrites: CoreCache's
 * insert replaces an existing item, so an entry that failed that check is replaced by the
 * next verified response (SimpleCache.getOrSet would keep it until it expires).
 */
export function coreCacheAdapter(CoreCache, generation) {
  return {
    generation,
    get: async (key) => {
      const entry = CoreCache.lookup(key);
      if (!entry) {
        return null;
      }
      try {
        return new Uint8Array(await new Response(entry.body()).arrayBuffer());
      } finally {
        entry.close();
      }
    },
    put: async (key, bytes, ttl) => {
      const writer = CoreCache.insert(key, { maxAge: ttl * 1000, length: bytes.length });
      writer.append(bytes);
      writer.close();
    },
  };
}

const loadFastly = () => Promise.all([import('fastly:cache'), import('fastly:env')]);

// The cache on Fastly, or null elsewhere (Cloudflare, Node) and when it can't be loaded.
export async function fastlyVerifiedCache(load = loadFastly) {
  if (!onFastly()) {
    return null;
  }
  try {
    const [{ CoreCache }, { env }] = await load();
    const generation = env('FASTLY_SERVICE_VERSION');
    return generation ? coreCacheAdapter(CoreCache, generation) : null;
  } catch (e) {
    return null;
  }
}

// A cache entry: one line of JSON (the response headers), a newline, then the body.
function encodeEntry(headers, bytes) {
  const head = new TextEncoder().encode(`${JSON.stringify({ headers: [...headers] })}\n`);
  const entry = new Uint8Array(head.length + bytes.length);
  entry.set(head);
  entry.set(bytes, head.length);
  return entry;
}

function decodeEntry(entry) {
  const nl = entry.indexOf(10);
  if (nl < 0) {
    return null;
  }
  try {
    const { headers } = JSON.parse(new TextDecoder().decode(entry.subarray(0, nl)));
    return Array.isArray(headers)
      ? { headers: new Headers(headers), bytes: entry.subarray(nl + 1) }
      : null;
  } catch (e) {
    return null;
  }
}

/**
 * Serves a file of a RUM package from its release branch on aem.live, but only if its
 * decoded bytes match the approved SHA-384 digest for that exact release:
 *
 * - an alias (^2, ~2.17) is resolved to the exact version it currently points to
 *   (release-manifest.json, or package.json for older releases), and the file is served
 *   from that version's write-once release-X-Y-Z branch;
 * - the approved digests come from that exact branch's release-manifest.json or, for
 *   releases that predate manifests, from LEGACY_RELEASES, built from verified npm tarballs;
 * - anything unlisted, missing or mismatched is refused. There is no other source.
 */
export async function respondHelixPkgReg(req, { cache: given } = {}) {
  const url = new URL(req.url);
  const paths = decodeURI(url.pathname).split('/').slice(3);

  const [pkgname, pkgver] = paths[0].split('@');
  if (!PACKAGES.includes(pkgname)) {
    return refuse(404, 'Unsupported package');
  }
  if (!pkgver) {
    return refuse(404, 'No version');
  }
  const relver = getReleaseVersion(pkgver);
  if (!relver) {
    return refuse(404, 'Unsupported version');
  }
  const file = paths.slice(1).join('/');
  if (!file) {
    return refuse(404, 'No file');
  }

  const backend = backendSuffix(url.hostname);

  const cache = given === undefined ? await fastlyVerifiedCache() : given;
  // Specs that resolve the same way share an entry (^2, ^2.10.5 and ^2.x all name release-2-x).
  const spec = relver.exact ?? relver.ver;
  const key = cache && `rum-pkg:v1:${cache.generation}:${backend}:${pkgname}@${spec}/${file}`;
  const cacheable = key && key.length <= 1024;
  if (cacheable) {
    try {
      const hit = decodeEntry(await cache.get(key) ?? new Uint8Array());
      if (hit && hit.headers.get('x-rum-integrity') === await sha384(hit.bytes)) {
        hit.headers.set('x-rum-cache', 'HIT');
        return new Response(hit.bytes, { status: 200, headers: hit.headers });
      }
    } catch (e) {
      console.error('verified cache read failed', e.message);
    }
  }

  const fetchBranch = (branch, path, init = {}) => fetch(
    new Request(`https://${branch}--${pkgname}--adobe.aem${backend}.live/${path}`),
    { backend: 'hlxpkgreg', ...init },
  );
  const readJson = async (branch, path) => {
    const resp = await fetchBranch(branch, path, onFastly() ? {} : { cf: LOOKUP_CACHE });
    if (resp.status !== 200) {
      return null;
    }
    try {
      return JSON.parse(new TextDecoder().decode(await decodeBody(await resp.arrayBuffer())));
    } catch (e) {
      return null;
    }
  };

  // At most two round trips to aem.live: the alias lookup (manifest and package.json in
  // parallel), then the exact release's manifest and file (in parallel).
  let version = relver.exact;
  if (!version) {
    const alias = `release-${relver.ver}`;
    const [aliasManifest, aliasPackage] = await Promise.all([
      readJson(alias, 'release-manifest.json'),
      readJson(alias, 'package.json'),
    ]);
    version = aliasManifest?.version ?? aliasPackage?.version;
  }
  if (typeof version !== 'string' || !VERSION.test(version)) {
    return refuse(404, 'Unknown release', { pkgname, pkgver, version });
  }

  const exactBranch = branchFor(version);
  const name = `@adobe/${pkgname}`;
  const [manifest, beresp] = await Promise.all([
    readJson(exactBranch, 'release-manifest.json'),
    fetchBranch(exactBranch, file),
  ]);
  const files = manifest
    && manifest.schema === 1 && manifest.package === name && manifest.version === version
    ? manifest.files
    : LEGACY_RELEASES[name]?.[version];
  // Own entries only: the path is client-chosen, so `constructor` or `__proto__` must not
  // resolve to an Object.prototype member.
  const approved = files && Object.hasOwn(files, file) ? files[file] : undefined;
  if (typeof approved?.integrity !== 'string' || !Number.isInteger(approved?.size)) {
    await beresp.body?.cancel?.();
    return refuse(404, 'Not in an approved release', {
      pkgname, pkgver, version, file, manifest: Boolean(manifest),
    });
  }

  if (beresp.status !== 200) {
    return refuse(502, `Release file unavailable: ${beresp.status}`, {
      pkgname, version, file, status: beresp.status,
    });
  }
  const bytes = await decodeBody(await beresp.arrayBuffer());
  const integrity = await sha384(bytes);
  if (integrity !== approved.integrity || bytes.length !== approved.size) {
    return refuse(502, 'Integrity check failed', {
      pkgname, pkgver, version, file, integrity, size: bytes.length, approved,
    });
  }

  const ccMap = new Map();
  ccMap.set('cache-control', relver.cc);
  ccMap.set('access-control-allow-origin', '*');
  ccMap.set('access-control-allow-methods', 'GET, HEAD, OPTIONS');
  ccMap.set('access-control-allow-headers', '*');
  ccMap.set('access-control-expose-headers', '*');
  ccMap.set('x-rum-trace', `hlx${backend}`); // Trace the backend used
  ccMap.set('x-rum-release', version);
  ccMap.set('x-rum-integrity', integrity);
  // The body was consumed above, so copy only the headers.
  const { headers } = cleanupHeaders(new Response(null, { headers: beresp.headers }), ccMap);
  // The body is served decoded; the CDN compresses it again (x-compress-hint).
  headers.delete('content-encoding');
  headers.delete('content-length');
  if (cacheable) {
    try {
      const ttl = relver.exact ? VERIFIED_TTL.exact : VERIFIED_TTL.alias;
      await cache.put(key, encodeEntry(headers, bytes), ttl);
    } catch (e) {
      console.error('verified cache write failed', e.message);
    }
    headers.set('x-rum-cache', 'MISS');
  }
  return new Response(bytes, { status: 200, headers });
}
