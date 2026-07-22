// Shared build config for the Torus report.
// No secrets here — the Attio token and the report password are read from
// environment variables (locally: your shell / ~/.attio-torus.json; in CI:
// GitHub Actions secrets ATTIO_TOKEN and REPORT_PASSWORD).

export const config = {
  // Attio workspace + object/list identifiers for Torus Capital.
  attio: {
    apiBase: "https://api.attio.com/v2",
    workspaceId: "3c53b8db-d79d-4c03-9686-9e1bbb225bf0",
    // The custom object holding LP records.
    lpsObject: "lps",
    // The fundraising pipeline list on the lps object.
    pipelineList: "torus_fund_1_fundraising",
  },

  // Reporting window: how many trailing months to chart month-over-month.
  months: 12,

  // Currency the amounts are stored in (Torus fund raises in AUD).
  currency: "AUD",

  // Fund I target raise (AUD). When set to a number, the report shows a
  // progress-to-target meter; when null it just shows capital committed to date.
  // Set this to the real Fund I target to light up the headline gauge.
  fundTarget: null,

  // Pipeline semantics for the *managed* pipeline list (torus_fund_1_fundraising).
  // stageOrder is the progression an open deal moves through; wonStatuses close
  // it (count toward committed), lostStatuses drop it out of the active funnel.
  pipeline: {
    stageOrder: ["Qualified", "Deck Sent", "DD/Questions", "Committed"],
    wonStatuses: ["Committed", "Closed / Wired", "Closed", "Wired"],
    lostStatuses: ["Declined", "Passed", "Lost"],
  },

  // Label for LP records whose "Source" (import_source_test) is blank in Attio.
  // These un-tagged / directly-sourced LPs carry the larger GP-led commitments,
  // so we surface them as their own channel rather than a "(none)" bucket.
  untaggedSourceLabel: "Direct / untagged",

  // Fetch calendar meetings from Attio. Off by default: the Torus workspace has
  // ~10k unlinked calendar events spanning years (not tied to LP records), so
  // the metric is noisy and the fetch adds minutes to every build. Set
  // INCLUDE_MEETINGS=1 to re-enable once meetings are LP-linked in Attio.
  includeMeetings: process.env.INCLUDE_MEETINGS === "1",

  // Fast-reject verifier: SHA-256 hex of the report password (NOT a secret —
  // it's a one-way hash). The browser hashes what the visitor types and compares
  // to this before attempting the (slower) AES decrypt. AES-GCM's auth tag is the
  // real integrity check; this is only a UX pre-check.
  // To change the password see README "Changing the password".
  passwordVerifierSha256:
    "4fbbbbfb130f5e0ad66a23b964d45e92c2eeb45d21fe01887a1308d3fa5d294d",

  // PBKDF2 work factor for deriving the AES key from the password.
  // Must match the value used in the browser (public/assets/app.js).
  pbkdf2Iterations: 250000,
};
