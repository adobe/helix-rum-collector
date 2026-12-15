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
/* eslint-env mocha */
/* eslint-env serviceworker */
import assert from 'assert';
import { createHash } from 'crypto';
import { gzipSync } from 'zlib';
import { afterEach, describe, it } from 'node:test';
import {
  LOOKUP_CACHE, VERIFIED_TTL, branchFor, coreCacheAdapter, decodeBody, fastlyVerifiedCache,
  getReleaseVersion, respondHelixPkgReg,
} from '../src/hlxpkgreg.mjs';
import { LEGACY_RELEASES } from '../src/legacy-releases.mjs';

const digest = (content) => ({
  integrity: `sha384-${createHash('sha384').update(content).digest('base64')}`,
  size: Buffer.byteLength(content),
});

const manifestFor = (pkg, version, files) => JSON.stringify({
  schema: 1,
  package: `@adobe/${pkg}`,
  version,
  files: Object.fromEntries(Object.entries(files).map(([p, c]) => [p, digest(c)])),
});

/**
 * A fake aem.live: `site['release-2-x--helix-rum-js']['dist/a.js'] = 'content'`.
 * Records every requested URL. Bodies are gzip-encoded like aem.live's unless plain is set.
 */
function fakeAemLive(site, { plain = false, headers = {} } = {}) {
  const requested = [];
  // The fetch options per URL, kept out of the array's compared contents.
  Object.defineProperty(requested, 'options', { value: {} });
  global.fetch = async (req, opts) => {
    assert.equal(opts.backend, 'hlxpkgreg');
    requested.push(req.url);
    requested.options[req.url] = opts;
    const url = new URL(req.url);
    const [branch] = url.hostname.split('--adobe.aem');
    const files = Object.hasOwn(site, branch) ? site[branch] : {};
    const path = url.pathname.slice(1);
    const content = Object.hasOwn(files, path) ? files[path] : undefined;
    if (content === undefined) {
      return new Response('not found', { status: 404 });
    }
    return new Response(plain ? content : gzipSync(content), {
      status: 200,
      headers: {
        'content-type': 'text/javascript; charset=utf-8',
        server: 'noway',
        'x-cache': 'HIT',
        ...(plain ? {} : { 'content-encoding': 'gzip' }),
        ...headers,
      },
    });
  };
  return requested;
}

const request = (path, host = 'foo.bar.org') => ({ url: `http://${host}${path}` });

describe('Verified Helix package registry', () => {
  const storedFetch = global.fetch;
  afterEach(() => {
    global.fetch = storedFetch;
  });

  it('maps version specs to release branches', () => {
    assert.deepEqual(getReleaseVersion('2.11.4'), { ver: '2-11-4', cc: 'public, max-age=31536000, immutable', exact: '2.11.4' });
    assert.equal(getReleaseVersion('~2.11.4').ver, '2-11-x');
    assert.equal(getReleaseVersion('~2.11').ver, '2-11-x');
    assert.equal(getReleaseVersion('~2').ver, '2-0-x');
    assert.equal(getReleaseVersion('^2.10.5').ver, '2-x');
    assert.equal(getReleaseVersion('^1').ver, '1-x');
    assert.equal(getReleaseVersion('^2').cc, 'public, max-age=3600');
    assert.equal(getReleaseVersion('<2.10.5'), null);
    assert.equal(branchFor('2.53.0'), 'release-2-53-0');
  });

  it('refuses alias specs whose branch parts are not numbers', () => {
    // Real probes (aem.live logs, December 2026) and other names that aren't versions.
    [
      "^20'xor(if(now()=sysdate(),sleep(15),0))xor'z",
      '^2qe1d669',
      '^2arbmjvs80w',
      '^',
      '^x',
      '^-1',
      '^2\\',
      '~2.x',
      '~x.1',
      '~2.1a',
      '~.1',
      '~2.',
    ].forEach((spec) => assert.equal(getReleaseVersion(spec), null, spec));
    // Only the parts that name the branch are checked; the rest is ignored, as before.
    assert.equal(getReleaseVersion('^2.x').ver, '2-x');
    assert.equal(getReleaseVersion('~2.17.x').ver, '2-17-x');
    assert.equal(getReleaseVersion(' ^2 ').ver, '2-x');
    assert.equal(branchFor('2.4.0-rc.1'), 'release-2-4-0-rc-1');
  });

  it('serves an exact release file that matches its manifest, decoded', async () => {
    const js = '// helix-rum-js 2.18.0\nfunction sampleRUM() {}\n';
    const requested = fakeAemLive({
      'release-2-18-0--helix-rum-js': {
        'release-manifest.json': manifestFor('helix-rum-js', '2.18.0', { 'dist/rum-standalone.js': js }),
        'dist/rum-standalone.js': js,
      },
    });
    const resp = await respondHelixPkgReg(request('/.rum/@adobe/helix-rum-js@2.18.0/dist/rum-standalone.js'));
    assert.equal(resp.status, 200);
    assert.equal(await resp.text(), js);
    assert.equal(resp.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.equal(resp.headers.get('x-rum-trace'), 'hlx');
    assert.equal(resp.headers.get('x-rum-release'), '2.18.0');
    assert.equal(resp.headers.get('x-rum-integrity'), digest(js).integrity);
    assert.equal(resp.headers.get('content-encoding'), null);
    assert.equal(resp.headers.get('server'), null);
    assert.equal(resp.headers.get('x-cache'), null);
    assert.deepEqual(requested.sort(), [
      'https://release-2-18-0--helix-rum-js--adobe.aem.live/dist/rum-standalone.js',
      'https://release-2-18-0--helix-rum-js--adobe.aem.live/release-manifest.json',
    ]);
  });

  it('resolves an alias to its exact write-once branch', async () => {
    const js = '// enhancer 2.53.0\n';
    const manifest = manifestFor('helix-rum-enhancer', '2.53.0', { 'src/index.js': js });
    const requested = fakeAemLive({
      'release-2-x--helix-rum-enhancer': { 'release-manifest.json': manifest, 'src/index.js': 'alias copy, not used' },
      'release-2-53-0--helix-rum-enhancer': { 'release-manifest.json': manifest, 'src/index.js': js },
    });
    const resp = await respondHelixPkgReg(request('/.rum/@adobe/helix-rum-enhancer@%5E2/src/index.js', 'helix-rum-collector-ci.edgecompute.app'));
    assert.equal(resp.status, 200);
    assert.equal(await resp.text(), js);
    assert.equal(resp.headers.get('cache-control'), 'public, max-age=3600');
    assert.equal(resp.headers.get('x-rum-trace'), 'hlx-fastly');
    assert.equal(resp.headers.get('x-rum-release'), '2.53.0');
    // The alias branch's own copy of the file is never requested.
    assert.deepEqual(requested.sort(), [
      'https://release-2-53-0--helix-rum-enhancer--adobe.aem-fastly.live/release-manifest.json',
      'https://release-2-53-0--helix-rum-enhancer--adobe.aem-fastly.live/src/index.js',
      'https://release-2-x--helix-rum-enhancer--adobe.aem-fastly.live/package.json',
      'https://release-2-x--helix-rum-enhancer--adobe.aem-fastly.live/release-manifest.json',
    ]);
  });

  it('caches the JSON lookups on Cloudflare for an hour, the file as aem.live says', async () => {
    const js = '// enhancer 2.53.0\n';
    const manifest = manifestFor('helix-rum-enhancer', '2.53.0', { 'src/index.js': js });
    const requested = fakeAemLive({
      'release-2-x--helix-rum-enhancer': { 'release-manifest.json': manifest, 'package.json': '{"version":"2.53.0"}' },
      'release-2-53-0--helix-rum-enhancer': { 'release-manifest.json': manifest, 'src/index.js': js },
    });
    const resp = await respondHelixPkgReg(request('/.rum/@adobe/helix-rum-enhancer@%5E2/src/index.js', 'rum.aem-cloudflare.page'));
    assert.equal(resp.status, 200);
    assert.equal(resp.headers.get('x-rum-trace'), 'hlx');
    const lookups = [
      'https://release-2-x--helix-rum-enhancer--adobe.aem.live/release-manifest.json',
      'https://release-2-x--helix-rum-enhancer--adobe.aem.live/package.json',
      'https://release-2-53-0--helix-rum-enhancer--adobe.aem.live/release-manifest.json',
    ];
    assert.deepEqual([...requested].sort(), [...lookups, 'https://release-2-53-0--helix-rum-enhancer--adobe.aem.live/src/index.js'].sort());
    lookups.forEach((url) => assert.deepEqual(requested.options[url].cf, LOOKUP_CACHE, url));
    // .js is cached by default, with aem.live's own max-age.
    assert.equal(requested.options['https://release-2-53-0--helix-rum-enhancer--adobe.aem.live/src/index.js'].cf, undefined);
    assert.equal(LOOKUP_CACHE.cacheEverything, true);
  });

  it('keeps a lookup by status: 2xx an hour, a 4xx five minutes, passing refusals and errors not', () => {
    // Cloudflare's cacheTtlByStatus: keys are a status or an inclusive range.
    const ranges = Object.entries(LOOKUP_CACHE.cacheTtlByStatus).map(([key, ttl]) => {
      const [from, to = from] = String(key).split('-').map(Number);
      return { from, to, ttl };
    });
    const ttl = (status) => {
      const matches = ranges.filter(({ from, to }) => status >= from && status <= to);
      assert.ok(matches.length <= 1, `status ${status} is in ${matches.length} ranges`);
      return matches[0]?.ttl;
    };
    for (let status = 200; status <= 599; status += 1) {
      if (status < 300 || status >= 400) {
        assert.notEqual(ttl(status), undefined, `status ${status} has no cache time`);
      }
    }
    [200, 203, 299].forEach((s) => assert.equal(ttl(s), 3600, s));
    // 304 revalidations take the 2xx time; other 3xx follow aem.live's headers.
    [301, 304].forEach((s) => assert.equal(ttl(s), undefined, s));
    [400, 404, 405, 410, 414, 451, 499].forEach((s) => assert.equal(ttl(s), 300, s));
    [401, 402, 403, 408, 429, 500, 502, 503, 599].forEach((s) => assert.equal(ttl(s), -1, s));
  });

  describe('verified-response cache (Fastly)', () => {
    // An in-memory stand-in for coreCacheAdapter (the adapter around Fastly's CoreCache).
    const memoryCache = (generation = '195') => {
      const entries = new Map();
      const puts = [];
      return {
        generation,
        entries,
        puts,
        get: async (key) => entries.get(key) ?? null,
        put: async (key, bytes, ttl) => {
          puts.push({ key, ttl });
          entries.set(key, bytes);
        },
      };
    };
    const enhancer = () => {
      const js = '// enhancer 2.53.3\n';
      const manifest = manifestFor('helix-rum-enhancer', '2.53.3', { 'src/index.js': js });
      const requested = fakeAemLive({
        'release-2-x--helix-rum-enhancer': { 'release-manifest.json': manifest, 'package.json': '{"version":"2.53.3"}' },
        'release-2-53-3--helix-rum-enhancer': { 'release-manifest.json': manifest, 'src/index.js': js },
      });
      return { js, requested };
    };

    it('serves a repeated request from the cache, without any lookup', async () => {
      const { js, requested } = enhancer();
      const cache = memoryCache();
      const path = '/.rum/@adobe/helix-rum-enhancer@%5E2/src/index.js';
      const first = await respondHelixPkgReg(request(path, 'rum.hlx.page'), { cache });
      assert.equal(first.status, 200);
      assert.equal(first.headers.get('x-rum-cache'), 'MISS');
      assert.equal(await first.text(), js);
      assert.equal(requested.length, 4);
      assert.deepEqual(cache.puts, [{ key: 'rum-pkg:v1:195::helix-rum-enhancer@2-x/src/index.js', ttl: VERIFIED_TTL.alias }]);

      requested.length = 0;
      // ^2.10.5 resolves through the same alias, so it shares the entry.
      const second = await respondHelixPkgReg(request('/.rum/@adobe/helix-rum-enhancer@%5E2.10.5/src/index.js', 'rum.hlx.page'), { cache });
      assert.equal(second.status, 200);
      assert.equal(second.headers.get('x-rum-cache'), 'HIT');
      assert.equal(await second.text(), js);
      assert.deepEqual(requested, []);
      ['x-rum-release', 'x-rum-integrity', 'x-rum-trace', 'cache-control', 'access-control-allow-origin', 'x-frame-options']
        .forEach((h) => assert.equal(second.headers.get(h), first.headers.get(h), h));
      assert.equal(second.headers.get('x-rum-release'), '2.53.3');
    });

    it('keeps exact releases for a day, aliases for an hour, per backend and deploy', async () => {
      const js = '// rum-js 2.18.0\n';
      fakeAemLive({
        'release-2-18-0--helix-rum-js': {
          'release-manifest.json': manifestFor('helix-rum-js', '2.18.0', { 'dist/micro.js': js }),
          'dist/micro.js': js,
        },
      });
      const cache = memoryCache('196');
      await respondHelixPkgReg(request('/.rum/@adobe/helix-rum-js@2.18.0/dist/micro.js', 'rum.hlx-cloudflare.page'), { cache });
      assert.deepEqual(cache.puts, [{ key: 'rum-pkg:v1:196:-cloudflare:helix-rum-js@2.18.0/dist/micro.js', ttl: VERIFIED_TTL.exact }]);
      assert.deepEqual(VERIFIED_TTL, { alias: 3600, exact: 86400 });
    });

    it('never stores a refusal', async () => {
      fakeAemLive({
        'release-2-18-0--helix-rum-js': {
          'release-manifest.json': manifestFor('helix-rum-js', '2.18.0', { 'dist/micro.js': 'approved' }),
          'dist/micro.js': 'tampered',
        },
      });
      const cache = memoryCache();
      for (const path of ['/.rum/@adobe/helix-rum-js@2.18.0/dist/micro.js', '/.rum/@adobe/helix-rum-js@2.18.0/dist/extra.js', '/.rum/@adobe/helix-rum-js@^9/dist/micro.js']) {
        // eslint-disable-next-line no-await-in-loop
        const resp = await respondHelixPkgReg(request(path), { cache });
        assert.notEqual(resp.status, 200, path);
        assert.equal(resp.headers.get('x-rum-cache'), null, path);
      }
      assert.deepEqual(cache.puts, []);
    });

    // A stand-in for Fastly's CoreCache, as documented: insert() unconditionally overwrites,
    // lookup() returns an entry whose body() is a stream and that must be closed.
    const fakeCoreCache = () => {
      const items = new Map();
      const log = [];
      return {
        items,
        log,
        lookup: (key) => {
          const item = items.get(key);
          if (!item) {
            return null;
          }
          let closed = false;
          log.push(`lookup ${key}`);
          return {
            body: () => new Response(item.bytes).body,
            close: () => {
              assert.ok(!closed, 'closed twice');
              closed = true;
              log.push(`close ${key}`);
            },
          };
        },
        insert: (key, options) => {
          const chunks = [];
          return {
            append: (data) => chunks.push(Buffer.from(data)),
            close: () => {
              const bytes = Buffer.concat(chunks);
              assert.equal(bytes.length, options.length);
              items.set(key, { bytes, options });
              log.push(`insert ${key} ${options.maxAge}`);
            },
          };
        },
      };
    };

    it('stores and reads entries through CoreCache, overwriting on put', async () => {
      const core = fakeCoreCache();
      const cache = coreCacheAdapter(core, '197');
      assert.equal(cache.generation, '197');
      assert.equal(await cache.get('k'), null);
      await cache.put('k', new TextEncoder().encode('first'), 3600);
      await cache.put('k', new TextEncoder().encode('second'), 60);
      assert.equal(new TextDecoder().decode(await cache.get('k')), 'second');
      assert.deepEqual(core.log, ['insert k 3600000', 'insert k 60000', 'lookup k', 'close k']);
      assert.deepEqual(core.items.get('k').options, { maxAge: 60000, length: 6 });
    });

    it('loads CoreCache and the service version only on Fastly', async () => {
      const core = fakeCoreCache();
      const load = async () => [{ CoreCache: core }, { env: (name) => (name === 'FASTLY_SERVICE_VERSION' ? '198' : '') }];
      assert.equal(await fastlyVerifiedCache(load), null);
      globalThis.CacheOverride = function CacheOverride() {};
      try {
        assert.equal((await fastlyVerifiedCache(load)).generation, '198');
        assert.equal(await fastlyVerifiedCache(async () => [{ CoreCache: core }, { env: () => '' }]), null);
        const missing = async () => {
          throw new Error('no fastly:cache');
        };
        assert.equal(await fastlyVerifiedCache(missing), null);
      } finally {
        delete globalThis.CacheOverride;
      }
    });

    it('replaces an entry that fails its digest check, as Fastly stores it', async () => {
      const { js, requested } = enhancer();
      const core = fakeCoreCache();
      const cache = coreCacheAdapter(core, '195');
      const path = '/.rum/@adobe/helix-rum-enhancer@%5E2/src/index.js';
      const key = 'rum-pkg:v1:195::helix-rum-enhancer@2-x/src/index.js';
      assert.equal((await respondHelixPkgReg(request(path, 'rum.hlx.page'), { cache })).headers.get('x-rum-cache'), 'MISS');
      const good = core.items.get(key).bytes;
      const bad = Buffer.from(good);
      bad[bad.length - 2] = bad[bad.length - 2] === 65 ? 66 : 65;
      core.items.set(key, { ...core.items.get(key), bytes: bad });
      requested.length = 0;
      const repaired = await respondHelixPkgReg(request(path, 'rum.hlx.page'), { cache });
      assert.equal(repaired.headers.get('x-rum-cache'), 'MISS');
      assert.equal(await repaired.text(), js);
      assert.equal(requested.length, 4);
      assert.deepEqual(core.items.get(key).bytes, good);
      requested.length = 0;
      const hit = await respondHelixPkgReg(request(path, 'rum.hlx.page'), { cache });
      assert.equal(hit.headers.get('x-rum-cache'), 'HIT');
      assert.deepEqual(requested, []);
    });

    it('verifies again when an entry does not match its digest or is unreadable', async () => {
      const { js, requested } = enhancer();
      const cache = memoryCache();
      const path = '/.rum/@adobe/helix-rum-enhancer@%5E2/src/index.js';
      await respondHelixPkgReg(request(path, 'rum.hlx.page'), { cache });
      const [{ key }] = cache.puts;
      const entry = cache.entries.get(key);
      const tampered = entry.slice();
      // Change one byte of the body.
      tampered[tampered.length - 2] = tampered[tampered.length - 2] === 65 ? 66 : 65;
      const unreadable = ['no header line', '{"headers":1}\nx', 'not json\nx'].map((t) => new TextEncoder().encode(t));
      for (const bad of [tampered, ...unreadable]) {
        cache.entries.set(key, bad);
        requested.length = 0;
        // eslint-disable-next-line no-await-in-loop
        const resp = await respondHelixPkgReg(request(path, 'rum.hlx.page'), { cache });
        assert.equal(resp.headers.get('x-rum-cache'), 'MISS');
        // eslint-disable-next-line no-await-in-loop
        assert.equal(await resp.text(), js);
        assert.equal(requested.length, 4);
        assert.deepEqual(cache.entries.get(key), entry);
      }
    });

    it('serves verified when the cache fails', async () => {
      const { js } = enhancer();
      const broken = {
        generation: '195',
        get: async () => { throw new Error('cache down'); },
        put: async () => { throw new Error('cache down'); },
      };
      const resp = await respondHelixPkgReg(request('/.rum/@adobe/helix-rum-enhancer@%5E2/src/index.js', 'rum.hlx.page'), { cache: broken });
      assert.equal(resp.status, 200);
      assert.equal(await resp.text(), js);
    });

    it('uses no cache off Fastly, or where fastly:cache cannot be loaded', async () => {
      const { js } = enhancer();
      const path = '/.rum/@adobe/helix-rum-enhancer@%5E2/src/index.js';
      const off = await respondHelixPkgReg(request(path, 'rum.hlx.page'));
      assert.equal(off.headers.get('x-rum-cache'), null);
      globalThis.CacheOverride = function CacheOverride() {};
      try {
        // Node has no fastly:cache module, as Fastly's runtime would.
        const on = await respondHelixPkgReg(request(path, 'rum.hlx.page'));
        assert.equal(on.status, 200);
        assert.equal(on.headers.get('x-rum-cache'), null);
        assert.equal(await on.text(), js);
      } finally {
        delete globalThis.CacheOverride;
      }
    });
  });

  it('leaves the lookups on Fastly as they were', async () => {
    const js = '// rum-js 2.18.0\n';
    const requested = fakeAemLive({
      'release-2-18-0--helix-rum-js': {
        'release-manifest.json': manifestFor('helix-rum-js', '2.18.0', { 'dist/rum-standalone.js': js }),
        'dist/rum-standalone.js': js,
      },
    });
    globalThis.CacheOverride = class {};
    try {
      const resp = await respondHelixPkgReg(request('/.rum/@adobe/helix-rum-js@2.18.0/dist/rum-standalone.js', 'rum.hlx.page'));
      assert.equal(resp.status, 200);
    } finally {
      delete globalThis.CacheOverride;
    }
    Object.values(requested.options).forEach((opts) => assert.deepEqual(opts, { backend: 'hlxpkgreg' }));
    assert.equal(requested.length, 2);
  });

  it('verifies releases without a manifest against the npm-derived legacy table', async () => {
    const js = 'legacy bytes';
    const legacy = LEGACY_RELEASES['@adobe/helix-rum-enhancer']['2.52.0'];
    const original = legacy['src/plugins/a11y.js'];
    legacy['src/plugins/a11y.js'] = digest(js);
    try {
      fakeAemLive({
        'release-2-x--helix-rum-enhancer': { 'package.json': '{"version":"2.52.0"}' },
        'release-2-52-0--helix-rum-enhancer': { 'src/plugins/a11y.js': js },
      }, { plain: true });
      const resp = await respondHelixPkgReg(request('/.rum/@adobe/helix-rum-enhancer@^2/src/plugins/a11y.js', 'rum.hlx-cloudflare.page'));
      assert.equal(resp.status, 200);
      assert.equal(await resp.text(), js);
      assert.equal(resp.headers.get('x-rum-release'), '2.52.0');
      assert.equal(resp.headers.get('x-rum-trace'), 'hlx-cloudflare');
    } finally {
      legacy['src/plugins/a11y.js'] = original;
    }
  });

  it('refuses a file whose bytes do not match the approved digest', async () => {
    fakeAemLive({
      'release-2-18-0--helix-rum-js': {
        'release-manifest.json': manifestFor('helix-rum-js', '2.18.0', { 'dist/micro.js': 'approved' }),
        'dist/micro.js': 'tampered',
      },
    });
    const resp = await respondHelixPkgReg(request('/.rum/@adobe/helix-rum-js@2.18.0/dist/micro.js'));
    assert.equal(resp.status, 502);
    assert.equal(resp.headers.get('x-error'), 'Integrity check failed');
    assert.equal(resp.headers.get('cache-control'), 'no-store');
    assert(!(await resp.text()).includes('tampered'));
  });

  it('refuses a file that is not listed in the manifest', async () => {
    fakeAemLive({
      'release-2-18-0--helix-rum-js': {
        'release-manifest.json': manifestFor('helix-rum-js', '2.18.0', { 'dist/micro.js': 'x' }),
        'dist/extra.js': 'not approved',
      },
    });
    const resp = await respondHelixPkgReg(request('/.rum/@adobe/helix-rum-js@2.18.0/dist/extra.js'));
    assert.equal(resp.status, 404);
    assert.equal(resp.headers.get('x-error'), 'Not in an approved release');
  });

  it('refuses Object.prototype names without touching the origin', async () => {
    const requested = fakeAemLive({
      'release-2-18-0--helix-rum-js': {
        'release-manifest.json': manifestFor('helix-rum-js', '2.18.0', { 'dist/micro.js': 'x' }),
      },
    });
    for (const path of [
      '/.rum/@adobe/helix-rum-js@2.10.5/constructor',
      '/.rum/@adobe/helix-rum-js@2.10.5/toString',
      '/.rum/@adobe/helix-rum-js@2.10.5/__proto__',
      '/.rum/@adobe/helix-rum-js@2.10.5/hasOwnProperty',
      '/.rum/@adobe/helix-rum-js@2.18.0/constructor',
      '/.rum/@adobe/helix-rum-js@2.18.0/__proto__',
    ]) {
      requested.length = 0;
      // eslint-disable-next-line no-await-in-loop
      const resp = await respondHelixPkgReg(request(path));
      assert.equal(resp.status, 404, path);
      assert.equal(resp.headers.get('x-error'), 'Not in an approved release', path);
      // Only the manifest lookup (and the parallel file fetch, cancelled unread) happen;
      // nothing is verified or served.
      assert(requested.every((u) => u.includes('release-2-')), path);
    }
  });

  it('refuses a malformed manifest entry', async () => {
    fakeAemLive({
      'release-2-18-0--helix-rum-js': {
        'release-manifest.json': JSON.stringify({
          schema: 1, package: '@adobe/helix-rum-js', version: '2.18.0', files: { 'dist/micro.js': { integrity: 42 } },
        }),
        'dist/micro.js': 'x',
      },
    });
    const resp = await respondHelixPkgReg(request('/.rum/@adobe/helix-rum-js@2.18.0/dist/micro.js'));
    assert.equal(resp.status, 404);
  });

  it('refuses a manifest for another package or version', async () => {
    for (const manifest of [
      manifestFor('helix-rum-enhancer', '2.18.0', { 'dist/micro.js': 'x' }),
      manifestFor('helix-rum-js', '2.18.1', { 'dist/micro.js': 'x' }),
    ]) {
      fakeAemLive({ 'release-2-18-0--helix-rum-js': { 'release-manifest.json': manifest, 'dist/micro.js': 'x' } });
      // eslint-disable-next-line no-await-in-loop
      const resp = await respondHelixPkgReg(request('/.rum/@adobe/helix-rum-js@2.18.0/dist/micro.js'));
      assert.equal(resp.status, 404);
    }
  });

  it('refuses an unknown release, an unresolvable alias and a missing file', async () => {
    fakeAemLive({
      'release-3-x--helix-rum-js': { 'package.json': 'not json' },
      'release-2-18-0--helix-rum-js': {
        'release-manifest.json': manifestFor('helix-rum-js', '2.18.0', { 'dist/micro.js': 'x' }),
      },
    });
    const cases = [
      ['/.rum/@adobe/helix-rum-js@2.0.0/dist/micro.js', 404, 'Not in an approved release'],
      ['/.rum/@adobe/helix-rum-js@^3/dist/micro.js', 404, 'Unknown release'],
      ['/.rum/@adobe/helix-rum-js@~2.9/dist/micro.js', 404, 'Unknown release'],
      ['/.rum/@adobe/helix-rum-js@2.10/dist/micro.js', 404, 'Unknown release'],
      ['/.rum/@adobe/helix-rum-js@2.18.0/dist/micro.js', 502, 'Release file unavailable: 404'],
      ['/.rum/@adobe/helix-rum-js@2.18.0', 404, 'No file'],
      ['/.rum/@adobe/helix-rum-js/dist/micro.js', 404, 'No version'],
      ['/.rum/@adobe/helix-rum-aaaarrr@2.10.5/src/index.js', 404, 'Unsupported package'],
      ['/.rum/@adobe/helix-rum-enhancer@<2.10.5/src/index.js', 404, 'Unsupported version'],
      ["/.rum/@adobe/helix-rum-js@^20'xor(if(now()=sysdate(),sleep(15),0))xor'z/dist/micro.js", 404, 'Unsupported version'],
      ['/.rum/@adobe/helix-rum-js@~2.x/dist/micro.js', 404, 'Unsupported version'],
    ];
    for (const [path, status, error] of cases) {
      // eslint-disable-next-line no-await-in-loop
      const resp = await respondHelixPkgReg(request(path));
      assert.equal(resp.status, status, path);
      assert.equal(resp.headers.get('x-error'), error, path);
    }
  });

  it('sends nothing to aem.live for a malformed alias spec', async () => {
    const requested = fakeAemLive({});
    for (const spec of ["^20'xor(if(now()=sysdate(),sleep(15),0))xor'z", '^2arbmjvs80w', '~2.x', '^2%5C']) {
      // eslint-disable-next-line no-await-in-loop
      const resp = await respondHelixPkgReg(request(`/.rum/@adobe/helix-rum-js@${spec}/dist/micro.js`, 'rum.hlx.page'));
      assert.equal(resp.status, 404, spec);
      assert.equal(resp.headers.get('x-error'), 'Unsupported version', spec);
    }
    assert.deepEqual(requested, []);
  });

  it('decodes gzip by its magic number, whatever the headers say', async () => {
    assert.equal(new TextDecoder().decode(await decodeBody(gzipSync('abc'))), 'abc');
    assert.equal(new TextDecoder().decode(await decodeBody(new TextEncoder().encode('abc'))), 'abc');
  });

  it('has legacy digests for every version that still gets traffic', () => {
    assert.deepEqual(Object.keys(LEGACY_RELEASES['@adobe/helix-rum-js']), ['1.9.0', '2.10.5', '2.14.0', '2.15.0', '2.17.0']);
    assert.deepEqual(Object.keys(LEGACY_RELEASES['@adobe/helix-rum-enhancer']), ['1.23.1', '2.34.2', '2.45.1', '2.47.3', '2.51.0', '2.51.1', '2.52.0']);
    const releases = Object.values(LEGACY_RELEASES).flatMap((versions) => Object.values(versions));
    releases.forEach((files) => {
      assert(Object.keys(files).length > 0);
      Object.values(files).forEach(({ integrity, size }) => {
        assert.match(integrity, /^sha384-[A-Za-z0-9+/]{64}$/);
        assert(size > 0);
      });
    });
    assert(LEGACY_RELEASES['@adobe/helix-rum-js']['2.10.5']['dist/rum-standalone.js']);
    assert(LEGACY_RELEASES['@adobe/helix-rum-js']['1.9.0']['src/index.js']);
    assert(LEGACY_RELEASES['@adobe/helix-rum-enhancer']['2.52.0']['src/plugins/a11y.js']);
  });
});
