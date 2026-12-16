#!/usr/bin/env node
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

// `npm run deploy`: build and deploy to Fastly (c@e), then Cloudflare, one hedy run per
// target, each retried once after a pause. A single hedy run for both targets stopped at the
// first error, so one transient Cloudflare upload failure (3.7.1: "An unknown error has
// occurred") left Fastly on the new release and Cloudflare on the old one, and rerunning the
// release job can't fix that, because the version is already tagged. A target that still
// fails stops the deploy; Cloudflare isn't deployed when Fastly failed.
//
// The credentials come from the environment (release job: production; deploy-ci.yml: CI)
// and are passed to hedy as arguments, never printed.
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export const TARGETS = ['c@e', 'cloudflare'];

// What each target needs from the environment (hedy's own ready() checks); the defaults are
// the production service and worker, as in the previous deploy script. The Cloudflare email
// is optional with an API token, so it's passed only when set.
const REQUIRED = {
  'c@e': ['HLX_FASTLY_AUTH'],
  cloudflare: ['HLX_CLOUDFLARE_ACCOUNT', 'HLX_CLOUDFLARE_AUTH'],
};

export function hedyArgs(target, env) {
  const missing = REQUIRED[target].filter((name) => !env[name]);
  if (missing.length) {
    throw new Error(`deploy: ${target} needs ${missing.join(', ')}`);
  }
  const name = ['--name', env.HLX_CLOUDFLARE_NAME || 'helix-rum-collector-prod'];
  const email = env.HLX_CLOUDFLARE_EMAIL ? ['--cloudflare-email', env.HLX_CLOUDFLARE_EMAIL] : [];
  const credentials = target === 'c@e'
    ? ['--fastly-auth', env.HLX_FASTLY_AUTH, '--compute-service-id', env.HLX_FASTLY_SVC || '5Qir8H8bLeaRuldIp9TWq4']
    : [...email, '--cloudflare-account-id', env.HLX_CLOUDFLARE_ACCOUNT, '--cloudflare-auth', env.HLX_CLOUDFLARE_AUTH];
  return ['--build', '--verbose', '--deploy', '--target', target, ...credentials, ...name];
}

// The exit code, or why there is none: hedy couldn't be started, or was killed by a signal.
export function outcome({ status, signal, error }) {
  if (error) {
    return `could not run hedy: ${error.message}`;
  }
  return status === null ? `killed by ${signal}` : status;
}

const runHedy = (args, env) => outcome(spawnSync('hedy', args, { stdio: 'inherit', env }));
const describe = (result) => (typeof result === 'number' ? `exit ${result}` : result);

export async function deploy({
  env = process.env,
  run = runHedy,
  sleep = (ms) => delay(ms),
  log = (message) => process.stderr.write(`${message}\n`),
  attempts = 2,
  retryDelayMs = 30 * 1000,
} = {}) {
  // Check every target's environment before deploying any.
  const plan = TARGETS.map((target) => ({ target, args: hedyArgs(target, env) }));
  for (const { target, args } of plan) {
    for (let attempt = 1; ; attempt += 1) {
      log(`deploy: ${target}, attempt ${attempt} of ${attempts}`);
      // eslint-disable-next-line no-await-in-loop
      const status = await run(args, env);
      if (status === 0) {
        log(`deploy: ${target} deployed`);
        break;
      }
      if (attempt >= attempts) {
        throw new Error(`deploy: ${target} failed ${attempts} times (${describe(status)})${target === 'cloudflare' ? '; Fastly is already on this release' : ''}`);
      }
      log(`deploy: ${target} failed (${describe(status)}), retrying in ${retryDelayMs / 1000}s`);
      // eslint-disable-next-line no-await-in-loop
      await sleep(retryDelayMs);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  deploy().catch((e) => {
    process.stderr.write(`${e.message}\n`);
    process.exit(1);
  });
}
