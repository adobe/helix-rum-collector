# CI and release authorization

## Selected authorization model

- The collector isn't published to npm (`npmPublish: false`). A release deploys the edge bundle to Fastly and Cloudflare (`npm run deploy` in semantic-release's publish step, which runs `tools/deploy.mjs`: one hedy run per target, Fastly first, each retried once after 30 seconds).
- GitHub release and tag bookkeeping uses the job's short-lived `github.token` / `GITHUB_TOKEN`, not `adobe-bot`, a PAT, a custom App key or `RELEASE_GITHUB_TOKEN`.
- Build/test jobs default to read-only repository access. Only the release job requests the write permissions needed for tags and GitHub releases. Metadata helpers retain their explicit, narrower permissions.
- Provider credentials belong in the protected environment of the job that uses them, never in repository or organization secrets that branch CI can read.

## Explicit publication pause

The repository variable `RELEASE_ENABLED` must compare equal to `true` for a release. It has been `true` since 2 December 2026; the first release under this setup was 3.6.0. Unset/false skips publication while ordinary tests continue.

CI deployment (`CI_DEPLOY_ENABLED`) and the Fastly cleanup (`MAINTENANCE_ENABLED`) have their own switches. Both are false, and their environments have no credentials yet (see below).

These switches are operational controls, not authorization boundaries. Exact ref guards and environment branch policies remain required. Keep `CI_DEPLOY_ENABLED` and `MAINTENANCE_ENABLED` false until their environments have credentials and the path has been validated.

## Source branches and generated metadata

Releases do not commit version/changelog changes back to `main`. The `@semantic-release/git` plugin is removed, and no source-branch push is made.

Release notes are generated in `release-notes.md` and attached to the GitHub release. The generated file is cleared before each release. GitHub Releases are authoritative; the historical `CHANGELOG.md` and the `package.json` version on `main` are no longer maintained automatically.

GitHub release immutability is enabled. semantic-release creates a draft, attaches `release-notes.md` and then publishes it; once published, a release can't get assets added. If the asset upload fails (as for 3.6.0, before `@semantic-release/github` 12.0.11), the deploy has already happened: publish the draft by hand, with the notes in its body.

No publisher gets a PR-review or force-push bypass on `main`. The old `adobe-bot` review allowances are removed. Repository review requirements remain enabled for administrators as well.

## Validation

`npm run test-release` loads the release configuration and resolves every plugin without publishing credentials. It also verifies there is no source-commit plugin or obsolete credentialed dry-run script, and that every workflow action is pinned to a commit SHA.

Run the normal lint/Node suites and `actionlint .github/workflows/*` as well. No validation command should reintroduce a publishing token into branch tests.

The release job runs `npm run verify-package-coverage` before it deploys (see [PACKAGE-SERVING.md](PACKAGE-SERVING.md)). After a release it runs the post-deploy tests against the production domains (`POSTDEPLOY_TARGET=production npm run test-postdeploy`), with one retry a minute later because caches are cold right after a deploy. A failure fails the release run; the deploy has happened by then, so fix forward or roll back. Locally, `TEST_INTEGRATION=true npm run test-postdeploy` without `CI` runs the same tests.

## Collector environments

The `production`, `ci` and `maintenance` environments allow only reviewed `main`. Normal publication also requires `RELEASE_ENABLED`; CI deployment and cleanup use their own default-off switches.

The collector uses its built-in GitHub token for GitHub release/tag bookkeeping; no GitHub bot secret is needed. Its provider operations need narrowly scoped credentials:

- **production** (release job, `semantic-release.yml`):
  - `HLX_FASTLY_AUTH`: Fastly automation token "rum-collector prod deploy GH env", role Engineer, limited to the production service `5Qir8H8bLeaRuldIp9TWq4`, expires 30 November 2027.
  - `HLX_CLOUDFLARE_AUTH`: Cloudflare account token with Workers Scripts and Workers KV Storage write on the Helix account only, expires 30 November 2027.
  - `HLX_CLOUDFLARE_ACCOUNT` and `HLX_CLOUDFLARE_EMAIL`.
  - Renew both tokens before they expire and pipe the new values straight into the environment secrets.
- **repository secrets**, readable by every workflow: `IAB_SPIDER_LIST` (the licensed IAB spider list, which the build compiles in), the optional `SLACK_WEBHOOK`, and the CI service ID `HLX_FASTLY_CI_ID`. None of them can deploy anything or act on Fastly or Cloudflare, so they stay repository-wide by decision.
- **ci** (`deploy-ci.yml`): no credentials yet. It needs a CI-only Fastly token (`HLX_FASTLY_CI_AUTH`) and a CI-only `HLX_CLOUDFLARE_CI_AUTH`, plus `HLX_CLOUDFLARE_ACCOUNT` and `HLX_CLOUDFLARE_EMAIL`; the repository copies of those two were removed on 4 December 2026. Never fall back to the production token or default production service.
- **maintenance** (`cleanup-fastly.yml`): no credentials yet. It needs a cleanup-only Fastly token (`FASTLY_CLEANUP_AUTH`) scoped to the non-production services it may manage.

GitHub secret copies/grants for the old shared publishing/deployment credentials were removed in the hard cutover. That does not revoke their issuer permissions elsewhere. Do not restore broad repository/organization copies to make a job pass.
