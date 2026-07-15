// Encrypt data/report.json -> public/report.enc.json using REPORT_PASSWORD.
// The plaintext report.json is never published; only the encrypted envelope is.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { config } from "../config.mjs";
import { encryptPayload, sha256Hex } from "./lib/crypto.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const inPath = join(root, "data", "report.json");
const outPath = join(root, "public", "report.enc.json");

const password = process.env.REPORT_PASSWORD;
if (!password) {
  console.error(
    "ERROR: REPORT_PASSWORD is not set.\n" +
      "  Locally:  export REPORT_PASSWORD='...'\n" +
      "  In CI:    add it as a GitHub Actions secret."
  );
  process.exit(1);
}

// Guard against a mistyped password: its SHA-256 must match the verifier the
// site was built to accept. This is why the visitor's password will work.
// SKIP_VERIFIER_CHECK=1 is for local UI testing with a throwaway password only.
const expected = config.passwordVerifierSha256;
if (!process.env.SKIP_VERIFIER_CHECK && sha256Hex(password) !== expected) {
  console.error(
    "ERROR: REPORT_PASSWORD does not match the configured verifier hash.\n" +
      `  Expected SHA-256: ${expected}\n` +
      `  Got:              ${sha256Hex(password)}\n` +
      "  Either the password is wrong, or update config.passwordVerifierSha256."
  );
  process.exit(1);
}

if (!existsSync(inPath)) {
  console.error(`ERROR: ${inPath} not found. Run \`npm run fetch\` first.`);
  process.exit(1);
}

const payload = JSON.parse(readFileSync(inPath, "utf8"));
const envelope = encryptPayload(payload, password, config.pbkdf2Iterations);
writeFileSync(outPath, JSON.stringify(envelope));

console.log(
  `Encrypted ${inPath}\n  -> ${outPath} (${(
    JSON.stringify(envelope).length / 1024
  ).toFixed(1)} KB, ${config.pbkdf2Iterations} PBKDF2 iters)`
);
