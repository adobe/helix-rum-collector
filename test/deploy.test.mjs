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
import { readFileSync } from 'fs';
import { describe, it } from 'node:test';
import {
  TARGETS, deploy, hedyArgs, outcome,
} from '../tools/deploy.mjs';

const env = {
  HLX_FASTLY_AUTH: 'fastly-secret',
  HLX_CLOUDFLARE_EMAIL: 'deploy@example.com',
  HLX_CLOUDFLARE_ACCOUNT: 'cf-account',
  HLX_CLOUDFLARE_AUTH: 'cloudflare-secret',
};

// A fake hedy: `results[target]` is the list of exit codes of its successive runs.
function world(results) {
  const runs = [];
  const logs = [];
  const sleeps = [];
  const run = async (args) => {
    const target = args[args.indexOf('--target') + 1];
    runs.push(target);
    return results[target].shift() ?? 0;
  };
  return {
    runs,
    logs,
    sleeps,
    options: {
      env, run, log: (m) => logs.push(m), sleep: async (ms) => { sleeps.push(ms); },
    },
  };
}

describe('deploy (tools/deploy.mjs)', () => {
  it('is what npm run deploy runs, after the spider list', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    assert.equal(pkg.scripts.deploy, 'node tools/deploy.mjs');
    assert.equal(pkg.scripts.predeploy, 'node tools/spider-list.js');
    assert.deepEqual(TARGETS, ['c@e', 'cloudflare']);
  });

  it('passes each target only its own credentials, with the production defaults', () => {
    assert.deepEqual(hedyArgs('c@e', env), [
      '--build', '--verbose', '--deploy', '--target', 'c@e',
      '--fastly-auth', 'fastly-secret', '--compute-service-id', '5Qir8H8bLeaRuldIp9TWq4',
      '--name', 'helix-rum-collector-prod',
    ]);
    assert.deepEqual(hedyArgs('cloudflare', env), [
      '--build', '--verbose', '--deploy', '--target', 'cloudflare',
      '--cloudflare-email', 'deploy@example.com', '--cloudflare-account-id', 'cf-account',
      '--cloudflare-auth', 'cloudflare-secret', '--name', 'helix-rum-collector-prod',
    ]);
    // The email is optional with an API token: omitted when unset.
    const noEmail = hedyArgs('cloudflare', { ...env, HLX_CLOUDFLARE_EMAIL: '' });
    assert.ok(!noEmail.includes('--cloudflare-email'));
    assert.equal(noEmail[noEmail.indexOf('--cloudflare-auth') + 1], 'cloudflare-secret');
    // deploy-ci.yml's CI service and worker.
    const ci = hedyArgs('c@e', { ...env, HLX_FASTLY_SVC: 'ci-service', HLX_CLOUDFLARE_NAME: 'helix-rum-collector-ci' });
    assert.equal(ci[ci.indexOf('--compute-service-id') + 1], 'ci-service');
    assert.equal(ci[ci.indexOf('--name') + 1], 'helix-rum-collector-ci');
  });

  it('deploys Fastly, then Cloudflare', async () => {
    const w = world({ 'c@e': [0], cloudflare: [0] });
    await deploy(w.options);
    assert.deepEqual(w.runs, ['c@e', 'cloudflare']);
    assert.deepEqual(w.sleeps, []);
  });

  it('retries a failed target once, after 30 seconds', async () => {
    const w = world({ 'c@e': [0], cloudflare: [1, 0] });
    await deploy(w.options);
    assert.deepEqual(w.runs, ['c@e', 'cloudflare', 'cloudflare']);
    assert.deepEqual(w.sleeps, [30000]);
    assert.ok(w.logs.includes('deploy: cloudflare failed (exit 1), retrying in 30s'), w.logs.join('\n'));
  });

  it('fails after the second attempt, and skips Cloudflare when Fastly failed', async () => {
    const cf = world({ 'c@e': [0], cloudflare: [1, 1] });
    await assert.rejects(deploy(cf.options), /cloudflare failed 2 times \(exit 1\); Fastly is already on this release/);
    assert.deepEqual(cf.runs, ['c@e', 'cloudflare', 'cloudflare']);
    const fastly = world({ 'c@e': [1, 1], cloudflare: [0] });
    await assert.rejects(deploy(fastly.options), /c@e failed 2 times \(exit 1\)$/);
    assert.deepEqual(fastly.runs, ['c@e', 'c@e']);
  });

  it('says why hedy has no exit code: not started, or killed', async () => {
    assert.equal(outcome({ status: 0, signal: null }), 0);
    assert.equal(outcome({ status: 2, signal: null }), 2);
    assert.equal(outcome({ status: null, signal: 'SIGKILL' }), 'killed by SIGKILL');
    assert.equal(outcome({ status: null, signal: null, error: new Error('spawnSync hedy ENOENT') }), 'could not run hedy: spawnSync hedy ENOENT');
    const w = world({ 'c@e': ['killed by SIGTERM', 'could not run hedy: spawnSync hedy ENOENT'], cloudflare: [] });
    await assert.rejects(deploy(w.options), /c@e failed 2 times \(could not run hedy: spawnSync hedy ENOENT\)$/);
    assert.ok(w.logs.includes('deploy: c@e failed (killed by SIGTERM), retrying in 30s'), w.logs.join('\n'));
  });

  it('checks every target\'s environment before deploying any, and never logs credentials', async () => {
    const w = world({ 'c@e': [0], cloudflare: [0] });
    await assert.rejects(
      deploy({ ...w.options, env: { ...env, HLX_CLOUDFLARE_AUTH: '' } }),
      /cloudflare needs HLX_CLOUDFLARE_AUTH/,
    );
    assert.deepEqual(w.runs, []);
    const ok = world({ 'c@e': [1, 0], cloudflare: [0] });
    await deploy(ok.options);
    ['fastly-secret', 'cloudflare-secret'].forEach((secret) => assert.ok(!ok.logs.join('\n').includes(secret)));
  });
});
