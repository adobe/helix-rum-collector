# helix-rum-collector

> Collect RUM data with Fastly Compute@Edge

This service is used to collect RUM (Real User Monitoring) Data, specifically Core Web Vitals snapshots, for Helix websites. It is deployed to Fastly's Compute@Edge edge computing service and will store the collected data using Fastly's real-time log forwarding in S3 and Google BigQuery for further analysis.

## Usage

```bash
$ curl -X POST https://rum.hlx.page/.rum/1 -d '{"cwv":{ "CLS": 1.0, "LCP": 1.0, "FID": 4 }, "id": "blablub", "weight": 2}' -H 'X-Forwarded-Host: example.com'
```

## API

The payload of a typical request looks like this:

```jsonc
{
  "id": "-1617507985-1629963441842-d6998c875b962",
  "weight": 100,
  "generation": "test-optimize-fonts",
  "referrer": "https://example.com/index.html",
  "cwv": {
    "CLS": 0.0097652112,
    "LCP": 800.7,
    "FID": 10.8999999762,
  }
}
```

- `id`: this is a generated request ID. Format does not matter, but it is important that this ID stays the same for a given page view.
- `weight`: the inverse of the sampling frequency used when tracking RUM data. In a typical site, only every `100`th request will be sampled, so the weight is `100`.
- `generation`: (optional) if you are trying different variants of the same website and want to evaluate the impact of code changes, add a `generation` field which could be the name of the feature branch or feature flag or just a description of the significant change
- `checkpoint`: (optional) if you want to track the drop-off of traffic as part of the load process, you can send events with an empty `cwv` object and the name of the checkpoint.
- `referrer`/`referer`: (optional) when using Helix RUM Collector as a third-party service, browsers will truncate the `Referer` HTTP header. This optional field allows to pass it explicitly. Both spellings are allowed.
- `cwv`: contains the Core Web Vitals data payload. Typically these measurements trickle in over the course of the page rendering, and are posted as soon as they are available, so a given request will have only one data point. Thanks to the stable `id` they can be merged for analysis.
- `cwv/CLS`: Cumulative Layout Shift
- `cwv/LCP`: Largest Contentful Paint in milliseconds
- `cwv/FID`: First Input Delay in milliseconds

### Consent checkpoint

For `checkpoint: "consent"`, both `source` and `target` are required and must be
exact strings from these allowlists:

| Field | Allowed values |
| --- | --- |
| `source` (CMP provider) | `onetrust`, `trustarc`, `usercentrics` |
| `target` | `show`, `hidden`, `suppressed`, `granted`, `rejected`, `customized` |

All 18 source/target combinations are accepted. `show`, `hidden`, and `suppressed`
are banner-state fallbacks; `granted`, `rejected`, and `customized` report stored
consent preference levels. These levels do not require interaction evidence and
are neither click actions nor legal determinations. Derived click classifications
such as `accept`, `reject`, and `dismiss` are not consent wire targets.

Consent events with missing, non-string, or unlisted values are dropped before
logging, without coercion, case folding, or whitespace trimming. As with other
logger validation failures, an otherwise valid request still receives the existing
`201` response. Valid values retain the existing privacy filtering. This restriction
applies only to the `consent` checkpoint; future CMP providers or targets require
an explicit update to `sourceTargetValidator.consent` and its tests.

### Supported Methods

- `POST`


### Supported Headers

- `User-Agent`
- `Signature-Agent` (self-declared agent classification; see below)
- `X-Forwarded-Host`
- `Referer`

### Self-declared cloud browser classification

ChatGPT's and Meta's (Muse) cloud browsers can send ordinary Chrome user agents
(including Windows and Linux) and report `navigator.webdriver === false`. Those
values alone do not distinguish them from human browsers, so the collector does
not fingerprint Chrome versions or platforms to identify an AI agent.

The collector recognizes these `Signature-Agent` URLs:

| Agent URL | Analytics label |
| --- | --- |
| `https://chatgpt.com` | `bot:ai:chatgpt-agent` |
| `https://muse.ai` | `bot:ai:meta-agent` |
| `https://www.meta.com` | `bot:ai:meta-agent` |
| `https://cursorusercontent.com` | `bot:ai:grok-agent` |
| `https://shap-user.parallel.ai` | `bot:ai:parallel-user` |
| `https://web-bot-auth.cloudflare-browser-rendering-085.workers.dev` | `bot:cloudflare-browser` |
| `https://<id>.keydirectory.signer.<region>.on.aws` (any account and region) | `bot:ai:agentcore-browser` |
| any other non-empty value, including malformed ones | `bot` |

Both header forms are accepted: the Structured Fields dictionary that
[draft-ietf-webbotauth-httpsig-protocol](https://datatracker.ietf.org/doc/draft-ietf-webbotauth-httpsig-protocol/)
requires (`Signature-Agent: sig1="https://chatgpt.com"`), and the legacy bare
string that earlier drafts defined (`Signature-Agent: "https://chatgpt.com"`).
Dictionary members that carry parameters or are not strings are ignored, as the
draft requires. When a request declares several agents (for example an agent
driving another operator's browser), the first match in the table above wins.

`Signature-Agent` is only defined for automated clients, and human browsers do not
send it, so any non-empty declaration classifies the request as a bot. Cloudflare
Browser Run is labelled separately because its user agent is customer-configurable
and defaults to an ordinary Chrome user agent, and its `Signature-Agent` header
cannot be removed by the customer (see
[Cloudflare's documentation](https://developers.cloudflare.com/browser-run/reference/automatic-request-headers/)).
Likewise, Amazon Bedrock AgentCore Browser is a platform that hosts many companies'
agents, not one agent. Its default user agent (`Amazon-Bedrock-AgentCore-Browser`)
already yields `bot:ai:agentcore-browser`; sessions that set an ordinary Chrome user
agent and turn on [Web Bot Auth](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/browser-web-bot-auth.html)
sign with a per-account key directory, so the collector matches its host instead of an
exact URL: `https`, no credentials or non-default port, and a host of exactly
`<id>.keydirectory.signer.<region>.on.aws`. Both platforms are matched last, so a named
agent declared in the same header wins.

Grok Bot (xAI) signs as `https://cursorusercontent.com` only when the user turns on
"Route traffic through this computer" (see
[Grok's documentation](https://docs.grok.com/grok-bot/private-networks)); the
requests then come from Grok Bot's browser, an ordinary Chrome on Linux, on the
user's own connection. Grok's default route is unsigned and stays unlabelled, so
`bot:ai:grok-agent` counts are a floor, not Grok Bot's full traffic.

Parallel's fetcher signs as `https://shap-user.parallel.ai`. Like the other `-user`
fetchers (`bot:ai:chatgpt-user`, `bot:ai:mistralai-user`), it fetches pages for an
agent's answer on a user's request and runs no browser session, so it is labelled
`bot:ai:parallel-user` to keep it apart from unknown signers.

This header must reach the collector on the **RUM request**, not just the measured
page request. It remains available when the beacon's `ua` field overrides the user
agent. Existing CloudFront and monitoring classifications, beacon markers
(`bot:webdriver`, `bot:untrusted`, and `bot:hidden`), and UA-based bot labels
(including `bot:ai:meta-webindexer`) take precedence over these declarations.
A browser with a missing or empty declaration retains its normal classification.
No additional headers, dependencies, or network calls are needed.

This is a **self-declared analytics label, not authenticated identity**. Like a
user agent, the header can be forged. The collector does not validate the
`Signature` or `Signature-Input` headers, and these labels must not be used for
allowlisting or other security decisions. For authenticated identification,
validate the HTTP message signature and its freshness against the agent provider's
public keys. For ChatGPT, these are at
`https://chatgpt.com/.well-known/http-message-signatures-directory`, as
described in [OpenAI's cloud browser allowlisting documentation](https://help.openai.com/en/articles/11845367-chatgpt-works-cloud-browser-allowlisting).

