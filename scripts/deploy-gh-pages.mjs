// Publish the built site (public/) to the `gh-pages` branch — the deploy path
// used by the Manus scheduled build, since GitHub Pages no longer deploys via
// Actions (org Actions billing is suspended, Linear DAN-25).
//
//   node scripts/deploy-gh-pages.mjs            # push public/ -> gh-pages
//   node scripts/deploy-gh-pages.mjs --dry-run  # stage + report, no push
//
// Env:
//   GH_PAGES_TOKEN      GitHub token with contents:write on the repo
//                       (fine-grained PAT). Not needed when REPORT_DEPLOY_REPO
//                       points at a non-HTTP remote (local testing).
//   REPORT_DEPLOY_REPO  Override the remote URL (default: the live repo).
//   GIT_AUTHOR_NAME / GIT_AUTHOR_EMAIL  Commit identity (optional).
//
// Safety: refuses to run if the plaintext data/report.json would leak into
// public/, or if the encrypted payload is missing (same check as the old
// Actions workflow).

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, cpSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = join(root, "public");
const dryRun = process.argv.includes("--dry-run");

// ---- safety gate (mirrors .github/workflows/build.yml) ----------------------
if (!existsSync(join(publicDir, "report.enc.json"))) {
  console.error("ERROR: public/report.enc.json is missing — run `npm run build` first.");
  process.exit(1);
}
if (existsSync(join(publicDir, "report.json"))) {
  console.error("ERROR: public/report.json present — PLAINTEXT LEAK. Refusing to publish.");
  process.exit(1);
}

// ---- remote + auth ----------------------------------------------------------
// The token travels in an HTTP header, never in the URL, so it cannot leak via
// git error messages that echo the remote.
const repoOverride = process.env.REPORT_DEPLOY_REPO;
const token = process.env.GH_PAGES_TOKEN;
let remote;
const gitEnv = { ...process.env };
if (repoOverride) {
  remote = repoOverride;
} else {
  if (!token) {
    console.error("ERROR: GH_PAGES_TOKEN is not set (or pass REPORT_DEPLOY_REPO for local testing).");
    process.exit(1);
  }
  remote = "https://github.com/80x-org/torus-report.git";
  gitEnv.GIT_CONFIG_COUNT = "1";
  gitEnv.GIT_CONFIG_KEY_0 = "http.https://github.com/.extraHeader";
  gitEnv.GIT_CONFIG_VALUE_0 =
    `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
}

const git = (args, cwd) =>
  execFileSync("git", args, { cwd, env: gitEnv, stdio: ["ignore", "pipe", "pipe"] })
    .toString()
    .trim();

// ---- stage the site into a fresh worktree -----------------------------------
const work = mkdtempSync(join(tmpdir(), "torus-report-deploy-"));
try {
  git(["init", "-b", "gh-pages", "."], work);
  git(["remote", "add", "origin", remote], work);

  // Check out the existing gh-pages tip if the branch exists (keeps history).
  let hasRemoteBranch = true;
  try {
    git(["fetch", "--depth", "1", "origin", "gh-pages"], work);
    git(["reset", "--hard", "FETCH_HEAD"], work);
  } catch {
    hasRemoteBranch = false; // first deploy — branch will be created on push
  }

  // Wipe the worktree (except .git), then copy the built site in.
  for (const entry of readdirSync(work)) {
    if (entry !== ".git") rmSync(join(work, entry), { recursive: true, force: true });
  }
  cpSync(publicDir, work, { recursive: true });

  git(["add", "-A"], work);
  const dirty = git(["status", "--porcelain"], work);
  if (!dirty) {
    console.log("gh-pages is already up to date — nothing to deploy.");
    process.exit(0);
  }

  const stamp = new Date().toISOString().replace("T", " ").slice(0, 16) + " UTC";
  const changed = dirty.split("\n").length;
  console.log(
    `Staged ${changed} file change(s) ${hasRemoteBranch ? "on gh-pages" : "(new gh-pages branch)"}:`
  );
  console.log(dirty);

  if (dryRun) {
    console.log("\n--dry-run: not committing or pushing.");
    process.exit(0);
  }

  git(["-c", `user.name=${process.env.GIT_AUTHOR_NAME || "torus-report-bot"}`,
       "-c", `user.email=${process.env.GIT_AUTHOR_EMAIL || "torus-report-bot@localhost"}`,
       "commit", "-m", `chore: report build ${stamp}`], work);
  git(["push", "-u", "origin", "gh-pages"], work);
  console.log(`\nDeployed public/ -> gh-pages (${stamp}).`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
