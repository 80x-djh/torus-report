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
  GitHub Actions secret and in the GPs' heads.

## Metrics (month-over-month, trailing 12 months)

| Tile | Meaning | Source |
|------|---------|--------|
| New LP leads | `lps` records created that month | object `created_at` |
| New LPs in pipeline | Entries added to the fundraising list that month | list-entry `created_at` |
| Sales meetings | Calendar meetings with an external participant | `/meetings` (see caveat) |
| Closed | AUD committed by LPs at a closed status | list-entry `commitment_amount` at close |

Plus a current pipeline-by-stage table. Pipeline data (status, amounts, dates)
lives on the **list entries**, not the `lps` object.

> **Sales meetings caveat.** Attio meetings are not linked to specific LP records
> via the API, so this counts every calendar meeting with at least one external
> (non-`toruscap.vc`) participant as a proxy for LP/prospect meetings. The
> `/meetings` endpoint has no server-side date filter and paginates ascending, so
> `fetch-attio.mjs` pages through the full history (~10k meetings, a couple of
> minutes) each run. `queryAllMeetings`' `maxPages` bounds that.

> **Data coverage.** As of first build, `commitment_amount` / `last_contact_date`
> are unfilled on the 17 pipeline entries, and every LP was imported in one month,
> so closed $ reads as 0 and month-over-month is front-loaded. The dashboard states
> this in-page and fills in automatically as the CRM is maintained.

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
3. Update the `REPORT_PASSWORD` Actions secret.
4. Re-run the workflow.
