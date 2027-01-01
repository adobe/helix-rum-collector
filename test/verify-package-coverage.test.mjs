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
import assert from 'assert';
import {
  mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, it } from 'node:test';
import { LEGACY_RELEASES } from '../src/legacy-releases.mjs';
import {
  ALIAS_REQUESTS, HOSTS, coverageRequests, verifyCoverage,
} from '../tools/verify-package-coverage.mjs';
import { issueBody, refusedRequests, summarize } from '../tools/package-coverage-issue.mjs';

// src/index.mjs registers a fetch listener on import, so read the constant from its source.
const WEB_VITALS_SOURCE = readFileSync(new URL('../src/index.mjs', import.meta.url), 'utf8')
  .match(/export const WEB_VITALS_SOURCE = '([^']+)'/)[1];

describe('Pre-deploy package coverage guard', () => {
  it('covers aliases, the web-vitals source and every legacy file on every backend', () => {
    const urls = coverageRequests();
    const legacyFiles = Object.values(LEGACY_RELEASES)
      .flatMap((versions) => Object.values(versions))
      .reduce((n, files) => n + Object.keys(files).length, 0);
    const aliasFiles = Object.values(ALIAS_REQUESTS)
      .flatMap((aliases) => Object.values(aliases))
      .reduce((n, files) => n + files.length, 0);
    assert.deepEqual(HOSTS, ['rum.hlx-cloudflare.page', 'rum.hlx.page']);
    assert.equal(urls.length, HOSTS.length * (legacyFiles + aliasFiles));
    HOSTS.forEach((host) => {
      assert(urls.includes(`https://${host}${WEB_VITALS_SOURCE}`), `${host} web-vitals`);
      assert(urls.includes(`https://${host}/.rum/@adobe/helix-rum-js@^2/dist/rum-standalone.js`));
      assert(urls.includes(`https://${host}/.rum/@adobe/helix-rum-js@2.10.5/dist/rum-standalone.js`));
      assert(urls.includes(`https://${host}/.rum/@adobe/helix-rum-enhancer@^2/src/plugins/a11y.js`));
    });
  });

  it('keeps the alias-requested files in tools/alias-requests.json, for the libraries too', () => {
    const json = JSON.parse(readFileSync(new URL('../tools/alias-requests.json', import.meta.url), 'utf8'));
    assert.deepEqual(ALIAS_REQUESTS, json);
    // The libraries read it from main: package -> alias spec -> repository-relative paths.
    assert.deepEqual(Object.keys(json).sort(), ['helix-rum-enhancer', 'helix-rum-js']);
    Object.values(json).forEach((specs) => Object.entries(specs).forEach(([spec, files]) => {
      assert.match(spec, /^(\^[0-9]+|~[0-9]+\.[0-9]+)$/, spec);
      assert.ok(files.length > 0, spec);
      files.forEach((file) => assert.match(file, /^(dist|src)\/[A-Za-z0-9/._-]+\.js$/, file));
    }));
    assert.ok(json['helix-rum-enhancer']['^2'].includes('src/vendor/web-vitals.iife.js'));
  });

  it('reports every request that would not be served', async () => {
    const respond = async ({ url }) => (url.endsWith('/bad.js')
      ? new Response('no', { status: 502, headers: { 'x-error': 'Integrity check failed' } })
      : new Response('ok', { status: 200 }));
    const failures = await verifyCoverage(['https://a/ok.js', 'https://b/bad.js', 'https://a/bad.js'], { respond, concurrency: 2 });
    assert.deepEqual(failures, [
      { url: 'https://a/bad.js', status: 502, error: 'Integrity check failed' },
      { url: 'https://b/bad.js', status: 502, error: 'Integrity check failed' },
    ]);
    const thrown = await verifyCoverage(['https://c/x.js'], {
      respond: async () => {
        throw new Error('boom');
      },
      attempts: 1,
    });
    assert.deepEqual(thrown, [{ url: 'https://c/x.js', status: undefined, error: 'boom' }]);
  });

  it('retries network errors, but not refusals', async () => {
    const calls = {};
    const waits = [];
    const respond = async ({ url }) => {
      calls[url] = (calls[url] ?? 0) + 1;
      if (url.endsWith('/flaky.js') && calls[url] < 3) {
        throw new TypeError('fetch failed');
      }
      if (url.endsWith('/down.js')) {
        throw new TypeError('fetch failed');
      }
      return url.endsWith('/bad.js')
        ? new Response('no', { status: 404, headers: { 'x-error': 'Not in an approved release' } })
        : new Response('ok', { status: 200 });
    };
    const wait = async (ms) => {
      waits.push(ms);
    };
    const failures = await verifyCoverage(['https://a/flaky.js', 'https://a/down.js', 'https://a/bad.js'], {
      respond, wait, concurrency: 1,
    });
    assert.deepEqual(failures, [
      { url: 'https://a/bad.js', status: 404, error: 'Not in an approved release' },
      { url: 'https://a/down.js', status: undefined, error: 'fetch failed (3 attempts)' },
    ]);
    assert.deepEqual(calls, { 'https://a/flaky.js': 3, 'https://a/down.js': 3, 'https://a/bad.js': 1 });
    // Backs off: 2s, then 4s, for each request that keeps failing.
    assert.deepEqual(waits, [2000, 4000, 2000, 4000]);
  });

  it('runs in the release job before semantic-release deploys', () => {
    const workflow = readFileSync(new URL('../.github/workflows/semantic-release.yml', import.meta.url), 'utf8');
    const guard = workflow.indexOf('run: npm run verify-package-coverage');
    assert(guard > 0, 'guard step missing');
    assert(guard < workflow.indexOf('npm run semantic-release'), 'guard must run before the deploy');
  });
});

describe('Scheduled package coverage check', () => {
  const workflow = readFileSync(new URL('../.github/workflows/package-coverage.yml', import.meta.url), 'utf8');

  it('runs the guard on a schedule once verified serving is deployed', () => {
    assert.match(workflow, /^\s+schedule:\s*\n\s+- cron: '[^']+'/m);
    assert.match(workflow, /if: vars\.RELEASE_ENABLED == 'true' \|\| github\.event_name == 'workflow_dispatch'/);
    const step = workflow.slice(workflow.indexOf('- name: Verify package coverage'));
    assert.match(step, /^\s+shell: bash\s*$/m, 'pipefail is needed so tee keeps the exit status');
    assert.match(step, /run: npm run -s verify-package-coverage 2>&1 \| tee coverage\.txt/);
  });

  it('opens or updates one issue when a scheduled check fails', () => {
    const step = workflow.slice(workflow.indexOf('- name: Report failures in an issue'));
    assert.match(step, /if: failure\(\) && github\.event_name == 'schedule'/);
    assert.match(step, /gh issue list .*--state open/);
    assert.match(step, /gh issue comment/);
    assert.match(step, /gh issue create/);
    assert.match(workflow, /issues: write/);
    // Only a new or changed set of refused requests is reported while the issue is open.
    assert.match(step, /marker=\$\(node tools\/package-coverage-issue\.mjs --marker coverage\.txt\)/);
    assert.match(step, /grep -qF -- "\$marker"/);
  });

  const output = [
    '2 of 6 package requests would not be served:',
    '  502 https://rum.hlx.page/.rum/@adobe/helix-rum-enhancer@^2/src/plugins/a11y.js  Release file unavailable: 404',
    '  404 https://rum.hlx-cloudflare.page/.rum/@adobe/helix-rum-js@^1/src/index.js  Unknown release',
    'Release the libraries and run the backfills before deploying (docs/PACKAGE-SERVING.md).',
  ].join('\n');

  it('reports the refused requests, identified by a stable marker', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'coverage-issue-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, 'coverage.txt');
    writeFileSync(file, output);
    assert.deepEqual(refusedRequests(output), [
      '404 https://rum.hlx-cloudflare.page/.rum/@adobe/helix-rum-js@^1/src/index.js',
      '502 https://rum.hlx.page/.rum/@adobe/helix-rum-enhancer@^2/src/plugins/a11y.js',
    ]);
    const { marker } = summarize(file);
    assert.match(marker, /^<!-- package-coverage: [0-9a-f]{16} -->$/);
    const body = issueBody(file, 'https://run/1');
    assert(body.startsWith(`${marker}\n`));
    assert(body.includes('These 2 requests'));
    assert(body.includes('https://run/1'));

    // Same refused set in another order, with different error text: same marker.
    const lines = output.split('\n');
    writeFileSync(file, [lines[0], lines[2].replace('Unknown release', 'x'), lines[1]].join('\n'));
    assert.equal(summarize(file).marker, marker);

    // A different set: a new marker, so it is reported.
    writeFileSync(file, lines.slice(0, 2).join('\n'));
    assert.notEqual(summarize(file).marker, marker);
  });

  it('still reports when the guard produced no results', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'coverage-issue-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const missing = join(dir, 'coverage.txt');
    const body = issueBody(missing, 'https://run/2');
    assert(body.includes('did not report its results'));
    assert(body.includes('(none)'));
    writeFileSync(missing, 'npm ERR! something broke\n');
    assert.equal(summarize(missing).marker, summarize(join(dir, 'absent.txt')).marker);
    assert(issueBody(missing, 'https://run/2').includes('npm ERR! something broke'));
  });
});
