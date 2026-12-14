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

/**
 * A real browser's `Sec-CH-UA` is a short list of three or four brands (well under
 * 200 characters). Anything much longer is not a browser's, and is not parsed.
 */
export const MAX_SEC_CH_UA_LENGTH = 1024;

// RFC 8941 (Structured Field Values) building blocks for a List of String Items
// with parameters, which is what Sec-CH-UA is: `"Brand";v="124", "Other";v="8"`.
const SF_STRING_CHARS = '(?:[\\x20\\x21\\x23-\\x5b\\x5d-\\x7e]|\\\\["\\\\])*';
const SF_KEY = '[a-z*][a-z0-9_.*-]*';
const SF_BARE_ITEM = [
  `"${SF_STRING_CHARS}"`, // string
  '-?(?:[0-9]{1,12}\\.[0-9]{1,3}|[0-9]{1,15})', // decimal or integer
  '[A-Za-z*][A-Za-z0-9!#$%&\'*+.^_`|~:/-]*', // token
  '\\?[01]', // boolean
  ':[A-Za-z0-9+/=]*:', // byte sequence
].join('|');
const SF_PARAMS = `(?:;[ ]*${SF_KEY}(?:=(?:${SF_BARE_ITEM}))?)*`;
const SF_STRING_MEMBER = new RegExp(`"(${SF_STRING_CHARS})"${SF_PARAMS}`, 'y');
const SF_LIST_SEPARATOR = /[ \t]*,[ \t]*/y;

/**
 * Parses a `Sec-CH-UA` header as an RFC 8941 List of String Items and returns the
 * brands in order, without their parameters (the `v` major version is dropped).
 * Members that are not strings (tokens, inner lists) make the whole header invalid,
 * as do syntax errors such as an unterminated string or a trailing comma.
 * @param {string} header the Sec-CH-UA header value
 * @returns {string[]|null} the brands, or null if the header doesn't parse
 */
export function parseSecChUa(header) {
  if (typeof header !== 'string' || header.length > MAX_SEC_CH_UA_LENGTH) {
    return null;
  }
  const input = header.replace(/^[ \t]+|[ \t]+$/g, '');
  if (!input) {
    return null;
  }
  const brands = [];
  let pos = 0;
  while (true) {
    SF_STRING_MEMBER.lastIndex = pos;
    const member = SF_STRING_MEMBER.exec(input);
    if (!member) {
      return null;
    }
    brands.push(member[1].replace(/\\(["\\])/g, '$1'));
    pos = SF_STRING_MEMBER.lastIndex;
    if (pos === input.length) {
      return brands;
    }
    SF_LIST_SEPARATOR.lastIndex = pos;
    if (!SF_LIST_SEPARATOR.exec(input) || SF_LIST_SEPARATOR.lastIndex === input.length) {
      // garbage after a member, or a trailing comma
      return null;
    }
    pos = SF_LIST_SEPARATOR.lastIndex;
  }
}

/**
 * Chromium adds a GREASE brand with a varying name to keep servers from relying on
 * the list's exact content: `Not)A;Brand`, `Not_A Brand`, `Not/A)Brand`, ` Not A;Brand`…
 * @param {string} brand a brand from Sec-CH-UA
 * @returns {boolean} true if the brand is a GREASE entry
 */
function isGreaseBrand(brand) {
  return brand.includes('Not') && brand.includes('Brand');
}

/**
 * Derives a low-cardinality class from the `Sec-CH-UA` client hint, so that the
 * raw header (brands and major versions, which add fingerprinting surface) never
 * needs to be stored:
 *
 * - `none`: the header is absent or empty
 * - `chromium`: `Chromium` is the only brand besides GREASE (an unbranded build)
 * - `branded`: `Chromium` plus any other brand (Google Chrome, Microsoft Edge, Opera,
 *   Brave, Samsung Internet, …); any non-GREASE brand counts, there is no allowlist
 * - `other`: the header is present but doesn't parse, or doesn't list `Chromium`
 *
 * @param {string} header the Sec-CH-UA header value
 * @returns {'none'|'chromium'|'branded'|'other'} the brand class
 */
export function getSecChUaClass(header) {
  if (typeof header !== 'string' || !header.trim()) {
    return 'none';
  }
  const brands = parseSecChUa(header)?.filter((brand) => !isGreaseBrand(brand));
  if (!brands || !brands.includes('Chromium')) {
    return 'other';
  }
  return brands.every((brand) => brand === 'Chromium') ? 'chromium' : 'branded';
}
