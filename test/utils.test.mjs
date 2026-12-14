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
import {
  cleanurl,
  extractAdobeRoutingInfo,
  getForwardedHost,
  getHostname,
  getMaskedUserAgent,
  getSubsystem,
  isValidCheckpoint,
  isValidId,
  isValidPageUrl,
  getPageUrl,
  maskTime,
  parseSignatureAgent,
  sourceTargetValidator,
  bloatControl,
  backendSuffix,
} from '../src/utils.mjs';

import knownUserAgents from './fixtures/user-agents.json' with { type: 'json' };

describe('Test Utils', () => {
  it('Bloat control', () => {
    assert.equal('{}', bloatControl({}));
    assert.equal('[]', bloatControl([]));
    assert.equal('{"lorem":"Lorem ipsum dolor sit amet, consectetur adipiscing elit. Praesent ac molestie ex. Suspendisse a imperdiet enim. Nulla tempor, tellus volutpat dictum auctor, purus justo consequat felis, sit amet condimentum odio urna ornare dolor. Pellentesque eget ultrices libero. Suspendisse quis diam eu augue consectetur lobortis at et leo. Quisque efficitur sit amet sem id aliquet. In hac habitasse platea dictumst. Maecenas sed orci tincidunt, tempus diam lobortis, egestas nibh. Nulla arcu purus, fermentum vitae augue vel, sodales porttitor arcu. Quisque iaculis porttitor lectus, id rhoncus arcu sollicitudin lobortis.\\n\\nMauris massa leo, feugiat ac congue sit amet, auctor id arcu. Orci varius natoque penatibus et magnis dis parturient montes, nascetur ridiculus mus. Vestibulum hendrerit urna sit amet quam accumsan consequat quis id diam. Morbi scelerisque a diam in mollis. Ut at convallis diam, a accumsan sem. Curabitur molestie sem nec orci mattis, ut convallis metus pellentesque. Morbi vitae erat felis. Curabitur purus n…"}', bloatControl({
      lorem: `Lorem ipsum dolor sit amet, consectetur adipiscing elit. Praesent ac molestie ex. Suspendisse a imperdiet enim. Nulla tempor, tellus volutpat dictum auctor, purus justo consequat felis, sit amet condimentum odio urna ornare dolor. Pellentesque eget ultrices libero. Suspendisse quis diam eu augue consectetur lobortis at et leo. Quisque efficitur sit amet sem id aliquet. In hac habitasse platea dictumst. Maecenas sed orci tincidunt, tempus diam lobortis, egestas nibh. Nulla arcu purus, fermentum vitae augue vel, sodales porttitor arcu. Quisque iaculis porttitor lectus, id rhoncus arcu sollicitudin lobortis.

Mauris massa leo, feugiat ac congue sit amet, auctor id arcu. Orci varius natoque penatibus et magnis dis parturient montes, nascetur ridiculus mus. Vestibulum hendrerit urna sit amet quam accumsan consequat quis id diam. Morbi scelerisque a diam in mollis. Ut at convallis diam, a accumsan sem. Curabitur molestie sem nec orci mattis, ut convallis metus pellentesque. Morbi vitae erat felis. Curabitur purus nulla, tempus non arcu ut, convallis euismod justo. Etiam hendrerit risus ligula, a mattis libero placerat eu. Proin interdum elit quam. In sit amet dictum sapien. Duis tempor vulputate tellus. Nam fermentum ligula a nibh facilisis, et eleifend mi euismod.

Pellentesque viverra id magna vel varius. Lorem ipsum dolor sit amet, consectetur adipiscing elit. Donec porta quis mauris sit amet aliquet. Duis non nulla sed metus sagittis condimentum. Nam rhoncus, risus et gravida tempus, nibh diam pellentesque tellus, vel accumsan arcu nibh in lorem. Pellentesque eu semper ipsum, ac lacinia ante. Phasellus neque urna, laoreet eu purus id, interdum tristique turpis. Nulla pretium fermentum elit non tristique. Aliquam ut orci elit. Vestibulum ante ipsum primis in faucibus orci luctus et ultrices posuere cubilia curae; Sed a pulvinar urna. Nunc vel augue ultrices, aliquet sapien eget, ornare sem. Etiam sagittis porttitor arcu vitae tristique. Praesent tempus neque ac vehicula viverra. Donec justo nibh, faucibus a rhoncus nec.`,
    }));

    assert.equal('{"LCP":1234,"INP":2345,"CLS":0.789,"TTFB":1234}', bloatControl({
      LCP: 1234.5678,
      INP: 2345.6789,
      CLS: 0.7890,
      TTFB: 1234.5678,
    }));

    // what is neither a string nor a number nor an array nor an object gets stringified as is
    assert.equal('true', bloatControl(true));
  });

  it('Mask the time', () => {
    const now = Date.now();
    const nearestHour = Math.floor(now / 3600000) * 3600000;
    const timePadding = 12345;

    assert.equal(nearestHour + timePadding, maskTime(now, timePadding));
  });

  it('Mask the time if timepadding is a string', () => {
    const now = Date.now();
    const nearestHour = Math.floor(now / 3600000) * 3600000;
    const timePadding = '12345';

    assert.equal(nearestHour + 12345, maskTime(now, timePadding));
  });

  it('Limit the masked time', () => {
    const now = Date.now();
    const nearestHour = Math.floor(now / 3600000) * 3600000;
    const timePadding = (24 * 3600000) + 789;

    assert.equal(nearestHour + (24 * 3600000), maskTime(now, timePadding));
  });

  it('Use current second if padding is missing', () => {
    const sometime = new Date(2023, 8, 6, 15, 45, 27, 999);

    const expectedTime = new Date(2023, 8, 6, 15, 0, 27, 999).getTime();
    const masked = maskTime(sometime);
    assert.equal(expectedTime, masked);
  });

  it('Use current second if padding is not a number', () => {
    const sometime = new Date(2023, 8, 6, 15, 45, 27, 999);

    const expectedTime = new Date(2023, 8, 6, 15, 0, 27, 999).getTime();
    const masked = maskTime(sometime, 'hello');
    assert.equal(expectedTime, masked);
  });

  function getUserAgentHeaders(ua) {
    const headers = new Map();
    headers.set('user-agent', ua);
    return headers;
  }

  it('Mask user agent', () => {
    assert.equal('bot:monitoring', getMaskedUserAgent(new Map().set('x-newrelic-id', 'VQcPU1ZQGwYEXVZUBwY=')));

    assert.equal('undefined', getMaskedUserAgent(new Map()));
    assert.equal('undefined', getMaskedUserAgent());
  });

  describe('Mask and classify user agents', () => {
    knownUserAgents.forEach(({ desc, ua, expected }) => {
      it(`${desc}: classified as "${expected}"`, () => {
        assert.equal(getMaskedUserAgent(getUserAgentHeaders(ua)), expected);
      });
    });
  });

  describe('Classifies beacon-level automation markers', () => {
    const realUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

    it('webdriver-annotated UA is bot:webdriver', () => {
      assert.equal('bot:webdriver', getMaskedUserAgent(getUserAgentHeaders(`${realUA} +http://navigator.webdriver`)));
    });

    it('untrusted-click UA is bot:untrusted', () => {
      assert.equal('bot:untrusted', getMaskedUserAgent(getUserAgentHeaders(`${realUA} +http://event.untrusted`)));
    });

    it('hidden-click UA is bot:hidden', () => {
      assert.equal('bot:hidden', getMaskedUserAgent(getUserAgentHeaders(`${realUA} +http://event.hidden`)));
    });

    it('all three still classify as bot, so existing bot filters keep matching', () => {
      ['+http://navigator.webdriver', '+http://event.untrusted', '+http://event.hidden'].forEach((marker) => {
        assert.ok(getMaskedUserAgent(getUserAgentHeaders(`${realUA} ${marker}`)).startsWith('bot'));
      });
    });

    it('does not shadow a real crawler category', () => {
      assert.equal('bot:search', getMaskedUserAgent(getUserAgentHeaders('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)')));
    });

    it('leaves an unmarked human UA alone', () => {
      assert.equal('desktop:windows:blink', getMaskedUserAgent(getUserAgentHeaders(realUA)));
    });
  });

  [
    ['https://chatgpt.com', 'bot:ai:chatgpt-agent'],
    ['https://muse.ai', 'bot:ai:meta-agent'],
    ['https://www.meta.com', 'bot:ai:meta-agent'],
    ['https://cursorusercontent.com', 'bot:ai:grok-agent'],
    ['https://shap-user.parallel.ai', 'bot:ai:parallel-user'],
    ['https://web-bot-auth.cloudflare-browser-rendering-085.workers.dev', 'bot:cloudflare-browser'],
  ].forEach(([origin, expected]) => {
    describe(`Classifies the self-declared cloud browser ${origin}`, () => {
      const cloudUA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36';
      const signatureAgent = `"${origin}"`;

      it('uses Signature-Agent rather than a Chrome version or platform fingerprint', () => {
        [
          cloudUA,
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36',
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/180.0.0.0 Safari/537.36',
        ].forEach((ua) => {
          const headers = getUserAgentHeaders(ua).set('signature-agent', signatureAgent);
          assert.equal(getMaskedUserAgent(headers), expected);
        });
      });

      it('can classify the declaration without a user-agent, but does not authenticate it', () => {
        assert.equal(getMaskedUserAgent(new Map([['signature-agent', signatureAgent]])), expected);
      });

      it('does not classify an ordinary Chrome UA as an AI agent', () => {
        assert.equal(getMaskedUserAgent(getUserAgentHeaders(cloudUA)), 'desktop:linux:blink');
      });

      it('does not infer identity from an empty signature agent', () => {
        ['', ' '].forEach((agent) => {
          const headers = getUserAgentHeaders(cloudUA).set('signature-agent', agent);
          assert.equal(getMaskedUserAgent(headers), 'desktop:linux:blink', JSON.stringify(agent));
        });
      });

      it('classifies unknown, malformed, or lookalike signature agents as a generic bot', () => {
        [
          origin,
          `"${origin}/"`,
          `"${origin.replace('https:', 'http:')}"`,
          `"${origin.toUpperCase()}"`,
          `"${origin}.example.org"`,
          `"${origin}@example.org"`,
          '"https://example.org"',
          '"https://meta.com"',
          '"https://www.muse.ai"',
          `${signatureAgent}, "https://example.org"`,
          '"https://muse.ai", "https://www.meta.com"',
          `${signatureAgent};foo=bar`,
        ].forEach((agent) => {
          const headers = getUserAgentHeaders(cloudUA).set('signature-agent', agent);
          assert.equal(getMaskedUserAgent(headers), 'bot', agent);
        });
      });

      it('accepts the Structured Fields dictionary form of the header', () => {
        [
          `sig1=${signatureAgent}`,
          `agent=${signatureAgent}`,
          ` sig1=${signatureAgent} `,
          `agent=${signatureAgent}, browser="https://browser.example"`,
          `browser="https://browser.example",agent=${signatureAgent}`,
          `sig1=${signatureAgent}, sig2=?1`,
          `sig1="https://example.org", sig1=${signatureAgent}`,
        ].forEach((agent) => {
          const headers = getUserAgentHeaders(cloudUA).set('signature-agent', agent);
          assert.equal(getMaskedUserAgent(headers), expected, agent);
        });
      });

      it('ignores dictionary members that are not plain strings, but still flags a bot', () => {
        [
          `sig1=${signatureAgent};type=directory`,
          `sig1=${signatureAgent}, sig1="https://example.org"`,
          `sig1=${origin}`,
          'sig1',
          `sig1=(${signatureAgent})`,
          `sig1=${signatureAgent},`,
          `SIG1=${signatureAgent}`,
          `sig1="${origin}.example.org"`,
          `sig1=${signatureAgent} sig2="https://example.org"`,
        ].forEach((agent) => {
          const headers = getUserAgentHeaders(cloudUA).set('signature-agent', agent);
          assert.equal(getMaskedUserAgent(headers), 'bot', agent);
        });
      });

      it('does not infer identity from signature metadata alone', () => {
        const headers = getUserAgentHeaders(cloudUA)
          .set('signature', 'sig1=:dGVzdA==:')
          .set('signature-input', 'sig1=("@authority" "@method");tag="web-bot-auth"');
        assert.equal(getMaskedUserAgent(headers), 'desktop:linux:blink');
      });

      it('preserves the more specific beacon-level automation markers', () => {
        ['webdriver', 'untrusted', 'hidden'].forEach((marker) => {
          const token = marker === 'webdriver' ? 'navigator.webdriver' : `event.${marker}`;
          const headers = getUserAgentHeaders(`${cloudUA} +http://${token}`)
            .set('signature-agent', signatureAgent);
          assert.equal(getMaskedUserAgent(headers), `bot:${marker}`);
        });
      });

      it('preserves existing UA-based bot labels, including meta-webindexer', () => {
        knownUserAgents.filter((agent) => agent.expected.startsWith('bot')).forEach((agent) => {
          const headers = getUserAgentHeaders(agent.ua).set('signature-agent', signatureAgent);
          assert.equal(getMaskedUserAgent(headers), agent.expected, agent.desc);
        });
      });

      it('preserves CloudFront and monitoring header precedence', () => {
        [
          ['CloudFront-Is-Desktop-Viewer', 'true', 'desktop'],
          ['CloudFront-Is-Mobile-Viewer', 'true', 'mobile'],
          ['CloudFront-Is-SmartTV-Viewer', 'true', 'desktop'],
          ['CloudFront-Is-Tablet-Viewer', 'true', 'mobile'],
          ['x-newrelic-id', 'test', 'bot:monitoring'],
        ].forEach(([header, value, label]) => {
          const headers = getUserAgentHeaders(cloudUA)
            .set('signature-agent', signatureAgent).set(header, value);
          assert.equal(getMaskedUserAgent(headers), label);
        });
      });
    });
  });

  it('classifies any other signed agent as a generic bot', () => {
    const windowsUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36';
    [
      '"https://d3sqdbcybbdvkr.cloudfront.net"',
      'sig1="https://ecp.yusercontent.com"',
      '"https://web-bot-auth-crawl.cloudflare-browser-rendering-085.workers.dev"',
      '"https://web-bot-auth.cloudflare-browser-rendering-086.workers.dev"',
      '"https://parallel.ai"',
      '"https://shap.parallel.ai"',
    ].forEach((agent) => {
      const headers = getUserAgentHeaders(windowsUA).set('signature-agent', agent);
      assert.equal(getMaskedUserAgent(headers), 'bot', agent);
    });
  });

  describe('Classifies AgentCore Browser signed sessions by key directory host', () => {
    const linuxUA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36';
    const label = (agent) => getMaskedUserAgent(getUserAgentHeaders(linuxUA).set('signature-agent', agent));

    it('matches any account and region', () => {
      [
        '"https://a1b2c3d4e5.keydirectory.signer.us-east-1.on.aws"',
        'sig1="https://0123456789abcdef.keydirectory.signer.eu-central-1.on.aws"',
        'sig1="https://acct-42.keydirectory.signer.ap-southeast-2.on.aws/"',
        'sig1="https://acct-42.keydirectory.signer.ap-southeast-2.on.aws:443"',
        'sig1="HTTPS://ACCT-42.KEYDIRECTORY.SIGNER.AP-SOUTHEAST-2.ON.AWS"',
        'sig1="https://acct-42.keydirectory.signer.us-west-2.on.aws/.well-known/http-message-signatures-directory"',
        'agent="https://example.org", browser="https://acct.keydirectory.signer.us-east-1.on.aws"',
      ].forEach((agent) => assert.equal(label(agent), 'bot:ai:agentcore-browser', agent));
    });

    it('does not match lookalike hosts, schemes, or paths', () => {
      [
        '"https://x.keydirectory.signer.y.on.aws.evil.com"',
        '"https://x.keydirectory.signer.y.on.aws.evil.com/"',
        '"https://evil.com/x.keydirectory.signer.y.on.aws"',
        '"https://evil.com/?u=https://x.keydirectory.signer.y.on.aws"',
        '"https://x.keydirectory.signer.y.on.aws@evil.com"',
        '"https://evilx.keydirectory.signer.y.on.aws.com"',
        '"http://x.keydirectory.signer.y.on.aws"',
        '"wss://x.keydirectory.signer.y.on.aws"',
        '"x.keydirectory.signer.y.on.aws"',
        '"//x.keydirectory.signer.y.on.aws"',
        '"https://keydirectory.signer.y.on.aws"',
        '"https://.keydirectory.signer.y.on.aws"',
        '"https://a.b.keydirectory.signer.y.on.aws"',
        '"https://x.keydirectory.signer.on.aws"',
        '"https://x.keydirectory.signer.y.z.on.aws"',
        '"https://x.keydirectory.signer.y.on.aws.evil"',
        '"https://x_y.keydirectory.signer.y.on.aws"',
        '"https://x-keydirectory.signer.y.on.aws"',
        '"https://x.keydirectory.signer.y.on-aws"',
        '"https://x.keydirectoryxsignerxy.on.aws"',
        '"https://x.keydirectory.signer.y.on.aws:8443"',
        '"https://user@x.keydirectory.signer.y.on.aws"',
        '"https://:secret@x.keydirectory.signer.y.on.aws"',
        '"https://x.keydirectory.signer.y.on.aws\\.evil.com"',
        '"https://[::1]"',
        'sig1="https://x.keydirectory.signer.y.on.aws";type=directory',
      ].forEach((agent) => assert.equal(label(agent), 'bot', agent));
    });

    it('prefers a named agent over the AgentCore Browser it drives', () => {
      const agentcore = '"https://acct.keydirectory.signer.us-east-1.on.aws"';
      [
        [`browser=${agentcore}, agent="https://chatgpt.com"`, 'bot:ai:chatgpt-agent'],
        [`agent="https://cursorusercontent.com", browser=${agentcore}`, 'bot:ai:grok-agent'],
      ].forEach(([agent, expected]) => assert.equal(label(agent), expected, agent));
    });
  });

  it('prefers a named agent over the cloud browser it drives', () => {
    const windowsUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36';
    const cf = '"https://web-bot-auth.cloudflare-browser-rendering-085.workers.dev"';
    [
      [`browser=${cf}, agent="https://chatgpt.com"`, 'bot:ai:chatgpt-agent'],
      [`agent="https://example.org", browser=${cf}`, 'bot:cloudflare-browser'],
      [`browser=${cf}, agent="https://cursorusercontent.com"`, 'bot:ai:grok-agent'],
    ].forEach(([agent, expected]) => {
      const headers = getUserAgentHeaders(windowsUA).set('signature-agent', agent);
      assert.equal(getMaskedUserAgent(headers), expected, agent);
    });
  });

  describe('parseSignatureAgent', () => {
    it('parses the legacy string form', () => {
      assert.deepEqual(parseSignatureAgent('"https://a.example"'), ['https://a.example']);
      assert.deepEqual(parseSignatureAgent('"https://a.example/\\"q\\""'), ['https://a.example/"q"']);
    });

    it('parses dictionary members, last duplicate wins', () => {
      assert.deepEqual(
        parseSignatureAgent('a="https://a.example", b="https://b.example";x=1, c=?0, d=tok, a="https://c.example"'),
        ['https://c.example'],
      );
      assert.deepEqual(
        parseSignatureAgent('agent="https://a.example",\tbrowser="https://b.example"'),
        ['https://a.example', 'https://b.example'],
      );
    });

    it('returns no agents for missing or malformed headers', () => {
      [undefined, null, '', ' ', ',', 'a="x",', '"a", "b"', '"a";x=1', 'https://a.example', 'a=("x")', 'A="x"']
        .forEach((header) => assert.deepEqual(parseSignatureAgent(header), [], String(header)));
    });
  });

  it('Mask user agent CloudFront', () => {
    const hm1 = new Map();
    hm1.set('CloudFront-Is-Desktop-Viewer', 'true');
    assert.equal('desktop', getMaskedUserAgent(hm1));

    const hm2 = new Map();
    hm2.set('CloudFront-Is-Mobile-Viewer', 'true');
    assert.equal('mobile', getMaskedUserAgent(hm2));

    const hm3 = new Map();
    hm3.set('CloudFront-Is-SmartTV-Viewer', 'true');
    assert.equal('desktop', getMaskedUserAgent(hm3));

    const hm4 = new Map();
    hm4.set('CloudFront-Is-Tablet-Viewer', 'true');
    assert.equal('mobile', getMaskedUserAgent(hm4));
  });

  it('Cleaning of URLs', () => {
    // Basic URL cleaning - fragments, query strings, credentials
    assert.equal('http://foo.bar.com/test', cleanurl('http://foo.bar.com/test#my-fragment'));
    assert.equal('http://foo.bar.com/test', cleanurl('http://foo.bar.com/test?foo=bar'));
    assert.equal('http://foo.bar.com/test', cleanurl('http://foo.bar.com/test?foo=bar#with-fragment'));
    assert.equal('http://foo.bar.com:9091/test', cleanurl('http://someone:something@foo.bar.com:9091/test'));
    assert.equal('http://foo.bar.com/test/loc=en_us', cleanurl('http://foo.bar.com/test/loc=en_us&tracknum=12345'));
    assert.equal('http://foo.bar.com/test/loc=en_us&tracknum', cleanurl('http://foo.bar.com/test/loc=en_us&tracknum'));

    // JWT tokens in URLs are masked
    assert.equal(cleanurl('https://www.example.com/eyJmYWtlIjogdHJ1ZX0.eyJmYWtlIjogdHJ1ZX0.c3VwZXJmYWtl/auth'), 'https://www.example.com/%3Cjwt%3E/auth');

    // UUID masking in URLs (standard format with dashes)
    assert.equal(cleanurl('https://www.example.com/user/550e8400-e29b-41d4-a716-446655440000/profile'), 'https://www.example.com/user/%3Cuuid%3E/profile');
    assert.equal(cleanurl('https://api.example.com/orders/123E4567-E89B-12D3-A456-426614174000/items'), 'https://api.example.com/orders/%3Cuuid%3E/items');

    // UUID masking in URLs (32 hex chars without dashes)
    assert.equal(cleanurl('https://www.example.com/resource/550e8400e29b41d4a716446655440000/data'), 'https://www.example.com/resource/%3Cuuid%3E/data');
    assert.equal(cleanurl('https://api.example.com/ABCDEF1234567890abcdef1234567890'), 'https://api.example.com/%3Cuuid%3E');

    // Combined: UUID with query strings and fragments
    assert.equal(cleanurl('https://example.com/user/550e8400-e29b-41d4-a716-446655440000?foo=bar#section'), 'https://example.com/user/%3Cuuid%3E');

    // AEM Asset identifiers - should be preserved
    // Test 1: AEM Assets with URN identifier (base path)
    assert.equal(cleanurl('https://assets.adobe.com/adobe/assets/urn:aaid:aem:12345678-1234-1234-1234-123456789abc'), 'https://assets.adobe.com/adobe/assets/urn:aaid:aem:12345678-1234-1234-1234-123456789abc');

    // Test 2: AEM Assets with URN identifier (with subpath, query and fragment stripped)
    assert.equal(cleanurl('https://assets.adobe.com/adobe/assets/urn:aaid:aem:12345678-1234-1234-1234-123456789abc/metadata?version=1#fragment'), 'https://assets.adobe.com/adobe/assets/urn:aaid:aem:12345678-1234-1234-1234-123456789abc/metadata');

    // Test 3: Dynamic Media deliver with dm-aid
    assert.equal(cleanurl('https://media.adobe.com/adobe/dynamicmedia/deliver/dm-aid--550e8400-e29b-41d4-a716-446655440000/image.jpg'), 'https://media.adobe.com/adobe/dynamicmedia/deliver/dm-aid--550e8400-e29b-41d4-a716-446655440000/image.jpg');

    // Test 4: AEM Assets path with regular UUID (should be masked)
    assert.equal(cleanurl('https://assets.adobe.com/adobe/assets/550e8400-e29b-41d4-a716-446655440000/metadata'), 'https://assets.adobe.com/adobe/assets/%3Cuuid%3E/metadata');

    // Test 5: Non-AEM path with UUID (should be masked)
    assert.equal(cleanurl('https://example.com/user/profile/550e8400-e29b-41d4-a716-446655440000/data'), 'https://example.com/user/profile/%3Cuuid%3E/data');

    // Test 6: URL-encoded URN identifier (should be preserved)
    assert.equal(cleanurl('https://assets.adobe.com/adobe/assets/urn%3Aaaid%3Aaem%3A12345678-1234-1234-1234-123456789abc'), 'https://assets.adobe.com/adobe/assets/urn%3Aaaid%3Aaem%3A12345678-1234-1234-1234-123456789abc');

    // Test 7: URL-encoded URN identifier with subpath (should be preserved)
    assert.equal(cleanurl('https://assets.adobe.com/adobe/assets/urn%3Aaaid%3Aaem%3A12345678-1234-1234-1234-123456789abc/metadata'), 'https://assets.adobe.com/adobe/assets/urn%3Aaaid%3Aaem%3A12345678-1234-1234-1234-123456789abc/metadata');

    // Edge cases
    assert.equal(cleanurl(123), 123);
    assert.equal(cleanurl(''), '');
    assert.equal(cleanurl(null), null);

    // Multiple UUIDs in a single URL (non-AEM)
    assert.equal(cleanurl('https://example.com/from/123e4567-e89b-12d3-a456-426614174000/to/550e8400-e29b-41d4-a716-446655440000'), 'https://example.com/from/%3Cuuid%3E/to/%3Cuuid%3E');

    // UUID + JWT in same URL (non-AEM)
    assert.equal(cleanurl('https://example.com/550e8400-e29b-41d4-a716-446655440000/eyJmYWtlIjogdHJ1ZX0.eyJmYWtlIjogdHJ1ZX0.c3VwZXJmYWtl/data'), 'https://example.com/%3Cuuid%3E/%3Cjwt%3E/data');

    // Trip codes are cleaned
    assert.equal(cleanurl('https://booking.com/trip/AB123C/DETAILS'), 'https://booking.com/trip/');
  });

  it('Get Hostname (port preserved for loopback hosts)', () => {
    // production hosts: port is stripped to keep clustering cardinality low
    assert.equal('www.example.com', getHostname('https://www.example.com/some/path'));
    assert.equal('www.example.com', getHostname('https://www.example.com:8443/some/path'));
    assert.equal('main--site--owner.aem.live', getHostname('https://main--site--owner.aem.live/'));

    // loopback hosts: port preserved so local dev apps stay distinguishable
    assert.equal('localhost:5710', getHostname('http://localhost:5710/index.html'));
    assert.equal('localhost:3000', getHostname('http://localhost:3000/'));
    assert.equal('127.0.0.1:5710', getHostname('http://127.0.0.1:5710/'));
    assert.equal('[::1]:5710', getHostname('http://[::1]:5710/'));
    assert.equal('tefal.localhost:8080', getHostname('http://tefal.localhost:8080/'));

    // loopback host without an explicit (or with a default) port: nothing to add
    assert.equal('localhost', getHostname('http://localhost/'));
    assert.equal('localhost', getHostname('http://localhost:80/'));

    // invalid URLs throw, exactly as the previous `new URL(...).hostname` did
    assert.throws(() => getHostname('not a url'));
  });

  it('Get Forwarded Host', () => {
    assert.equal('test--test--test.hlx.live', getForwardedHost('www.blah.blah,test--test--test.hlx.live'));
    assert.equal('test--the--domain.hlx.live', getForwardedHost('www.blah.blah, test--the--domain.hlx.live, foo.hlx.live '));
    assert.equal('main--helix-website--adobe.aem.live', getForwardedHost('www.aem.live, main--helix-website--adobe.aem.live'));
    assert.equal('www.blah.blah', getForwardedHost('www.blah.blah,test.hlx.co.uk'));
    assert.equal('www.blah.blah', getForwardedHost(' www.blah.blah '));
    assert.equal('www.foobar.aemcloud.net', getForwardedHost('www.foobar.aemcloud.net'));
    assert.equal('www.blah.blah', getForwardedHost('www.blah.blah,test.myaem.net'));
    assert.equal('www.blah.blah', getForwardedHost('www.blah.blah,test.somehlx.live'));
    assert.equal('p1234-e5678.aem.net', getForwardedHost('www.blah.blah, p1234-e5678.aem.net , www.hah.hah'));
    assert.equal(
      'author-p12334-e56789.adobeaemcloud.net',
      getForwardedHost('www.foo.net, author-p12334-e56789.adobeaemcloud.net'),
    );
    assert.equal('', getForwardedHost(''));
  });

  it('Extract Adobe Routing Info', () => {
    assert.equal('publish-p12345-e1234.adobeaemcloud.net', extractAdobeRoutingInfo('environment=1234,program=12345,tier=publish,foo=baz'));
    assert.equal('undefined-pundefined-eundefined.adobeaemcloud.net', extractAdobeRoutingInfo('nope'));
    assert.equal('author-dev-12345.adobecqms.net', extractAdobeRoutingInfo('tier=author,env=dev,ams=12345'));
    assert.equal('publish-prod-our--customer--ids-can-be-unreasonably-long--they-aren-t-ids--b.adobecqms.net', extractAdobeRoutingInfo('tier=publish,env=prod,ams=Our (Customer) IDs can be unreasonably long. They aren\'t IDs, but really names.'));
    assert.equal('12345.adobecommerce.net', extractAdobeRoutingInfo('commerce=12345'));
  });

  it('Get Subsystem', () => {
    const headers = new Map();
    assert.equal('undefined', getSubsystem({
      headers,
    }));

    headers.set('host', 'www.blah.blah');
    assert.equal('www.blah.blah', getSubsystem({
      headers,
    }));

    headers.set('x-forwarded-host', 'www.blah.test');
    assert.equal('www.blah.test', getSubsystem({
      headers,
    }));

    headers.set('x-adobe-routing', 'environment=1234,program=12345,tier=publish,foo=baz');
    assert.equal('publish-p12345-e1234.adobeaemcloud.net', getSubsystem({
      headers,
    }));

    assert.equal('publish-p12345-e1234.adobeaemcloud.net', getSubsystem({
      url: 'http://www.blah.com?routing=environment=1234,program=12345,tier=publish,foo=baz',
      headers: new Map(),
    }));
  });

  it('validates the 4xx checkpoint and rejects 5xx', () => {
    assert.strictEqual(isValidCheckpoint('4xx'), true);
    assert.strictEqual(isValidCheckpoint('5xx'), false);
  });

  describe('Source & Target validators', () => {
    describe('audience', () => {
      it('has a validator for the "audience" checkpoint', () => {
        assert.ok(sourceTargetValidator.audience);
      });

      it('validates that source and target are proper identifiers', () => {
        assert.ok(sourceTargetValidator.audience('foo', 'foo'));
        assert.ok(sourceTargetValidator.audience('f-o-o', 'f-o-o'));
        assert.ok(sourceTargetValidator.audience('f_o_o', 'f_o_o'));
        assert.ok(sourceTargetValidator.audience('f00', 'f00'));
        assert.ok(sourceTargetValidator.audience('foo', 'foo:bar:baz'));
        assert.ok(sourceTargetValidator.audience('default', 'foo:bar:baz'));

        assert.ok(!sourceTargetValidator.audience('foo', 'bar:baz'));
        assert.ok(!sourceTargetValidator.audience('foo bar', 'baz qux'));
        assert.ok(!sourceTargetValidator.audience('foo!', 'foo!'));
      });
    });

    describe('experiment', () => {
      it('has a validator for the "experiment" checkpoint', () => {
        assert.ok(sourceTargetValidator.experiment);
      });

      it('validates that source and target are proper identifiers', () => {
        assert.ok(sourceTargetValidator.experiment('foo', 'bar'));
        assert.ok(sourceTargetValidator.experiment('f-o-o', 'b-a-r'));
        assert.ok(sourceTargetValidator.experiment('f_o_o', 'b_a_r'));
        assert.ok(sourceTargetValidator.experiment('f00', 'b4r'));

        assert.ok(!sourceTargetValidator.experiment('foo', 'bar:baz'));
        assert.ok(!sourceTargetValidator.experiment('foo bar', 'baz qux'));
        assert.ok(!sourceTargetValidator.experiment('foo!', 'bar?'));
      });
    });

    describe('a11y', () => {
      it('validates the checkpoint', () => {
        assert.ok(isValidCheckpoint('a11y'));
      });

      it('has a validator for the "a11y" checkpoint', () => {
        assert.ok(sourceTargetValidator.a11y);
      });

      it('validates that source is off, on, low, medium, or high', () => {
        assert.ok(sourceTargetValidator.a11y('off'));
        assert.ok(sourceTargetValidator.a11y('on'));
        assert.ok(sourceTargetValidator.a11y('low'));
        assert.ok(sourceTargetValidator.a11y('medium'));
        assert.ok(sourceTargetValidator.a11y('high'));
        assert.ok(sourceTargetValidator.a11y('on', 'ignored'));
        assert.ok(sourceTargetValidator.a11y('off', 'ignored'));

        assert.ok(!sourceTargetValidator.a11y('true'));
        assert.ok(!sourceTargetValidator.a11y('false'));
        assert.ok(!sourceTargetValidator.a11y('enabled'));
        assert.ok(!sourceTargetValidator.a11y('disabled'));
        assert.ok(!sourceTargetValidator.a11y(''));
        assert.ok(!sourceTargetValidator.a11y());
      });
    });
  });

  it('id validation', () => {
    // unhappy path
    assert.strictEqual(isValidId(), false);
    assert.strictEqual(isValidId(null), false);
    assert.strictEqual(isValidId(123), false);
    assert.strictEqual(isValidId({}), false);
    assert.strictEqual(isValidId(''), false);
    assert.strictEqual(isValidId('(some command)'), false);
    assert.strictEqual(isValidId('"and/*!sleep/*aa*/*/(7)#'), false);

    // happy path
    assert.strictEqual(isValidId('a'), true);
    assert.strictEqual(isValidId('aAsaAF13'), true);
    assert.strictEqual(isValidId('aAs-aA-F13-'), true);
  });

  it('page URL validation', () => {
    // unhappy path
    assert.strictEqual(isValidPageUrl(), false);
    assert.strictEqual(isValidPageUrl(null), false);
    assert.strictEqual(isValidPageUrl(123), false);
    assert.strictEqual(isValidPageUrl({}), false);
    assert.strictEqual(isValidPageUrl(''), false);
    assert.strictEqual(isValidPageUrl(' '), false);
    assert.strictEqual(isValidPageUrl('-1 OR 2+547-547-1=0+0+0+1'), false);
    assert.strictEqual(isValidPageUrl('if(now()=sysdate(),sleep(15),0)'), false);
    assert.strictEqual(isValidPageUrl('@@ph9Pz'), false);
    assert.strictEqual(isValidPageUrl('/relative/path'), false);
    assert.strictEqual(isValidPageUrl('www.example.com'), false);
    assert.strictEqual(isValidPageUrl('vbscript:msgbox(1)'), false);
    assert.strictEqual(isValidPageUrl('file:///etc/passwd'), false);
    assert.strictEqual(isValidPageUrl('about:blank'), false);
    assert.strictEqual(isValidPageUrl('http://'), false);
    assert.strictEqual(isValidPageUrl('ftp://localhost:22/'), false);
    assert.strictEqual(isValidPageUrl('gopher://localhost:22/'), false);
    assert.strictEqual(isValidPageUrl('content://media/external/downloads/1'), false);
    assert.strictEqual(isValidPageUrl('about:srcdoc'), false);
    assert.strictEqual(isValidPageUrl('httmodified://www.example.com/'), false);
    assert.strictEqual(isValidPageUrl('probe_aa7f53://www.example.com/'), false);
    assert.strictEqual(isValidPageUrl('chrome-extension:///popup.html'), false);

    // happy path
    assert.strictEqual(isValidPageUrl('https://www.example.com/'), true);
    assert.strictEqual(isValidPageUrl('http://localhost:3000/page'), true);
    assert.strictEqual(isValidPageUrl('HTTPS://WWW.EXAMPLE.COM/'), true);
    assert.strictEqual(isValidPageUrl('https://www.example.com/?q=1#hash'), true);
    assert.strictEqual(isValidPageUrl(new URL('https://www.example.com/')), true);
    // browser extension pages
    assert.strictEqual(isValidPageUrl('chrome-extension://peihfocninegcbeiinjopkkopoibmggg/popup.html'), true);
    assert.strictEqual(isValidPageUrl('moz-extension://0a1b2c3d-4e5f-6789-abcd-ef0123456789/popup.html'), true);
    assert.strictEqual(isValidPageUrl('safari-web-extension://0A1B2C3D-4E5F-6789-ABCD-EF0123456789/popup.html'), true);
  });

  it('page URL selection', () => {
    const headers = new Map();
    const req = { headers, url: 'https://rum.hlx.page/.rum/1' };
    assert.strictEqual(getPageUrl(undefined, req), 'https://rum.hlx.page/.rum/1');
    assert.strictEqual(getPageUrl('', req), 'https://rum.hlx.page/.rum/1');

    headers.set('referer', 'https://www.example.com/');
    assert.strictEqual(getPageUrl(undefined, req), 'https://www.example.com/');
    // an explicitly supplied URL is never replaced by the fallback, even if invalid
    assert.strictEqual(getPageUrl('not_a_url', req), 'not_a_url');
    assert.strictEqual(getPageUrl('https://www.other.com/', req), 'https://www.other.com/');
  });
});

describe('backendSuffix', () => {
  it('selects the aem.live host each collector domain reads', () => {
    assert.strictEqual(backendSuffix('rum.hlx.page'), '');
    assert.strictEqual(backendSuffix('rum.hlx-cloudflare.page'), '-cloudflare');
    assert.strictEqual(backendSuffix('helix-rum-collector-ci.edgecompute.app'), '-fastly');
    assert.strictEqual(backendSuffix('helix3--helix-rum-collector-ci.helix-runtime.workers.dev'), '-cloudflare');
  });

  it('reads aem.live for any other host, including the retired rum.hlx3.page', () => {
    assert.strictEqual(backendSuffix('rum.hlx3.page'), '');
    assert.strictEqual(backendSuffix('www.example.com'), '');
  });
});
