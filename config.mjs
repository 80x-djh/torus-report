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

  // Fast-reject verifier: SHA-256 hex of the report password (NOT a secret —
  // it's a one-way hash). The browser hashes what the visitor types and compares
  // to this before attempting the (slower) AES decrypt. AES-GCM's auth tag is the
  // real integrity check; this is only a UX pre-check.
  // To change the password see README "Changing the password".
  passwordVerifierSha256:
    "6e293eb860ada44d7b986e4aa294b2f9da32d352237ef53ef58250ba3c9f38cf",

  // PBKDF2 work factor for deriving the AES key from the password.
  // Must match the value used in the browser (public/assets/app.js).
  pbkdf2Iterations: 250000,
};
