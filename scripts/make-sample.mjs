// Write data/report.json with realistic PLACEHOLDER data for local UI preview.
// Real data comes from fetch-attio.mjs; both feed lib/compute.mjs, so this is
// just a synthetic set of LP + deal rows run through the exact same builder.
// A fixed seed + fixed "now" keep previews stable across runs.
import { writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { config } from "../config.mjs";
import { buildReport } from "./lib/compute.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// Deterministic PRNG (mulberry32) so the sample never jitters between runs.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(80808);
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const between = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

// Fixed clock: mid-July 2026 -> a trailing window of 2025-08 .. 2026-07.
const NOW = new Date("2026-07-15T00:00:00Z");
const WINDOW = ["2025-08", "2025-09", "2025-10", "2025-11", "2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07"];
const isoInMonth = (mk, day) => {
  const [y, m] = mk.split("-");
  return new Date(Date.UTC(+y, +m - 1, day || between(1, 27))).toISOString();
};
const daysAgo = (n) => new Date(NOW.getTime() - n * 86400000).toISOString().slice(0, 10);
const daysAhead = (n) => new Date(NOW.getTime() + n * 86400000).toISOString().slice(0, 10);

// ---- synthesise LP records ---------------------------------------------------
// Channel weights: the syndicate is broad + small-check; direct/untagged is the
// GP-led, larger-check channel; warm intro + LinkedIn add a couple more slots.
const CHANNELS = [
  { source: "Aussie Angels Syndicate", weight: 0.66, min: 2500, max: 25000 },
  { source: null, weight: 0.16, min: 25000, max: 250000 }, // Direct / untagged
  { source: "Warm intro", weight: 0.12, min: 10000, max: 100000 },
  { source: "LinkedIn", weight: 0.06, min: 5000, max: 50000 },
];
const TYPES = ["Individual", "Individual", "Individual", "Family office", "Institutional", "Syndicate"];
const FIRST = ["Rory", "Colm", "Shannon", "David", "Joel", "Klaus", "Michael", "Justin", "Aoife", "Liam", "Niamh", "Sean", "Grace", "Tadhg", "Orla", "Cian", "Maeve", "Declan", "Saoirse", "Ronan"];
const LAST = ["Orr", "Dolan", "Semenikow", "Nolan", "Cox", "Bartosch", "Dempsey", "Hagen", "Byrne", "Walsh", "Kelly", "Ryan", "Doyle", "McCarthy", "Gallagher", "O'Brien", "Murphy", "Lynch", "Quinn", "Healy"];

function pickChannel() {
  let r = rand();
  for (const c of CHANNELS) {
    if (r < c.weight) return c;
    r -= c.weight;
  }
  return CHANNELS[0];
}
// Skew checks toward the low end within a channel's range (fundraising reality).
function checkIn(ch) {
  const skew = rand() ** 2.2; // bias low
  return Math.round((ch.min + skew * (ch.max - ch.min)) / 500) * 500;
}
// Created-at distribution: a big import spike in 2026-06, steady flow otherwise.
function createdMonth() {
  if (rand() < 0.62) return "2026-06";
  return pick(WINDOW);
}

const lps = [];
for (let i = 0; i < 247; i++) {
  const ch = pickChannel();
  const hasCommitment = rand() < 0.875; // ~216 of 247
  lps.push({
    name: `${pick(FIRST)} ${pick(LAST)}`,
    amount: hasCommitment ? checkIn(ch) : null,
    source: ch.source,
    type: rand() < 0.9 ? pick(TYPES) : null,
    createdAt: isoInMonth(createdMonth()),
  });
}
// Plant a couple of known whales so concentration/top tables read realistically.
lps[0] = { name: "Rory Orr", amount: 2000000, source: null, type: "Family office", createdAt: isoInMonth("2026-06", 12) };
lps[1] = { name: "Colm Dolan", amount: 250000, source: null, type: "Individual", createdAt: isoInMonth("2026-05", 8) };
lps[2] = { name: "Shannon Semenikow", amount: 250000, source: null, type: "Institutional", createdAt: isoInMonth("2026-06", 20) };

// ---- synthesise managed-pipeline deals --------------------------------------
const OWNERS = ["Kane Templeton", "Sean Diljore", "Jason Atkins"];
const INTEREST = ["High", "Medium", "Low"];
const TIMELINE = ["This quarter", "Next quarter", "6+ months"];
const LEADS = ["Referral", "Inbound", "Event", "Outbound"];
const STAGES = [
  { status: "Committed", kind: "won", n: 4 },
  { status: "DD/Questions", kind: "active", n: 5 },
  { status: "Deck Sent", kind: "active", n: 2 },
  { status: "Qualified", kind: "active", n: 2 },
  { status: "Declined", kind: "lost", n: 4 },
];
const deals = [];
let di = 0;
for (const s of STAGES) {
  for (let k = 0; k < s.n; k++) {
    const ask = between(2, 20) * 50000; // 100k .. 1M
    const prob = s.kind === "won" ? 100 : s.kind === "lost" ? 0 : pick([15, 25, 40, 60, 75]);
    const committed = s.kind === "won" ? ask : null;
    const soft = s.kind === "active" && rand() < 0.6 ? Math.round(ask * 0.5) : null;
    const daysInStage = between(4, 140);
    deals.push({
      name: lps[(di * 7) % lps.length].name,
      status: s.status,
      statusSince: new Date(NOW.getTime() - daysInStage * 86400000).toISOString(),
      ask,
      committed,
      softCircle: soft,
      amount: committed ?? soft ?? null,
      checkMin: ask * 0.6,
      checkMax: ask,
      probability: prob,
      owner: rand() < 0.85 ? pick(OWNERS) : null,
      interest: rand() < 0.8 ? pick(INTEREST) : null,
      timeline: rand() < 0.72 ? pick(TIMELINE) : null,
      leadSource: rand() < 0.8 ? pick(LEADS) : null,
      reUp: rand() < 0.9 ? rand() < 0.32 : null,
      lastContact: rand() < 0.8 ? daysAgo(pick([2, 5, 9, 20, 48, 75, 120])) : null,
      nextFollowUp: s.kind === "active" && rand() < 0.7 ? (rand() < 0.3 ? daysAgo(between(1, 6)) : daysAhead(between(1, 28))) : null,
    });
    di++;
  }
}

// A fund target lights up the hero meter + pipeline coverage ratio in preview.
const sampleConfig = { ...config, fundTarget: 10_000_000 };

const report = buildReport({ lps, deals, config: sampleConfig, currency: "AUD", now: NOW });

mkdirSync(join(root, "data"), { recursive: true });
writeFileSync(join(root, "data", "report.json"), JSON.stringify(report, null, 2));
console.log(
  `Wrote sample data/report.json — ${report.headline.lpWithCommitment}/${report.headline.lpTotal} LPs, ` +
    `A$${report.headline.capitalCommitted.toLocaleString()} committed, ${report.pipeline.funnel.reduce((a, s) => a + s.count, 0) + report.pipeline.lostCount} deals`
);
