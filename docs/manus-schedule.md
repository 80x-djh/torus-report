# Manus scheduled task — daily report build + deploy

Since 2026-07-21 the daily build runs as a **Manus scheduled task** instead of
GitHub Actions (org Actions billing is suspended — Linear DAN-25). The Manus
agent clones this repo, runs the same `npm run build` the Actions job used, and
publishes with `npm run deploy` (`scripts/deploy-gh-pages.mjs`), which pushes
`public/` to the **`gh-pages` branch** — GitHub Pages then serves it without
any Actions involvement.

Schedules cannot be created via the Manus API, so this is a one-time manual
setup in the Manus app (manus.im → Scheduled tasks).

## One-time repo change (after the first successful Manus run)

Settings → Pages → Source: switch from **GitHub Actions** to **Deploy from a
branch**, branch `gh-pages`, path `/`. (Or via API:
`gh api repos/80x-djh/torus-report/pages -X PUT -F build_type=legacy -F 'source[branch]=gh-pages' -F 'source[path]=/'`.)
Until this flip, new builds push to `gh-pages` but the live site keeps serving
the last Actions-built deploy — stale but intact. Do not flip before the
`gh-pages` branch exists with a fresh build, or the site goes down.

## Schedule

| Setting | Value |
|---|---|
| Name | `Torus LP report build` |
| Cadence | **Daily, 06:15 UTC** (afternoon in AU — matches the old cron). |
| Timezone | UTC |

## Environment (schedule secrets)

| Var | Value | Notes |
|---|---|---|
| `ATTIO_TOKEN` | Torus workspace Attio key | Same value as the old Actions secret. ⚠️ Pending rotation — Linear DAN-24. |
| `REPORT_PASSWORD` | The site password | Its SHA-256 must match `passwordVerifierSha256` in `config.mjs` or the build fails on purpose. Lives in the GPs' heads — not in any repo. |
| `GH_PAGES_TOKEN` | Fine-grained GitHub PAT | Scope: repository access = `80x-djh/torus-report` only, permission **Contents: Read and write**. Expiry 1 year. |

## Prompt to paste

```
Build and publish the Torus LP fundraising report. Follow these steps exactly; do not improvise.

The environment provides ATTIO_TOKEN, REPORT_PASSWORD and GH_PAGES_TOKEN. Never print their values.

1. Clone the repo (it is public): git clone https://github.com/80x-djh/torus-report.git
   cd torus-report
2. Build: npm run build
   (fetches the LP records + pipeline from Attio and encrypts it with
   REPORT_PASSWORD; runs in seconds. Calendar meetings are off by default —
   set INCLUDE_MEETINGS=1 only if that metric has been made LP-linked in Attio,
   as it pages ~10k events and adds minutes.)
3. Publish: npm run deploy
   (pushes public/ to the gh-pages branch; prints "up to date" when nothing changed)
4. Report one line — deployed / up-to-date / failed — with the error verbatim on failure.

Rules: never print secret values; do not commit or push to main; do not edit
repo files; run each step at most once.
```

## Verifying it works

- Task output ends with `Deployed public/ -> gh-pages (...)` or
  `gh-pages is already up to date`.
- The encrypt step fails loudly if `REPORT_PASSWORD` doesn't match the verifier
  — that means the wrong password was configured, not a code bug.
- The deploy step refuses to publish if plaintext `report.json` would leak —
  by design; investigate before overriding.

## Fallback

`workflow_dispatch` in `.github/workflows/build.yml` is kept but its automatic
triggers are commented out. To move back to Actions: restore the triggers,
flip Pages back to "GitHub Actions" source, and resolve DAN-25.
