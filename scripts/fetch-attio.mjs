// Pull Torus LP data from Attio and compute the fundraising report.
// Emits data/report.json (plaintext, gitignored — encrypt.mjs seals it).
//
// This file is the *adapter*: it fetches raw Attio records/entries and maps
// them to plain rows. All the metric maths lives in lib/compute.mjs, shared
// with the sample generator so the two can never drift.
//
// Two channels live in this workspace:
//   object `lps`             : every LP record. commitment_amount (currency) is
//                              the committed/indicated capital; import_source_test
//                              tags the channel; created_at = when the LP was added.
//   list  `torus_fund_1_...` : the *managed* pipeline. Entry status drives the
//                              funnel; the richer entry fields light up the
//                              breakdown + hygiene sections as they're filled.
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
import { buildReport, monthKey, lastNMonths } from "./lib/compute.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// ---- value helpers (records: r.values ; entries: e.entry_values) -------------
const title = (vals, slug) => statusTitleOf(vals, slug) ?? null;
const money = (vals, slug) => numberOf(vals, slug); // number | undefined
const dateVal = (vals, slug) => dateOf(vals, slug) ?? null;
const boolVal = (vals, slug) => firstValue(vals, slug)?.value === true;
const actorId = (vals, slug) => firstValue(vals, slug)?.referenced_actor_id ?? null;
const currencyCodeOf = (vals, slug) => firstValue(vals, slug)?.currency_code ?? null;
const statusSince = (vals) => firstValue(vals, "status")?.active_from ?? null;
const recordIdOf = (r) => r?.id?.record_id ?? r?.id ?? null;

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

  // LP records -> rows.
  const nameById = {};
  const lps = records.map((r) => {
    const amt = money(r.values, "commitment_amount");
    const name = title(r.values, "lp_name") || "(unnamed)";
    const id = recordIdOf(r);
    if (id) nameById[id] = name;
    return {
      name,
      amount: typeof amt === "number" ? amt : null,
      source: title(r.values, "import_source_test"),
      type: title(r.values, "lp_type"),
      createdAt: r.created_at,
    };
  });
  const currency = records.map((r) => currencyCodeOf(r.values, "commitment_amount")).find(Boolean) || config.currency;

  // Pipeline entries -> deal rows (owner resolved to a name, LP name via parent).
  const nameOf = (id) => members[id] || (id ? id.slice(0, 8) : null);
  const deals = entries.map((e) => {
    const vals = e.entry_values || {};
    const parentId = e.parent_record_id || e.record_id || null;
    const p = numberOf(vals, "probability");
    return {
      name: (parentId && nameById[parentId]) || null,
      status: title(vals, "status"),
      statusSince: statusSince(vals) || null,
      ask: money(vals, "target_commitment"),
      committed: money(vals, "committed"),
      softCircle: money(vals, "soft_circle"),
      amount: money(vals, "commitment_amount"),
      checkMin: money(vals, "check_min"),
      checkMax: money(vals, "check_max"),
      probability: typeof p === "number" ? p : null,
      owner: nameOf(actorId(vals, "owner")),
      interest: title(vals, "interest_level"),
      timeline: title(vals, "decision_timeline"),
      leadSource: title(vals, "lead_source"),
      reUp: firstValue(vals, "re_up") ? boolVal(vals, "re_up") : null,
      lastContact: dateVal(vals, "last_contact_date"),
      nextFollowUp: dateVal(vals, "next_follow_up_date"),
    };
  });

  // Optional meetings -> series + coverage.
  let meetingsSeries = null;
  let meetingsCoverage = null;
  if (meetings) {
    const buckets = Object.fromEntries(months.map((m) => [m, 0]));
    let external = 0;
    for (const m of meetings) {
      const isExternal = (m.participants || []).some(
        (part) => part.email_address && !part.email_address.toLowerCase().endsWith("toruscap.vc")
      );
      if (!isExternal) continue;
      external += 1;
      const mk = monthKey(m.start?.datetime);
      if (inWindow(mk)) buckets[mk] += 1;
    }
    const series = months.map((m) => ({ month: m, value: buckets[m] || 0 }));
    meetingsSeries = { series, total: series.reduce((s, p) => s + p.value, 0) };
    const latest = meetings.map((m) => m.start?.datetime).filter(Boolean).sort().at(-1) || null;
    meetingsCoverage = { total: meetings.length, external, latest };
  }

  const report = buildReport({ lps, deals, config, currency, months, meetingsSeries, meetingsCoverage });

  mkdirSync(join(root, "data"), { recursive: true });
  const outPath = join(root, "data", "report.json");
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  const h = report.headline;
  console.log(`Wrote ${outPath}`);
  console.log(
    `  ${currency} ${h.capitalCommitted.toLocaleString()} committed across ${h.lpWithCommitment}/${h.lpTotal} LPs · ` +
      `avg ${h.avgCheck.toLocaleString()} median ${h.medianCheck.toLocaleString()} · top-5 hold ${h.top5SharePct ?? "—"}%`
  );
  console.log(
    `  pipeline: ${h.activePipeline} active, ${h.committedDeals} committed, ${h.declinedDeals} declined` +
      (h.winRatePct != null ? ` (win ${h.winRatePct.toFixed(0)}%)` : "")
  );
  console.log(`  channels: ${report.channels.map((c) => `${c.label} ${c.lps}`).join(", ")}`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
