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

const LINUX_CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CHROMIUM = '"Chromium";v="131", "Not_A Brand";v="24"';
const CHROME = '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"';

async function collect(runtime, headerList, body) {
  const headers = new Map([['host', 'www.example.com'], ['user-agent', LINUX_CHROME], ...headerList]);
  const req = postRequest('https://www.example.com/.rum/100', headers, {
    weight: 100, id: 'ch-ua-test', checkpoint: 'top', referer: 'https://www.example.com/', ...body,
  });
  const logs = [];
  const resp = await methods.main(req, {
    runtime: { name: runtime },
    altConsole: { log: (message) => logs.push(message) },
  });
  assert.equal(resp.status, 201);
  return runtime === 'compute-at-edge' ? lastLogMessage[0] : logs[0];
}

describe('Test index - Sec-CH-UA brand class', () => {
  before(async () => {
    const mod = await import('../src/index.mjs');
    Object.keys(mod).forEach((f) => {
      methods[f] = mod[f];
    });
  });

  [
    ['no Sec-CH-UA', [], 'none'],
    ['an unbranded Chromium', [['sec-ch-ua', CHROMIUM]], 'chromium'],
    ['Google Chrome', [['sec-ch-ua', CHROME]], 'branded'],
    ['a malformed Sec-CH-UA', [['sec-ch-ua', 'Chromium']], 'other'],
  ].forEach(([scenario, headers, chUa]) => {
    it(`records ${chUa} in BigQuery for ${scenario}`, async () => {
      const logged = JSON.parse(await collect('compute-at-edge', headers, {}));
      assert.equal(logged.user_agent, 'desktop:linux:blink');
      assert.equal(logged.ch_ua, chUa);
    });
  });

  it('reads the header when the beacon overrides the user agent', async () => {
    const logged = JSON.parse(await collect('compute-at-edge', [['sec-ch-ua', CHROMIUM]], {
      ua: `${LINUX_CHROME} +http://event.hidden`,
    }));
    assert.equal(logged.user_agent, 'bot:hidden');
    assert.equal(logged.ch_ua, 'chromium');
  });

  it('records it on beacons labelled as bots, too', async () => {
    const logged = JSON.parse(await collect('compute-at-edge', [
      ['sec-ch-ua', CHROMIUM],
      ['signature-agent', '"https://chatgpt.com"'],
    ], {}));
    assert.equal(logged.user_agent, 'bot:ai:chatgpt-agent');
    assert.equal(logged.ch_ua, 'chromium');
  });

  it('never stores the raw header', async () => {
    const message = await collect('compute-at-edge', [['sec-ch-ua', CHROME]], {});
    assert(!message.includes('Google Chrome'), message);
    assert(!message.includes('"131"'), message);
  });

  it('does not record it in the console log (Cloudflare, feeds helix-rum-bundler)', async () => {
    const logged = JSON.parse(await collect('cloudflare-workers', [['sec-ch-ua', CHROMIUM]], {}));
    assert.equal(logged.id, 'ch-ua-test');
    assert(!('ch_ua' in logged));
  });
});
