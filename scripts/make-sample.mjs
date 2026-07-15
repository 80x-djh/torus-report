// Write data/report.json with realistic PLACEHOLDER data — for local UI preview
// only. Real data comes from fetch-attio.mjs. Shape must match fetch output.
import { writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const months = ["2025-08","2025-09","2025-10","2025-11","2025-12","2026-01","2026-02","2026-03","2026-04","2026-05","2026-06","2026-07"];

function mk(vals) {
  const series = months.map((m, i) => ({ month: m, value: vals[i] }));
  const total = vals.reduce((a, b) => a + b, 0);
  const cur = vals.at(-1), prev = vals.at(-2);
  const momPct = prev === 0 ? (cur === 0 ? 0 : null) : ((cur - prev) / prev) * 100;
  return { series, total, current: cur, previous: prev, momPct };
}

const report = {
  meta: { generatedAt: new Date().toISOString(), currency: "AUD", months, windowMonths: 12, meetingSource: "field:last_contact_date" },
  metrics: {
    newLeads: mk([3, 5, 4, 6, 2, 7, 9, 6, 8, 5, 11, 8]),
    newInPipeline: mk([2, 3, 3, 4, 1, 5, 6, 4, 5, 3, 7, 6]),
    salesMeetings: mk([4, 6, 5, 8, 3, 9, 12, 10, 11, 7, 14, 11]),
    closed: mk([0, 250000, 0, 500000, 0, 0, 1000000, 0, 750000, 500000, 0, 1250000]),
  },
  pipeline: {
    byStage: [
      { stage: "Contacted", count: 12, amount: 6000000 },
      { stage: "Meeting held", count: 8, amount: 4500000 },
      { stage: "Committed", count: 4, amount: 3000000 },
      { stage: "Closed / Wired", count: 5, amount: 4250000 },
      { stage: "New", count: 9, amount: 3200000 },
    ],
  },
  lps: { total: 38, inPipeline: 21 },
};

mkdirSync(join(root, "data"), { recursive: true });
writeFileSync(join(root, "data", "report.json"), JSON.stringify(report, null, 2));
console.log("Wrote sample data/report.json");
