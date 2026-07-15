// Pull Torus LP data from Attio and compute month-over-month metrics.
// Emits data/report.json (plaintext, gitignored — encrypt.mjs seals it).
//
// Schema (confirmed live 2026-07-15):
//   object `lps`             : LP records. created_at = when the lead was added.
//   list  `torus_fund_1_...` : the fundraising pipeline. Entry values carry
//                              status, commitment_amount, target_commitment,
//                              last_contact_date, created_at ("Added to list at").
//   /meetings                : calendar meetings (sync currently stale @ 2024).

import { writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { config } from "../config.mjs";
import {
  resolveToken,
  queryAllRecords,
  queryAllListEntries,
  queryAllMeetings,
} from "./lib/attio.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// Pipeline statuses that count as won / closed.
const CLOSED_STATUSES = ["Committed", "Closed / Wired", "Closed", "Wired"];
// Statuses that count as lost (excluded from "active" but shown in the table).
const LOST_STATUSES = ["Declined", "Passed", "Lost"];

// ---- value helpers (entry_values: attr -> [ {value/status/active_from...} ]) --
const ev = (entry, slug) => entry?.entry_values?.[slug]?.[0];
const statusOf = (entry) => ev(entry, "status")?.status?.title || null;
const statusSince = (entry) => ev(entry, "status")?.active_from || entry.created_at;
const dateOf = (entry, slug) => ev(entry, slug)?.value || null;
const amountOf = (entry) => {
  const c = ev(entry, "commitment_amount");
  const t = ev(entry, "target_commitment");
  const v = c?.value ?? t?.value;
  return typeof v === "number" ? v : Number(v) || 0;
};
const currencyOf = (entry) =>
  ev(entry, "commitment_amount")?.currency_code || ev(entry, "target_commitment")?.currency_code || null;

// ---- month helpers -----------------------------------------------------------
function monthKey(d) {
  if (!d) return null;
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return null;
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
}
function lastNMonths(n, end = new Date()) {
  const out = [];
  const y = end.getUTCFullYear();
  const m = end.getUTCMonth();
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}
const emptyBuckets = (months) => Object.fromEntries(months.map((m) => [m, 0]));
function seriesFrom(buckets, months) {
  const series = months.map((m) => ({ month: m, value: buckets[m] || 0 }));
  const total = series.reduce((s, p) => s + p.value, 0);
  const cur = series.at(-1)?.value || 0;
  const prev = series.at(-2)?.value || 0;
  const momPct = prev === 0 ? (cur === 0 ? 0 : null) : ((cur - prev) / prev) * 100;
  return { series, total, current: cur, previous: prev, momPct };
}

// ---- main --------------------------------------------------------------------
async function main() {
  const token = resolveToken();
  const months = lastNMonths(config.months);
  const inWindow = (mk) => mk && months.includes(mk);

  console.log(`Fetching object=${config.attio.lpsObject}, list=${config.attio.pipelineList}, meetings…`);
  const [records, entries, meetings] = await Promise.all([
    queryAllRecords(config.attio.lpsObject, token),
    queryAllListEntries(config.attio.pipelineList, token),
    queryAllMeetings(token).catch((e) => {
      console.warn(`  meetings fetch failed (${e.message}); treating as 0`);
      return [];
    }),
  ]);
  console.log(`  ${records.length} LP records, ${entries.length} pipeline entries, ${meetings.length} meetings`);

  // New LP leads = LP records created, by record created_at.
  const leadBuckets = emptyBuckets(months);
  for (const r of records) {
    const mk = monthKey(r.created_at);
    if (inWindow(mk)) leadBuckets[mk] += 1;
  }

  // New LPs into pipeline = list entries, by entry created_at.
  const pipeBuckets = emptyBuckets(months);
  for (const e of entries) {
    const mk = monthKey(e.created_at);
    if (inWindow(mk)) pipeBuckets[mk] += 1;
  }

  // Closed $ = commitment amount on entries at a closed status, by status date.
  const closedBuckets = emptyBuckets(months);
  for (const e of entries) {
    if (!CLOSED_STATUSES.includes(statusOf(e))) continue;
    const mk = monthKey(statusSince(e));
    if (inWindow(mk)) closedBuckets[mk] += amountOf(e);
  }

  // Sales meetings = calendar meetings with an external (non-toruscap.vc)
  // participant, by meeting start month.
  const meetingBuckets = emptyBuckets(months);
  let externalMeetings = 0;
  for (const m of meetings) {
    const external = (m.participants || []).some(
      (p) => p.email_address && !p.email_address.toLowerCase().endsWith("toruscap.vc")
    );
    if (!external) continue;
    externalMeetings += 1;
    const mk = monthKey(m.start?.datetime);
    if (inWindow(mk)) meetingBuckets[mk] += 1;
  }

  // Current pipeline by stage (from entries).
  const byStage = {};
  for (const e of entries) {
    const s = statusOf(e) || "Unassigned";
    byStage[s] ??= { stage: s, count: 0, amount: 0 };
    byStage[s].count += 1;
    byStage[s].amount += amountOf(e);
  }

  // Data-coverage flags so the UI (and we) can be honest about thin fields.
  const withAmount = entries.filter((e) => amountOf(e) > 0).length;
  const withContact = entries.filter((e) => dateOf(e, "last_contact_date")).length;
  const latestMeeting = meetings
    .map((m) => m.start?.datetime)
    .filter(Boolean)
    .sort()
    .at(-1) || null;

  const report = {
    meta: {
      generatedAt: new Date().toISOString(),
      currency: currencyOf(entries.find((e) => currencyOf(e)) || {}) || config.currency,
      months,
      windowMonths: config.months,
      coverage: {
        pipelineEntries: entries.length,
        entriesWithAmount: withAmount,
        entriesWithLastContact: withContact,
        meetingsTotal: meetings.length,
        meetingsExternal: externalMeetings,
        latestMeeting,
      },
    },
    metrics: {
      newLeads: seriesFrom(leadBuckets, months),
      newInPipeline: seriesFrom(pipeBuckets, months),
      salesMeetings: seriesFrom(meetingBuckets, months),
      closed: seriesFrom(closedBuckets, months),
    },
    pipeline: {
      byStage: Object.values(byStage).sort((a, b) => b.amount - a.amount || b.count - a.count),
    },
    lps: { total: records.length, inPipeline: entries.length },
  };

  mkdirSync(join(root, "data"), { recursive: true });
  const outPath = join(root, "data", "report.json");
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`Wrote ${outPath}`);
  console.log(
    `  leads=${report.metrics.newLeads.total} pipeline=${report.metrics.newInPipeline.total} ` +
      `meetings(in-window)=${report.metrics.salesMeetings.total} closed=${report.metrics.closed.total} ${report.meta.currency}`
  );
  console.log(
    `  coverage: amounts ${withAmount}/${entries.length}, last-contact ${withContact}/${entries.length}, ` +
      `meetings latest ${latestMeeting}`
  );
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
