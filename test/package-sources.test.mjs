/*
 * Copyright 2026 Adobe. All rights reserved.
 * This file is licensed to you under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License. You may obtain a copy
 * of the License at http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software distributed under
 * the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
 * OF ANY KIND, either express or implied. See the License for the specific language
 * governing permissions and limitations under the License.
 */

// The collector serves RUM packages only from the libraries' release branches on aem.live:
// no other origin, and no CDN fallback (docs/PACKAGE-SERVING.md). These tests fail when a
// change makes the code fetch from anywhere else.
import assert from 'assert';
import { readdirSync, readFileSync } from 'fs';
import {
  after, before, describe, it,
} from 'node:test';
import { BACKENDS } from '../src/utils.mjs';
import { coverageRequests } from '../tools/verify-package-coverage.mjs';

// The only hosts package serving may fetch from: a release branch of one of the two packages,
// on aem.live or one of its per-CDN variants.
const RELEASE_HOST = /^release-[0-9]+(-[0-9A-Za-z]+)*--helix-rum-(js|enhancer)--adobe\.aem(-fastly|-cloudflare)?\.live$/;

const SRC = new URL('../src/', import.meta.url);
const sources = readdirSync(SRC).filter((f) => f.endsWith('.mjs')).map((f) => ({
  file: f,
  // Code lines only: comments (and JSDoc) may mention fetch() or other hosts.
  code: readFileSync(new URL(f, SRC), 'utf8').split('\n')
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n'),
}));

describe('Package serving fetches only from aem.live release branches', () => {
  it('has exactly one fetch call in src/, the release-branch fetch in hlxpkgreg.mjs', () => {
    const calls = sources.flatMap(({ file, code }) => [...code.matchAll(/\bfetch\s*\(/g)].map(() => file));
    assert.deepEqual(calls, ['hlxpkgreg.mjs']);
    const { code } = sources.find(({ file }) => file === 'hlxpkgreg.mjs');
    assert.match(code, /fetch\(\s*new Request\(`https:\/\/\$\{branch\}--\$\{pkgname\}--adobe\.aem\$\{backend\}\.live\/\$\{path\}`\),\s*\{ backend: 'hlxpkgreg', \.\.\.init \},\s*\)/);
    sources.forEach(({ file, code: c }) => {
      assert.doesNotMatch(c, /\b(globalThis|self|window)\.fetch\b|XMLHttpRequest|\bWebSocket\b/, file);
    });
  });

  it('names no public CDN or package registry anywhere in src/', () => {
    const cdn = /jsdelivr|unpkg|cdnjs|esm\.sh|skypack|jspm|statically|raw\.githubusercontent|registry\.npmjs|npmmirror|githack/i;
    readdirSync(SRC).filter((f) => f.endsWith('.mjs')).forEach((f) => {
      assert.doesNotMatch(readFileSync(new URL(f, SRC), 'utf8'), cdn, f);
    });
  });

  describe('every package request, on every collector domain', () => {
    const fetched = [];
    let storedFetch;
    let main;
    before(async () => {
      global.addEventListener = () => {};
      storedFetch = global.fetch;
      // A fake aem.live: aliases resolve to 2.99.0, everything else is missing, so both
      // lookup rounds run and every request is refused after them.
      global.fetch = async (req, opts) => {
        fetched.push({ url: new URL(req.url ?? req), opts });
        return String(req.url ?? req).endsWith('/package.json')
          ? new Response('{"version":"2.99.0"}')
          : new Response('not found', { status: 404 });
      };
      ({ main } = await import('../src/index.mjs'));
    });
    after(() => {
      global.fetch = storedFetch;
    });

    it('reaches only release-branch hosts, over https, through the hlxpkgreg backend', async () => {
      const paths = [...new Set(coverageRequests().map((u) => new URL(u).pathname))];
      const hostile = [
        '/.rum/@adobe/helix-rum-js@^2/dist/@evil.example/x.js',
        '/.rum/@adobe/helix-rum-js@2.18.1/dist/..%2f..%2fevil.example/x.js',
        '/.rum/@adobe/helix-rum-js@^2.evil.example/dist/micro.js',
        '/.rum/@adobe/helix-rum-js@2.18.1.evil.example/dist/micro.js',
        '/.rum/@adobe/helix-rum-enhancer@~2.53/src/index.js',
        '/.rum/web-vitals/dist/web-vitals.iife.js',
        '/.rum/@adobe/helix-rum-js@^2/dist/rum-standalone.js?pkgreg=unpkg',
      ];
      const hosts = [...BACKENDS.flatMap((b) => [b.proddomain, b.cidomain]), 'rum.aem-cloudflare.page', 'www.example.com']
        .filter(Boolean);
      for (const host of hosts) {
        for (const path of [...paths, ...hostile]) {
          // eslint-disable-next-line no-await-in-loop
          const resp = await main({ url: `https://${host}${path}`, method: 'GET', headers: new Map([['host', host]]) });
          assert.notEqual(resp.status, 200, `${host}${path}`);
        }
      }
      assert.ok(fetched.length > paths.length * hosts.length, `${fetched.length} fetches`);
      const outside = fetched.filter(({ url, opts }) => url.protocol !== 'https:' || url.port !== ''
        || url.username !== '' || url.password !== '' || !RELEASE_HOST.test(url.hostname)
        || opts?.backend !== 'hlxpkgreg');
      assert.deepEqual(outside.map(({ url }) => url.href), []);
    });
  });
});
