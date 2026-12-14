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
/* eslint-env mocha */
import assert from 'assert';
import { before, describe, it } from 'node:test';
import { lastLogMessage } from '../src/logger.mjs';
import { postRequest } from './request-utils.mjs';

const methods = {};

global.addEventListener = function addEventListener() {};

describe('Test index - ua body field', () => {
  before(async () => {
    const mod = await import('../src/index.mjs');
    Object.keys(mod).forEach((f) => {
      methods[f] = mod[f];
    });
  });

  it('beacon with ua field uses overridden user agent for bot classification', async () => {
    const headers = new Map();
    headers.set('host', 'www.example.com');
    headers.set('user-agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36');

    const body = ({
      weight: 1,
      id: 'webdriver-test',
      checkpoint: 'top',
      ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 +http://navigator.webdriver',
    });

    const req = postRequest('http://www.example.com/.rum/1', headers, body);

    const ctx = { runtime: { name: 'compute-at-edge' } };
    const resp = await methods.main(req, ctx);

    assert.equal(201, resp.status);
    const logged = JSON.parse(lastLogMessage);
    assert.equal('bot:webdriver', logged.user_agent);
  });

  it('beacon with an untrusted-click marker logs bot:untrusted', async () => {
    const headers = new Map();
    headers.set('host', 'www.example.com');
    headers.set('user-agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36');

    const body = ({
      weight: 1,
      id: 'untrusted-click-test',
      checkpoint: 'click',
      ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 +http://event.untrusted',
    });

    const req = postRequest('http://www.example.com/.rum/1', headers, body);

    const ctx = { runtime: { name: 'compute-at-edge' } };
    const resp = await methods.main(req, ctx);

    assert.equal(201, resp.status);
    const logged = JSON.parse(lastLogMessage);
    assert.equal('bot:untrusted', logged.user_agent);
  });

  it('beacon with a hidden-click marker logs bot:hidden', async () => {
    const headers = new Map();
    headers.set('host', 'www.example.com');
    headers.set('user-agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36');

    const body = ({
      weight: 1,
      id: 'hidden-click-test',
      checkpoint: 'click',
      ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 +http://event.hidden',
    });

    const req = postRequest('http://www.example.com/.rum/1', headers, body);

    const ctx = { runtime: { name: 'compute-at-edge' } };
    const resp = await methods.main(req, ctx);

    assert.equal(201, resp.status);
    const logged = JSON.parse(lastLogMessage);
    assert.equal('bot:hidden', logged.user_agent);
  });

  it('beacon without ua field uses real user-agent header', async () => {
    const headers = new Map();
    headers.set('host', 'www.example.com');
    headers.set('user-agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36');

    const body = ({
      weight: 1,
      id: 'normal-browser-test',
      checkpoint: 'top',
    });

    const req = postRequest('http://www.example.com/.rum/1', headers, body);

    const ctx = { runtime: { name: 'compute-at-edge' } };
    const resp = await methods.main(req, ctx);

    assert.equal(201, resp.status);
    const logged = JSON.parse(lastLogMessage);
    assert.equal('desktop:windows:blink', logged.user_agent);
  });

  [
    ['"https://chatgpt.com"', 'bot:ai:chatgpt-agent'],
    ['sig1="https://chatgpt.com"', 'bot:ai:chatgpt-agent'],
    ['"https://muse.ai"', 'bot:ai:meta-agent'],
    ['agent="https://muse.ai", browser="https://browser.example"', 'bot:ai:meta-agent'],
    ['"https://www.meta.com"', 'bot:ai:meta-agent'],
    ['sig1="https://cursorusercontent.com"', 'bot:ai:grok-agent'],
    ['sig1="https://shap-user.parallel.ai"', 'bot:ai:parallel-user'],
    ['"https://web-bot-auth.cloudflare-browser-rendering-085.workers.dev"', 'bot:cloudflare-browser'],
    ['sig1="https://acct.keydirectory.signer.us-east-1.on.aws"', 'bot:ai:agentcore-browser'],
    ['"https://unknown-signer.example"', 'bot'],
  ].forEach(([signatureAgent, expected]) => {
    const windowsUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36';
    const linuxUA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36';

    for (const runtime of ['compute-at-edge', 'cloudflare']) {
      [
        ['header UA', undefined, expected],
        ['browser body UA', linuxUA, expected],
        ['crawler body UA', 'meta-webindexer (+https://www.facebook.com/externalhit_uatext.php)', 'bot:ai:meta-webindexer'],
        ['webdriver body UA', `${linuxUA} +http://navigator.webdriver`, 'bot:webdriver'],
        ['untrusted body UA', `${linuxUA} +http://event.untrusted`, 'bot:untrusted'],
        ['hidden body UA', `${linuxUA} +http://event.hidden`, 'bot:hidden'],
      ].forEach(([scenario, ua, label]) => {
        it(`classifies Signature-Agent ${signatureAgent} on ${runtime}: ${scenario}`, async () => {
          const headers = new Map([
            ['host', 'www.example.com'],
            ['user-agent', windowsUA],
            ['signature-agent', signatureAgent],
          ]);
          const body = {
            weight: 1,
            id: 'cloud-browser-test',
            checkpoint: 'top',
            ...(ua ? { ua } : {}),
          };
          const req = postRequest('http://www.example.com/.rum/1', headers, body);
          const logs = [];
          const ctx = {
            runtime: { name: runtime },
            altConsole: { log: (message) => logs.push(JSON.parse(message)) },
          };
          const resp = await methods.main(req, ctx);

          assert.equal(resp.status, 201);
          const logged = runtime === 'compute-at-edge' ? JSON.parse(lastLogMessage) : logs[0];
          assert.equal(logged.user_agent, label);
        });
      });
    }
  });
});
