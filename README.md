# Torus Capital · Fundraising Report

A password-protected, **encrypted** month-over-month LP fundraising dashboard for
Torus Capital, hosted on GitHub Pages. Data is pulled from Attio on a **Manus
scheduled task** (see `docs/manus-schedule.md`; previously a GitHub Actions
cron — suspended with the org's Actions billing, Linear DAN-25), the metrics
are computed, and the payload is AES-256-GCM encrypted at build time. The built
site is published by pushing `public/` to the `gh-pages` branch
(`npm run deploy`). The site decrypts **in the visitor's browser** after they
enter the password.

## Why it's actually private

GitHub Pages has no server-side auth, so a plain "password gate" would still ship
the data to anyone who fetches the raw JSON. Instead:

- The report data is **AES-256-GCM encrypted** with a key derived (PBKDF2/SHA-256,
  250k iterations) from the password.
- Only the encrypted envelope (`report.enc.json`) is published. There is no
  plaintext copy anywhere in the repo or the deployed site.
- Without the password the file is unreadable, even though the repo is public.
- The password itself is never in the repo or in this codebase; it lives only as a
  Manus schedule secret (`docs/manus-schedule.md`) and in the GPs' heads.

## What the report shows

The workspace has **two channels**, and the report covers both:

- **LP records** (`lps` object) — every LP, each with a `commitment_amount`
  (currency) and a `Source` tag. This is where the committed capital lives.
- **Managed pipeline** (`torus_fund_1_fundraising` list) — the actively-tracked
  LP conversations: a status funnel plus (as they're filled) GP owner,
  probability, target/committed $, interest, check range, timeline and re-up.

| Section | Meaning |
|---|---|
| **Capital committed** (hero) | Sum of LP `commitment_amount`; shows progress to `config.fundTarget` when that's set |
| **KPI tiles** | Total LPs, average / median check, active pipeline, win rate |
| **Capital by channel** | Committed capital split by `Source` (e.g. Aussie Angels Syndicate vs direct/untagged) |
| **Commitment size distribution** | LPs bucketed by check size |
| **Top commitments** | Largest LP commitments (gated — GP eyes only) |
| **Managed pipeline** | Stage funnel, win rate, per-stage value, probability-weighted pipeline (ask × probability) |
| **Growth** | New LPs and capital added per month (trailing 12) |
| **Breakdowns** | By LP type / GP owner / interest / decision timeline / re-up — each renders only once its field is in use |
| **CRM data coverage** | Which pipeline fields are populated, as a hygiene nudge |

> **Money note.** Attio currency attributes carry the number under
> `currency_value` (not `value`); `numberOf()` in `scripts/lib/attio.mjs` reads
> both. The committed capital lives on the LP **records**, not the list entries.

> **Honest by construction.** Fields not yet filled in Attio render as clear
> empty states (and show up under "CRM data coverage") rather than fake numbers —
> the report lights up automatically as the CRM is maintained. At time of writing
> most LPs were imported in one month (so month-over-month growth is front-loaded)
> and the pipeline entries have no deal-level $, so the funnel shows counts. The
> dashboard states this in-page.

> **Meetings are off by default.** The workspace has ~10k calendar events spanning
> years that aren't linked to LP records, so the metric was noisy and paging the
> full history added minutes to every build. Set `INCLUDE_MEETINGS=1` to re-enable
> once meetings are LP-linked in Attio.

> **Fund target.** Set `config.fundTarget` (AUD) to light up the headline
> progress-to-target meter; left `null`, the hero just shows capital raised.

## Setup

### Secrets (Manus scheduled task — see `docs/manus-schedule.md`)

- `ATTIO_TOKEN` — Attio API token for the Torus workspace.
- `REPORT_PASSWORD` — the site password (plaintext). Its SHA-256 **must** match
  `passwordVerifierSha256` in `config.mjs`, or the build fails on purpose.
- `GH_PAGES_TOKEN` — fine-grained GitHub PAT with Contents: write on this repo
  (used to push the built site to the `gh-pages` branch).

### Enable Pages

Settings → Pages → Source = **Deploy from a branch**, branch `gh-pages`, path
`/`. (Flip this only after the first Manus run has pushed `gh-pages`; until
then the last Actions-built deploy keeps serving.)

The old workflow (`.github/workflows/build.yml`) is kept as a manual fallback
with its automatic triggers commented out.

## Local development

```bash
# Inspect the live Attio schema (needs a token)
echo '{"token":"YOUR_ATTIO_TOKEN"}' > ~/.attio-torus.json
node scripts/inspect-attio.mjs         # confirm field slugs -> update MAPPING

# Real build (writes data/report.json then encrypts it)
export REPORT_PASSWORD='the-real-password'
npm run build

# Preview with placeholder data + a throwaway password ("torus-test-password")
node scripts/make-sample.mjs
SKIP_VERIFIER_CHECK=1 REPORT_PASSWORD='torus-test-password' node scripts/encrypt.mjs
npm run preview                        # http://localhost:4321

# Verify the crypto interop (node encrypt <-> WebCrypto decrypt)
node scripts/selftest.mjs
```

`data/report.json` and `public/report.enc.json` are gitignored — the encrypted
payload is produced fresh in CI and deployed as a Pages artifact, never committed.

## Changing the password

1. Pick the new password, compute its SHA-256:
   `printf '%s' 'NEWPASS' | shasum -a 256`
2. Put that hex in `config.mjs` → `passwordVerifierSha256`.
3. Update the `REPORT_PASSWORD` secret in the Manus schedule (`docs/manus-schedule.md`).
4. Trigger the schedule (or wait for the next daily run).
