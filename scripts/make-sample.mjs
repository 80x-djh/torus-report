// Write data/report.json with realistic PLACEHOLDER data — for local UI preview
// only. Real data comes from fetch-attio.mjs. Shape must match fetch output.
// Unlike the live workspace, this sample populates the optional fields (owner,
// interest, type, fund target) so preview exercises every render branch.
import { writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const months = ["2025-08", "2025-09", "2025-10", "2025-11", "2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07"];

function mk(vals) {
  const series = months.map((m, i) => ({ month: m, value: vals[i] }));
  const total = vals.reduce((a, b) => a + b, 0);
  const cur = vals.at(-1), prev = vals.at(-2);
  const momPct = prev === 0 ? (cur === 0 ? 0 : null) : ((cur - prev) / prev) * 100;
  return { series, total, current: cur, previous: prev, momPct };
}

const report = {
  meta: {
    generatedAt: new Date().toISOString(),
    currency: "AUD",
    months,
    windowMonths: 12,
    fundTarget: 10000000,
    coverage: {
      lpTotal: 247,
      lpWithCommitment: 216,
      pipelineEntries: 17,
      fields: [
        { key: "target_commitment", label: "Target commitment (ask)", populated: 12, total: 17 },
        { key: "probability", label: "Probability %", populated: 10, total: 17 },
        { key: "owner", label: "GP owner", populated: 14, total: 17 },
        { key: "interest_level", label: "Interest level", populated: 11, total: 17 },
        { key: "decision_timeline", label: "Decision timeline", populated: 8, total: 17 },
        { key: "check_range", label: "Check range", populated: 6, total: 17 },
        { key: "last_contact_date", label: "Last contact date", populated: 13, total: 17 },
        { key: "re_up", label: "Existing LP / re-up", populated: 17, total: 17 },
        { key: "lp_type", label: "LP type", populated: 247, total: 247 },
      ],
      meetings: null,
    },
  },
  headline: {
    capitalCommitted: 5725000,
    fundTarget: 10000000,
    pctToTarget: 57.25,
    lpTotal: 247,
    lpWithCommitment: 216,
    avgCheck: 26505,
    medianCheck: 10000,
    largestCheck: 2000000,
    activePipeline: 9,
    committedDeals: 4,
    declinedDeals: 7,
    winRatePct: 36.4,
  },
  channels: [
    { label: "Direct / untagged", lps: 44, capital: 3300000, avgCheck: 75000, colorIndex: 1 },
    { label: "Aussie Angels Syndicate", lps: 203, capital: 2425000, avgCheck: 11946, colorIndex: 0 },
  ],
  sizeHistogram: [
    { label: "< A$5k", count: 18, capital: 41000 },
    { label: "A$5k–10k", count: 76, capital: 384500 },
    { label: "A$10k–25k", count: 78, capital: 889500 },
    { label: "A$25k–50k", count: 18, capital: 460000 },
    { label: "A$50k–100k", count: 19, capital: 950000 },
    { label: "A$100k–250k", count: 4, capital: 500000 },
    { label: "A$250k+", count: 3, capital: 2500000 },
  ],
  topLps: [
    { name: "Rory Orr", amount: 2000000, source: "Direct / untagged" },
    { name: "Colm Dolan", amount: 250000, source: "Direct / untagged" },
    { name: "Shannon Semenikow", amount: 250000, source: "Direct / untagged" },
    { name: "David N.", amount: 200000, source: "Direct / untagged" },
    { name: "Joel Cox", amount: 100000, source: "Aussie Angels Syndicate" },
    { name: "Klaus Bartosch", amount: 100000, source: "Aussie Angels Syndicate" },
    { name: "Michael Dempsey", amount: 100000, source: "Aussie Angels Syndicate" },
    { name: "Justin Hagen", amount: 50000, source: "Aussie Angels Syndicate" },
  ],
  growth: {
    newLps: mk([3, 5, 4, 6, 2, 7, 9, 6, 8, 5, 180, 12]),
    capitalAdded: mk([90000, 150000, 120000, 300000, 60000, 210000, 450000, 300000, 400000, 250000, 3200000, 195000]),
  },
  pipeline: {
    funnel: [
      { stage: "Qualified", count: 2, kind: "active" },
      { stage: "Deck Sent", count: 2, kind: "active" },
      { stage: "DD/Questions", count: 5, kind: "active" },
      { stage: "Committed", count: 4, kind: "won" },
    ],
    lostCount: 7,
    byStage: [
      { stage: "Committed", count: 4, amount: 3000000, kind: "won" },
      { stage: "DD/Questions", count: 5, amount: 2500000, kind: "active" },
      { stage: "Deck Sent", count: 2, amount: 800000, kind: "active" },
      { stage: "Qualified", count: 2, amount: 600000, kind: "active" },
      { stage: "Declined", count: 7, amount: 0, kind: "lost" },
    ],
    weighted: { total: 2650000, coverage: 10, ask: 6900000 },
  },
  breakdowns: {
    byType: [
      { label: "Individual", lps: 180, capital: 2900000 },
      { label: "Family office", lps: 42, capital: 1800000 },
      { label: "Institutional", lps: 25, capital: 1025000 },
    ],
    byOwner: [
      { label: "Kane Templeton", deals: 6, capital: 3200000 },
      { label: "Sean Diljore", deals: 5, capital: 2100000 },
      { label: "Jason Atkins", deals: 3, capital: 1600000 },
    ],
    byInterest: [
      { label: "High", deals: 6 },
      { label: "Medium", deals: 3 },
      { label: "Low", deals: 2 },
    ],
    byTimeline: [
      { label: "This quarter", deals: 5 },
      { label: "Next quarter", deals: 3 },
      { label: "6+ months", deals: 3 },
    ],
    reUp: { reUp: 5, new: 12 },
  },
  hygiene: {
    upcomingFollowUps: [
      { date: "2026-07-25", status: "DD/Questions", overdue: false },
      { date: "2026-07-18", status: "Deck Sent", overdue: false },
    ],
    withLastContact: 13,
    pipelineEntries: 17,
  },
  meetings: null,
};

mkdirSync(join(root, "data"), { recursive: true });
writeFileSync(join(root, "data", "report.json"), JSON.stringify(report, null, 2));
console.log("Wrote sample data/report.json");
