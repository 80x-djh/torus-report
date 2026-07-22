// Pull Torus LP data from Attio and compute the fundraising report.
// Emits data/report.json (plaintext, gitignored — encrypt.mjs seals it).
//
// Two channels live in this workspace:
//   object `lps`             : every LP record. commitment_amount (currency) is
//                              the committed/indicated capital; import_source_test
//                              tags the channel (e.g. Aussie Angels Syndicate);
//                              created_at = when the LP was added.
//   list  `torus_fund_1_...` : the *managed* pipeline. Entry status drives the
//                              funnel; the richer entry fields (owner, probability,
//                              target/committed $, interest, check range, timeline,
//                              re-up, last-contact) light up the breakdown +
//                              hygiene sections automatically as they're filled in.
//
// Money note: Attio currency attributes carry the number under `currency_value`
// (not `value`). numberOf() in lib/attio.mjs handles both.

import { writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { config } from "../config.mjs";
import {
  resolveToken,
  queryAllRecords,
  queryAllListEntries,
  queryAllMeetings,
  firstValue,
  numberOf,
  statusTitleOf,
  dateOf,
} from "./lib/attio.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// ---- value helpers (records: r.values ; entries: e.entry_values) -------------
const title = (vals, slug) => statusTitleOf(vals, slug) ?? null;
const money = (vals, slug) => numberOf(vals, slug); // number | undefined (reads currency_value)
const dateVal = (vals, slug) => dateOf(vals, slug) ?? null;
const boolVal = (vals, slug) => firstValue(vals, slug)?.value === true;
const actorId = (vals, slug) => firstValue(vals, slug)?.referenced_actor_id ?? null;
const currencyCodeOf = (vals, slug) => firstValue(vals, slug)?.currency_code ?? null;
const statusSince = (vals) => firstValue(vals, "status")?.active_from ?? null;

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

// ---- stats -------------------------------------------------------------------
const sum = (a) => a.reduce((s, x) => s + x, 0);
function median(nums) {
  if (!nums.length) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

// Commitment-size histogram buckets (lower bound inclusive, upper exclusive).
const HIST = [
  { label: "< A$5k", min: 0, max: 5000 },
  { label: "A$5k–10k", min: 5000, max: 10000 },
  { label: "A$10k–25k", min: 10000, max: 25000 },
  { label: "A$25k–50k", min: 25000, max: 50000 },
  { label: "A$50k–100k", min: 50000, max: 100000 },
  { label: "A$100k–250k", min: 100000, max: 250000 },
  { label: "A$250k+", min: 250000, max: Infinity },
];

// Distribution over a categorical dimension → sorted [{key, count, capital}].
function distribution(rows, keyFn, amtFn = () => 0) {
  const m = new Map();
  for (const r of rows) {
    const k = keyFn(r);
    if (k == null) continue;
    const e = m.get(k) || { key: k, count: 0, capital: 0 };
    e.count += 1;
    e.capital += amtFn(r) || 0;
    m.set(k, e);
  }
  return [...m.values()].sort((a, b) => b.capital - a.capital || b.count - a.count);
}

async function fetchMembers(token) {
  try {
    const res = await fetch(`${config.attio.apiBase}/workspace_members`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return {};
    const j = await res.json();
    const map = {};
    for (const m of j.data || []) {
      const id = m.id?.workspace_member_id || m.id;
      map[id] = [m.first_name, m.last_name].filter(Boolean).join(" ") || m.email_address || id;
    }
    return map;
  } catch {
    return {};
  }
}

// ---- main --------------------------------------------------------------------
async function main() {
  const token = resolveToken();
  const months = lastNMonths(config.months);
  const inWindow = (mk) => mk && months.includes(mk);
  const { wonStatuses, lostStatuses, stageOrder } = config.pipeline;

  console.log(`Fetching object=${config.attio.lpsObject}, list=${config.attio.pipelineList}${config.includeMeetings ? ", meetings" : ""}…`);
  const [records, entries, members, meetings] = await Promise.all([
    queryAllRecords(config.attio.lpsObject, token),
    queryAllListEntries(config.attio.pipelineList, token),
    fetchMembers(token),
    config.includeMeetings
      ? queryAllMeetings(token).catch((e) => {
          console.warn(`  meetings fetch failed (${e.message}); treating as 0`);
          return [];
        })
      : Promise.resolve(null),
  ]);
  console.log(`  ${records.length} LP records, ${entries.length} pipeline entries`);

  // ---------------------------------------------------------------- LP records
  const lps = records.map((r) => {
    const amt = money(r.values, "commitment_amount");
    return {
      name: title(r.values, "lp_name") || "(unnamed)",
      amount: typeof amt === "number" ? amt : null,
      source: title(r.values, "import_source_test"),
      type: title(r.values, "lp_type"),
      createdAt: r.created_at,
    };
  });
  const currency =
    records.map((r) => currencyCodeOf(r.values, "commitment_amount")).find(Boolean) || config.currency;

  const committedLps = lps.filter((l) => typeof l.amount === "number" && l.amount > 0);
  const amounts = committedLps.map((l) => l.amount);
  const capitalCommitted = sum(amounts);

  // Channels by source (blank source → the "Direct / untagged" channel), with a
  // stable colour slot (alphabetical by label) so a channel keeps its colour.
  const withChannel = lps.map((l) => ({ ...l, channel: l.source || config.untaggedSourceLabel }));
  const channels = distribution(withChannel, (l) => l.channel, (l) => (l.amount > 0 ? l.amount : 0)).map((c) => ({
    label: c.key,
    lps: c.count,
    capital: c.capital,
    avgCheck: c.count ? Math.round(c.capital / c.count) : 0,
  }));
  const channelOrder = [...channels].map((c) => c.label).sort();
  for (const c of channels) c.colorIndex = channelOrder.indexOf(c.label);

  // Commitment-size histogram (LPs with a positive commitment).
  const sizeHistogram = HIST.map((b) => {
    const inBucket = committedLps.filter((l) => l.amount >= b.min && l.amount < b.max);
    return { label: b.label, count: inBucket.length, capital: sum(inBucket.map((l) => l.amount)) };
  });

  // Top commitments (behind the gate — GP eyes only).
  const topLps = [...committedLps]
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 12)
    .map((l) => ({ name: l.name, amount: l.amount, source: l.source || config.untaggedSourceLabel }));

  // LP-type split (empty today → coverage note).
  const byType = distribution(lps, (l) => l.type, (l) => (l.amount > 0 ? l.amount : 0)).map((d) => ({
    label: d.key,
    lps: d.count,
    capital: d.capital,
  }));

  // Growth over the trailing window (LP count + capital added), by LP created_at.
  const lpBuckets = emptyBuckets(months);
  const capBuckets = emptyBuckets(months);
  for (const l of lps) {
    const mk = monthKey(l.createdAt);
    if (!inWindow(mk)) continue;
    lpBuckets[mk] += 1;
    if (l.amount > 0) capBuckets[mk] += l.amount;
  }

  // -------------------------------------------------------- managed pipeline
  const ev = entries.map((e) => e.entry_values || {});
  const deals = ev.map((vals) => ({
    status: title(vals, "status"),
    statusSince: statusSince(vals) || null,
    ask: money(vals, "target_commitment"),
    committed: money(vals, "committed"),
    softCircle: money(vals, "soft_circle"),
    amount: money(vals, "commitment_amount"),
    checkMin: money(vals, "check_min"),
    checkMax: money(vals, "check_max"),
    probability: (() => {
      const p = numberOf(vals, "probability");
      return typeof p === "number" ? p : null;
    })(),
    ownerId: actorId(vals, "owner"),
    interest: title(vals, "interest_level"),
    timeline: title(vals, "decision_timeline"),
    leadSource: title(vals, "lead_source"),
    reUp: firstValue(vals, "re_up") ? boolVal(vals, "re_up") : null,
    lastContact: dateVal(vals, "last_contact_date"),
    nextFollowUp: dateVal(vals, "next_follow_up_date"),
  }));

  const isWon = (s) => wonStatuses.includes(s);
  const isLost = (s) => lostStatuses.includes(s);
  const statusCounts = new Map();
  for (const d of deals) statusCounts.set(d.status, (statusCounts.get(d.status) || 0) + 1);

  // Funnel: the ordered open stages + won, then any extra open statuses; lost
  // shown separately as leakage.
  const funnelStages = [...stageOrder];
  for (const [s] of statusCounts) {
    if (s && !funnelStages.includes(s) && !isLost(s)) funnelStages.push(s);
  }
  const funnel = funnelStages.map((s) => ({
    stage: s,
    count: statusCounts.get(s) || 0,
    kind: isWon(s) ? "won" : "active",
  }));
  const lostCount = [...statusCounts].filter(([s]) => isLost(s)).reduce((a, [, c]) => a + c, 0);
  const committedCount = [...statusCounts].filter(([s]) => isWon(s)).reduce((a, [, c]) => a + c, 0);
  const resolved = committedCount + lostCount;
  const winRatePct = resolved ? (committedCount / resolved) * 100 : null;
  const activeCount = deals.length - committedCount - lostCount;

  // Pipeline value table (entry $ empty today → 0; lights up when entered).
  const byStage = [...statusCounts.entries()]
    .map(([stage, count]) => {
      const ds = deals.filter((d) => d.status === stage);
      const amount = sum(ds.map((d) => d.committed ?? d.amount ?? d.ask ?? 0).filter((x) => typeof x === "number"));
      return { stage: stage || "Unassigned", count, amount, kind: isWon(stage) ? "won" : isLost(stage) ? "lost" : "active" };
    })
    .sort((a, b) => b.amount - a.amount || b.count - a.count);

  // Weighted pipeline (ask × probability) — empty today.
  const weightedRows = deals.filter((d) => typeof d.ask === "number" && typeof d.probability === "number");
  const weightedPipeline = {
    total: Math.round(sum(weightedRows.map((d) => d.ask * (d.probability / 100)))),
    coverage: weightedRows.length,
    ask: sum(deals.map((d) => d.ask || 0)),
  };

  // Breakdowns that light up when the fields are filled.
  const nameOf = (id) => members[id] || (id ? id.slice(0, 8) : null);
  const byOwner = distribution(deals.filter((d) => d.ownerId), (d) => nameOf(d.ownerId), (d) => d.committed || d.ask || 0)
    .map((d) => ({ label: d.key, deals: d.count, capital: d.capital }));
  const byInterest = distribution(deals, (d) => d.interest).map((d) => ({ label: d.key, deals: d.count }));
  const byTimeline = distribution(deals, (d) => d.timeline).map((d) => ({ label: d.key, deals: d.count }));
  const reUpRows = deals.filter((d) => d.reUp !== null);
  const reUp = reUpRows.length
    ? { reUp: reUpRows.filter((d) => d.reUp).length, new: reUpRows.filter((d) => !d.reUp).length }
    : null;

  // Hygiene: upcoming follow-ups + last-contact coverage.
  const today = new Date().toISOString().slice(0, 10);
  const upcomingFollowUps = deals
    .filter((d) => d.nextFollowUp)
    .map((d) => ({ date: d.nextFollowUp, status: d.status, overdue: d.nextFollowUp < today }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const withLastContact = deals.filter((d) => d.lastContact).length;

  // Field-coverage map — what's populated, so the report can show honest empty
  // states and nudge CRM hygiene ("ready to light up").
  const popEntries = (fn) => deals.filter(fn).length;
  const coverageFields = [
    { key: "target_commitment", label: "Target commitment (ask)", populated: popEntries((d) => typeof d.ask === "number"), total: deals.length },
    { key: "probability", label: "Probability %", populated: popEntries((d) => typeof d.probability === "number"), total: deals.length },
    { key: "owner", label: "GP owner", populated: popEntries((d) => d.ownerId), total: deals.length },
    { key: "interest_level", label: "Interest level", populated: popEntries((d) => d.interest), total: deals.length },
    { key: "decision_timeline", label: "Decision timeline", populated: popEntries((d) => d.timeline), total: deals.length },
    { key: "check_range", label: "Check range", populated: popEntries((d) => typeof d.checkMin === "number" || typeof d.checkMax === "number"), total: deals.length },
    { key: "last_contact_date", label: "Last contact date", populated: withLastContact, total: deals.length },
    { key: "re_up", label: "Existing LP / re-up", populated: reUpRows.length, total: deals.length },
    { key: "lp_type", label: "LP type", populated: lps.filter((l) => l.type).length, total: lps.length },
  ];

  // ------------------------------------------------------- optional meetings
  let salesMeetings = null;
  let meetingCoverage = null;
  if (meetings) {
    const meetingBuckets = emptyBuckets(months);
    let external = 0;
    for (const m of meetings) {
      const isExternal = (m.participants || []).some(
        (p) => p.email_address && !p.email_address.toLowerCase().endsWith("toruscap.vc")
      );
      if (!isExternal) continue;
      external += 1;
      const mk = monthKey(m.start?.datetime);
      if (inWindow(mk)) meetingBuckets[mk] += 1;
    }
    salesMeetings = seriesFrom(meetingBuckets, months);
    const latest = meetings.map((m) => m.start?.datetime).filter(Boolean).sort().at(-1) || null;
    meetingCoverage = { total: meetings.length, external, latest };
  }

  // --------------------------------------------------------------- assemble
  const report = {
    meta: {
      generatedAt: new Date().toISOString(),
      currency,
      months,
      windowMonths: config.months,
      fundTarget: config.fundTarget ?? null,
      coverage: {
        lpTotal: lps.length,
        lpWithCommitment: committedLps.length,
        pipelineEntries: deals.length,
        fields: coverageFields,
        meetings: meetingCoverage,
      },
    },
    headline: {
      capitalCommitted,
      fundTarget: config.fundTarget ?? null,
      pctToTarget: config.fundTarget ? (capitalCommitted / config.fundTarget) * 100 : null,
      lpTotal: lps.length,
      lpWithCommitment: committedLps.length,
      avgCheck: committedLps.length ? Math.round(capitalCommitted / committedLps.length) : 0,
      medianCheck: median(amounts),
      largestCheck: amounts.length ? Math.max(...amounts) : 0,
      activePipeline: activeCount,
      committedDeals: committedCount,
      declinedDeals: lostCount,
      winRatePct,
    },
    channels,
    sizeHistogram,
    topLps,
    growth: {
      newLps: seriesFrom(lpBuckets, months),
      capitalAdded: seriesFrom(capBuckets, months),
    },
    pipeline: {
      funnel,
      lostCount,
      byStage,
      weighted: weightedPipeline,
    },
    breakdowns: { byType, byOwner, byInterest, byTimeline, reUp },
    hygiene: { upcomingFollowUps, withLastContact, pipelineEntries: deals.length },
    meetings: salesMeetings,
  };

  mkdirSync(join(root, "data"), { recursive: true });
  const outPath = join(root, "data", "report.json");
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`Wrote ${outPath}`);
  console.log(
    `  ${currency} ${capitalCommitted.toLocaleString()} committed across ${committedLps.length}/${lps.length} LPs · ` +
      `avg ${report.headline.avgCheck.toLocaleString()} median ${report.headline.medianCheck.toLocaleString()}`
  );
  console.log(
    `  pipeline: ${activeCount} active, ${committedCount} committed, ${lostCount} declined` +
      (winRatePct != null ? ` (win ${winRatePct.toFixed(0)}%)` : "")
  );
  console.log(`  channels: ${channels.map((c) => `${c.label} ${c.lps}`).join(", ")}`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
