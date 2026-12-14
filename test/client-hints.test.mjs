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
import { describe, it } from 'node:test';
import { getSecChUaClass, MAX_SEC_CH_UA_LENGTH, parseSecChUa } from '../src/client-hints.mjs';

// Sec-CH-UA values as sent by real browsers.
const CHROME_131 = '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"';
const CHROME_124 = '"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"';
const CHROME_143 = '"Google Chrome";v="143", "Chromium";v="143", "Not A(Brand";v="24"';
const CHROME_89 = '" Not A;Brand";v="99", "Chromium";v="89", "Google Chrome";v="89"';
const EDGE_131 = '"Microsoft Edge";v="131", "Chromium";v="131", "Not_A Brand";v="24"';
const OPERA_114 = '"Chromium";v="128", "Not;A=Brand";v="24", "Opera";v="114"';
const BRAVE_131 = '"Brave";v="131", "Chromium";v="131", "Not_A Brand";v="24"';
const YANDEX_24 = '"Chromium";v="122", "Not(A:Brand";v="24", "YaBrowser";v="24.4", "Yowser";v="2.5"';
const SAMSUNG_23 = '"Samsung Internet";v="23.0", "Chromium";v="115", "Not/A)Brand";v="99"';
const HEADLESS_131 = '"HeadlessChrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"';
const CHROMIUM_131 = '"Chromium";v="131", "Not_A Brand";v="24"';
const CHROMIUM_141 = '"Chromium";v="141", "Not?A_Brand";v="8"';
const CHROMIUM_127 = '"Not)A;Brand";v="99", "Chromium";v="127"';

describe('parseSecChUa', () => {
  it('returns the brands in order, without parameters', () => {
    assert.deepStrictEqual(parseSecChUa(CHROME_131), ['Google Chrome', 'Chromium', 'Not_A Brand']);
    assert.deepStrictEqual(parseSecChUa(OPERA_114), ['Chromium', 'Not;A=Brand', 'Opera']);
    assert.deepStrictEqual(parseSecChUa(CHROME_89), [' Not A;Brand', 'Chromium', 'Google Chrome']);
    assert.deepStrictEqual(parseSecChUa(YANDEX_24), ['Chromium', 'Not(A:Brand', 'YaBrowser', 'Yowser']);
  });

  it('accepts what RFC 8941 allows in a list of strings', () => {
    const cases = [
      ['"Chromium"', ['Chromium']],
      ['  "Chromium"\t', ['Chromium']],
      ['"Chromium",\t"Other"', ['Chromium', 'Other']],
      ['"Chromium","Other"', ['Chromium', 'Other']],
      ['"Chromium";v=131', ['Chromium']],
      ['"Chromium";v=131.5;full;ok=?1;tok=a/b:c;bin=:AQID:;neg=-1', ['Chromium']],
      ['"Chromium"; v="131"', ['Chromium']],
      ['"A \\"quoted\\" \\\\ brand";v="1"', ['A "quoted" \\ brand']],
      ['""', ['']],
    ];
    for (const [header, brands] of cases) {
      assert.deepStrictEqual(parseSecChUa(header), brands, header);
    }
  });

  it('returns null for headers that do not parse', () => {
    const cases = [
      undefined,
      null,
      42,
      '',
      '   ',
      'Chromium', // token, not a string
      'Chromium;v=131',
      '"Chromium', // unterminated string
      '"Chromium";v="131', // unterminated parameter
      '"Chromium";v="131",', // trailing comma
      '"Chromium";v="131", ', // trailing comma and space
      ', "Chromium"', // leading comma
      '"Chromium",, "Other"', // empty member
      '"Chromium" "Other"', // no separator
      '"Chromium";v="131" ;w=1', // space before a parameter
      '"Chromium";V="131"', // keys are lowercase
      '"Chromium";v=', // parameter without a value
      '"Chromium";v="131"x',
      '("Chromium" "Google Chrome")', // inner list
      '"Chromium", ("Google Chrome")',
      '"Chromium", Google', // token member
      '"Chrömium";v="131"', // not ASCII
      '"Chromium\\x";v="131"', // bad escape
      '"Chromium";v=1234567890123456', // integer too long
      '"Chromium"\n, "Other"',
      `"Chromium";v="1"${', "Chromium";v="1"'.repeat(MAX_SEC_CH_UA_LENGTH / 16)}`,
    ];
    for (const header of cases) {
      assert.strictEqual(parseSecChUa(header), null, JSON.stringify(header));
    }
  });

  it('accepts a header up to the length limit', () => {
    const header = `"Chromium";v="1"${' '.repeat(MAX_SEC_CH_UA_LENGTH - 16)}`;
    assert.strictEqual(header.length, MAX_SEC_CH_UA_LENGTH);
    assert.deepStrictEqual(parseSecChUa(header), ['Chromium']);
  });
});

describe('getSecChUaClass', () => {
  it('is none when the header is absent or empty', () => {
    for (const header of [undefined, null, '', ' ', '\t']) {
      assert.strictEqual(getSecChUaClass(header), 'none', JSON.stringify(header));
    }
  });

  it('is chromium when Chromium is the only brand besides GREASE', () => {
    for (const header of [
      CHROMIUM_131,
      CHROMIUM_141,
      CHROMIUM_127,
      '"Chromium";v="131"',
      '"Chromium"',
      // a header sent twice is combined into one list
      `${CHROMIUM_131}, ${CHROMIUM_131}`,
    ]) {
      assert.strictEqual(getSecChUaClass(header), 'chromium', header);
    }
  });

  it('is branded when Chromium comes with any other brand', () => {
    for (const header of [
      CHROME_131, CHROME_124, CHROME_143, CHROME_89,
      EDGE_131, OPERA_114, BRAVE_131, YANDEX_24, SAMSUNG_23,
      // no allowlist: any other brand counts, headless Chrome included
      HEADLESS_131,
      '"Chromium";v="131", "Some New Browser";v="1"',
      '"Chromium";v="131", "";v="1"',
    ]) {
      assert.strictEqual(getSecChUaClass(header), 'branded', header);
    }
  });

  it('ignores every GREASE variant Chromium has sent', () => {
    for (const grease of [
      ' Not A;Brand', 'Not A(Brand', 'Not-A.Brand', 'Not;A=Brand', 'Not_A Brand',
      'Not)A;Brand', 'Not/A)Brand', 'Not.A/Brand', 'Not?A_Brand', 'Not:A-Brand',
      'Not(A:Brand', 'Not=A?Brand', ';Not A Brand', '(Not(A:Brand',
    ]) {
      const quoted = JSON.stringify(grease);
      assert.strictEqual(getSecChUaClass(`"Chromium";v="131", ${quoted};v="8"`), 'chromium', grease);
      assert.strictEqual(getSecChUaClass(`${quoted};v="99", "Chromium";v="131", "Google Chrome";v="131"`), 'branded', grease);
    }
  });

  it('is other when the header lists no Chromium', () => {
    for (const header of [
      '"Not)A;Brand";v="99"',
      '"Google Chrome";v="131", "Not_A Brand";v="24"',
      '"Firefox";v="133"',
      '"chromium";v="131"', // brands are case-sensitive
      '"Chromium ";v="131"',
    ]) {
      assert.strictEqual(getSecChUaClass(header), 'other', header);
    }
  });

  it('is other when the header is malformed', () => {
    for (const header of [
      'Chromium',
      '"Chromium";v="131",',
      '"Chromium";v="131', // unterminated
      '("Chromium" "Google Chrome")',
      '"Chromium" "Google Chrome"',
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      `"Chromium";v="1"${', "Chromium";v="1"'.repeat(MAX_SEC_CH_UA_LENGTH / 16)}`,
      '"Chromium";v="131", "Brand\'); DROP TABLE cluster;--"x',
    ]) {
      assert.strictEqual(getSecChUaClass(header), 'other', header);
    }
  });
});
