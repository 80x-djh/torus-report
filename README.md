# Torus Capital · Fundraising Report

A password-protected, **encrypted** month-over-month LP fundraising dashboard for
Torus Capital, hosted on GitHub Pages. Data is pulled from Attio on a schedule,
the metrics are computed, and the payload is AES-256-GCM encrypted at build time.
The site decrypts **in the visitor's browser** after they enter the password.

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

### Secrets (GitHub → repo → Settings → Secrets → Actions)

- `ATTIO_TOKEN` — Attio API token for the Torus workspace.
- `REPORT_PASSWORD` — the site password (plaintext). Its SHA-256 **must** match
  `passwordVerifierSha256` in `config.mjs`, or the build fails on purpose.

### Enable Pages

Settings → Pages → Source = **GitHub Actions**.

The workflow (`.github/workflows/build.yml`) runs daily, on manual dispatch, and on
pushes that change the site. It fetches from Attio, encrypts, and deploys.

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
