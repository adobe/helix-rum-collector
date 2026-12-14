/*
 * Copyright 2023 Adobe. All rights reserved.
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
import { it, describe } from 'node:test';
import { ConsoleLogger } from '../src/console-logger.mjs';

describe('Test Console Logger', () => {
  it('log to RUM', () => {
    const headers = new Map();
    headers.set('x-forwarded-host', 'www.foo.com');
    headers.set('host', 'www.acme.com');
    const url = new URL('http://www.foo.com/testing123');

    const req = { headers, url };

    const logged = [];
    const testLogger = {
      log: (...args) => logged.push(args),
    };
    const cl = new ConsoleLogger(req, testLogger);

    const myJSON = { foo: ['b', 'ar'] };
    cl.logRUM(
      myJSON,
      'someid',
      100,
      'http://www.foo.com/referer',
      67,
      'loadresource',
      'http://www.foo.com/target',
      'http://www.foo.com/source',
      11,
    );

    assert.equal(logged.length, 1);
    const ld = JSON.parse(logged[0]);
    assert(ld.time.toString().endsWith('0011'));
    assert.equal(ld.host, 'www.foo.com');
    assert.equal(ld.url.toString(), 'http://www.foo.com/referer');
    assert.equal(ld.weight, 100);
    assert.equal(ld.generation, 67);
    assert.equal(ld.checkpoint, 'loadresource');
    assert.equal(ld.target.toString(), 'http://www.foo.com/target');
    assert.equal(ld.source.toString(), 'http://www.foo.com/source');
    assert.equal(ld.id, 'someid');
    assert.deepEqual(ld.foo, ['b', 'ar']);
  });

  it('log to RUM 2', () => {
    const headers = new Map();
    headers.set('host', 'www.acme.com');
    const url = new URL('http://www.foo.com/testing123');

    const req = { headers, url };

    const logged = [];
    const testLogger = {
      log: (...args) => logged.push(args),
    };
    const cl = new ConsoleLogger(req, testLogger);

    cl.logRUM({}, 'id123', 1, undefined, 42, 'top');
    cl.logRUM({}, 'id123', 1, undefined, 42, 'invalid-checkpoint-not-logged');
    cl.logRUM({}, 'id123', 9, undefined, 42, 'top'); // invalid weight
    cl.logRUM({}, 'id123', 'foo', undefined, 42, 'top'); // really invalid weight
    assert.equal(logged.length, 1);
    const ld = JSON.parse(logged[0]);

    assert.equal(ld.host, 'www.acme.com');
    assert.equal(ld.url.toString(), 'http://www.foo.com/testing123');
    assert.equal(ld.weight, 1);
    assert.equal(ld.generation, 42);
    assert.equal(ld.checkpoint, 'top');
    assert.equal(ld.id, 'id123');
  });

  it('Skip invalid page URLs', () => {
    const headers = new Map();
    headers.set('host', 'www.acme.com');
    headers.set('referer', 'https://www.acme.com/');
    const req = { headers, url: 'https://rum.hlx.page/.rum/1' };

    const logged = [];
    const testLogger = {
      log: (...args) => logged.push(args),
    };
    const cl = new ConsoleLogger(req, testLogger);

    cl.logRUM({}, 'id123', 1, '-1 OR 2+547-547-1=0+0+0+1', 42, 'top');
    cl.logRUM({}, 'id123', 1, '@@ph9Pz', 42, 'top');
    cl.logRUM({}, 'id123', 1, 'https://www.acme.com/page', 42, 'top');
    assert.equal(logged.length, 1);
    const ld = JSON.parse(logged[0]);
    assert.equal(ld.url, 'https://www.acme.com/page');
  });

  it('does not record the Sec-CH-UA brand class, which helix-rum-bundler would copy into bundles', () => {
    const headers = new Map();
    headers.set('sec-ch-ua', '"Chromium";v="131", "Not_A Brand";v="24"');
    const logged = [];
    const cl = new ConsoleLogger({ headers, url: 'https://www.foo.com/.rum/1' }, { log: (msg) => logged.push(msg) });
    cl.logRUM({}, 'chua', 100, 'https://www.foo.com/page', undefined, 'top');

    assert.equal(logged.length, 1);
    assert.equal(JSON.parse(logged[0]).id, 'chua');
    assert(!('ch_ua' in JSON.parse(logged[0])));
    assert(!logged[0].includes('Chromium'), logged[0]);
  });
});
