// Pure aggregation for the Torus fundraising report.
//
// buildReport({ lps, deals, ... }) -> the full report.json payload. Both the
// live path (fetch-attio.mjs, from Attio) and the preview path
// (make-sample.mjs, from synthetic rows) call this, so the sample can never
// drift from what the real build emits.
//
// Inputs are already normalised to plain rows:
//   lps  : [{ name, amount:number|null, source:string|null, type:string|null, createdAt:ISO }]
//   deals: [{ name, status, statusSince:ISO|null, ask, committed, softCircle, amount,
//             checkMin, checkMax, probability:number|null, owner:string|null,
//             interest, timeline, leadSource, reUp:boolean|null,
//             lastContact:ISO|null, nextFollowUp:ISO|null }]
//
// Everything downstream (app.js) renders from the returned object. Row-level
// `lps`/`deals` are included so the browser can drill down — the whole payload
// is AES-encrypted and password-gated (GP eyes only), like `topLps` already is.

const DAY = 86400000;

// ---- month + series ----------------------------------------------------------
export function monthKey(d) {
  if (!d) return null;
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return null;
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
}
export function lastNMonths(n, end = new Date()) {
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
// Running total of a { series } metric -> its own { series, total }.
function cumulativeOf(metric) {
  let run = 0;
  const series = metric.series.map((p) => {
    run += p.value;
    return { month: p.month, value: run };
  });
  return { series, total: run, current: series.at(-1)?.value || 0, previous: series.at(-2)?.value || 0, momPct: null };
}

// ---- stats -------------------------------------------------------------------
const sum = (a) => a.reduce((s, x) => s + x, 0);
export function median(nums) {
  if (!nums.length) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}
// Distribution over a categorical key -> sorted [{ key, count, capital }].
function distribution(rows, keyFn, amtFn = () => 0) {
  const m = new Map();
  for (const r of rows) {
    const k = keyFn(r);
    if (k == null || k === "") continue;
    const e = m.get(k) || { key: k, count: 0, capital: 0 };
    e.count += 1;
    e.capital += amtFn(r) || 0;
    m.set(k, e);
  }
  return [...m.values()].sort((a, b) => b.capital - a.capital || b.count - a.count);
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
const bandOf = (amt) => HIST.find((b) => amt >= b.min && amt < b.max)?.label ?? null;

// Lorenz curve + Gini for capital concentration across committed LPs.
function concentration(amounts) {
  const n = amounts.length;
  const total = sum(amounts);
  if (!n || !total) {
    return { lorenz: [{ p: 0, share: 0 }, { p: 1, share: 1 }], gini: 0, top: [], exclTop1: { capital: 0, pct: 0 } };
  }
  const asc = [...amounts].sort((a, b) => a - b);
  const lorenz = [{ p: 0, share: 0 }];
  let run = 0;
  asc.forEach((x, i) => {
    run += x;
    lorenz.push({ p: (i + 1) / n, share: run / total });
  });
  // Gini via the sorted-ascending closed form.
  const giniNum = asc.reduce((acc, x, i) => acc + (i + 1) * x, 0);
  const gini = (2 * giniNum) / (n * total) - (n + 1) / n;

  const desc = [...amounts].sort((a, b) => b - a);
  const shareOfTop = (k) => (k <= n ? sum(desc.slice(0, k)) / total : 1);
  const top = [1, 5, 10, 20]
    .filter((k) => k <= n || k === 1)
    .map((k) => ({ n: k, sharePct: +(shareOfTop(Math.min(k, n)) * 100).toFixed(1) }));
  const exclTop1 = { capital: total - desc[0], pct: +(((total - desc[0]) / total) * 100).toFixed(1) };
  return { lorenz, gini: +gini.toFixed(3), top, exclTop1, largest: desc[0] };
}

// ---- main --------------------------------------------------------------------
export function buildReport({
  lps,
  deals,
  config,
  currency,
  now = new Date(),
  months = lastNMonths(config.months, now),
  meetingsSeries = null,
  meetingsCoverage = null,
}) {
  const { wonStatuses, lostStatuses, stageOrder } = config.pipeline;
  const untagged = config.untaggedSourceLabel;
  const inWindow = (mk) => mk && months.includes(mk);
  const todayISO = now.toISOString().slice(0, 10);
  const daysBetween = (iso) => (iso ? Math.max(0, Math.round((now - new Date(iso)) / DAY)) : null);

  // ------------------------------------------------------------------ LP rows
  const lpRows = lps.map((l) => ({
    name: l.name || "(unnamed)",
    amount: typeof l.amount === "number" ? l.amount : null,
    channel: l.source || untagged,
    type: l.type || null,
    createdAt: l.createdAt || null,
    month: monthKey(l.createdAt),
  }));
  const committed = lpRows.filter((l) => typeof l.amount === "number" && l.amount > 0);
  const amounts = committed.map((l) => l.amount);
  const capitalCommitted = sum(amounts);

  // Channels (by capital), with a stable colour slot (alphabetical by label).
  const channelAgg = distribution(lpRows, (l) => l.channel, (l) => (l.amount > 0 ? l.amount : 0)).map((c) => {
    const amts = committed.filter((l) => l.channel === c.key).map((l) => l.amount);
    return {
      label: c.key,
      lps: c.count,
      capital: c.capital,
      avgCheck: amts.length ? Math.round(sum(amts) / amts.length) : 0,
      medianCheck: median(amts),
    };
  });
  const channelOrder = [...channelAgg].map((c) => c.label).sort();
  for (const c of channelAgg) c.colorIndex = channelOrder.indexOf(c.label);

  // Commitment-size distribution + per-band capital.
  const sizeHistogram = HIST.map((b) => {
    const inB = committed.filter((l) => l.amount >= b.min && l.amount < b.max);
    return { label: b.label, count: inB.length, capital: sum(inB.map((l) => l.amount)) };
  });

  // Check size by channel (avg + median).
  const checkByChannel = channelAgg
    .filter((c) => c.lps > 0)
    .map((c) => ({ label: c.label, avgCheck: c.avgCheck, medianCheck: c.medianCheck, lps: c.lps, colorIndex: c.colorIndex }));

  // Concentration (Lorenz / Gini / top-N share / whale dependency).
  const conc = concentration(amounts);

  // Top commitments (gate-only).
  const topLps = [...committed]
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 12)
    .map((l) => ({ name: l.name, amount: l.amount, source: l.channel, type: l.type }));

  // LP-type split (+ capital) and LP-type x channel matrix.
  const byType = distribution(lpRows, (l) => l.type, (l) => (l.amount > 0 ? l.amount : 0)).map((d) => ({
    label: d.key,
    lps: d.count,
    capital: d.capital,
    avgCheck: d.count ? Math.round(d.capital / d.count) : 0,
  }));
  const typeLabels = byType.map((t) => t.label);
  const channelLabels = channelAgg.map((c) => c.label);
  const typeByChannel = {
    rows: typeLabels,
    cols: channelLabels,
    cells: typeLabels.map((t) => channelLabels.map((ch) => lpRows.filter((l) => l.type === t && l.channel === ch).length)),
  };

  // Growth (by LP created_at) + cumulative.
  const lpBuckets = emptyBuckets(months);
  const capBuckets = emptyBuckets(months);
  for (const l of lpRows) {
    if (!inWindow(l.month)) continue;
    lpBuckets[l.month] += 1;
    if (l.amount > 0) capBuckets[l.month] += l.amount;
  }
  const newLps = seriesFrom(lpBuckets, months);
  const capitalAdded = seriesFrom(capBuckets, months);
  const cumulativeCapital = cumulativeOf(capitalAdded);
  const cumulativeLps = cumulativeOf(newLps);
  // Average check to date (cumulative capital / cumulative committed LPs).
  const committedByMonth = emptyBuckets(months);
  for (const l of committed) if (inWindow(l.month)) committedByMonth[l.month] += 1;
  let runCap = 0;
  let runN = 0;
  const avgCheckTrend = {
    series: months.map((m) => {
      runCap += capBuckets[m] || 0;
      runN += committedByMonth[m] || 0;
      return { month: m, value: runN ? Math.round(runCap / runN) : 0 };
    }),
  };
  avgCheckTrend.total = avgCheckTrend.series.at(-1)?.value || 0;

  // -------------------------------------------------------- managed pipeline
  const dealRows = deals.map((d) => {
    const weighted = typeof d.ask === "number" && typeof d.probability === "number" ? Math.round(d.ask * (d.probability / 100)) : null;
    return {
      name: d.name || null,
      status: d.status || "Unassigned",
      ask: typeof d.ask === "number" ? d.ask : null,
      committed: typeof d.committed === "number" ? d.committed : null,
      softCircle: typeof d.softCircle === "number" ? d.softCircle : null,
      amount: typeof d.amount === "number" ? d.amount : null,
      checkMin: typeof d.checkMin === "number" ? d.checkMin : null,
      checkMax: typeof d.checkMax === "number" ? d.checkMax : null,
      probability: typeof d.probability === "number" ? d.probability : null,
      weighted,
      owner: d.owner || null,
      interest: d.interest || null,
      timeline: d.timeline || null,
      leadSource: d.leadSource || null,
      reUp: d.reUp ?? null,
      lastContact: d.lastContact || null,
      nextFollowUp: d.nextFollowUp || null,
      daysSinceContact: daysBetween(d.lastContact),
      daysInStage: daysBetween(d.statusSince),
    };
  });

  const isWon = (s) => wonStatuses.includes(s);
  const isLost = (s) => lostStatuses.includes(s);
  const statusCounts = new Map();
  for (const d of dealRows) statusCounts.set(d.status, (statusCounts.get(d.status) || 0) + 1);

  const funnelStages = [...stageOrder];
  for (const [s] of statusCounts) if (s && !funnelStages.includes(s) && !isLost(s)) funnelStages.push(s);
  const funnel = funnelStages.map((s) => ({ stage: s, count: statusCounts.get(s) || 0, kind: isWon(s) ? "won" : "active" }));
  const lostCount = [...statusCounts].filter(([s]) => isLost(s)).reduce((a, [, c]) => a + c, 0);
  const committedCount = [...statusCounts].filter(([s]) => isWon(s)).reduce((a, [, c]) => a + c, 0);
  const resolved = committedCount + lostCount;
  const winRatePct = resolved ? (committedCount / resolved) * 100 : null;
  const activeCount = dealRows.length - committedCount - lostCount;

  const dealValue = (d) => d.committed ?? d.amount ?? d.ask ?? 0;
  const byStage = [...statusCounts.entries()]
    .map(([stage, count]) => {
      const ds = dealRows.filter((d) => d.status === stage);
      return {
        stage: stage || "Unassigned",
        count,
        amount: sum(ds.map(dealValue)),
        weighted: sum(ds.map((d) => d.weighted || 0)),
        kind: isWon(stage) ? "won" : isLost(stage) ? "lost" : "active",
      };
    })
    .sort((a, b) => b.amount - a.amount || b.count - a.count);

  // Probability-weighted pipeline by (active) stage.
  const weightedByStage = funnel
    .filter((s) => s.kind !== "won")
    .map((s) => {
      const ds = dealRows.filter((d) => d.status === s.stage);
      const cov = ds.filter((d) => d.weighted != null);
      return { stage: s.stage, weighted: sum(cov.map((d) => d.weighted)), coverage: cov.length, count: ds.length };
    })
    .filter((s) => s.count > 0);

  const weightedRows = dealRows.filter((d) => d.weighted != null);
  const weighted = {
    total: sum(weightedRows.map((d) => d.weighted)),
    coverage: weightedRows.length,
    ask: sum(dealRows.map((d) => d.ask || 0)),
  };

  // Commitment ladder: total ask -> soft-circle -> committed.
  const commitmentLadder = {
    ask: sum(dealRows.map((d) => d.ask || 0)),
    softCircle: sum(dealRows.map((d) => d.softCircle || 0)),
    committed: sum(dealRows.map((d) => d.committed || 0)),
  };

  // Expected capital by decision timeline (count / ask / weighted).
  const timelineKeys = [...new Set(dealRows.map((d) => d.timeline).filter(Boolean))];
  const expectedByTimeline = timelineKeys
    .map((t) => {
      const ds = dealRows.filter((d) => d.timeline === t);
      return { label: t, deals: ds.length, ask: sum(ds.map((d) => d.ask || 0)), weighted: sum(ds.map((d) => d.weighted || 0)) };
    })
    .sort((a, b) => b.weighted - a.weighted || b.deals - a.deals);

  // Deal aging: time-in-stage for active deals, by stage.
  const agingByStage = funnel
    .filter((s) => s.kind === "active")
    .map((s) => {
      const ds = dealRows.filter((d) => d.status === s.stage && d.daysInStage != null);
      const days = ds.map((d) => d.daysInStage);
      return { stage: s.stage, count: ds.length, avgDays: days.length ? Math.round(sum(days) / days.length) : null, maxDays: days.length ? Math.max(...days) : null };
    })
    .filter((s) => s.count > 0);

  // Check-range distribution (from checkMin/checkMax midpoint).
  const rangeRows = dealRows.filter((d) => d.checkMin != null || d.checkMax != null);
  const checkRange = HIST.map((b) => ({
    label: b.label,
    count: rangeRows.filter((d) => {
      const mid = d.checkMin != null && d.checkMax != null ? (d.checkMin + d.checkMax) / 2 : d.checkMin ?? d.checkMax;
      return mid >= b.min && mid < b.max;
    }).length,
  })).filter((b) => b.count > 0);

  // By GP owner (enriched with win rate).
  const ownerKeys = [...new Set(dealRows.map((d) => d.owner).filter(Boolean))];
  const byOwner = ownerKeys
    .map((o) => {
      const ds = dealRows.filter((d) => d.owner === o);
      const won = ds.filter((d) => isWon(d.status)).length;
      const lost = ds.filter((d) => isLost(d.status)).length;
      const res = won + lost;
      return {
        label: o,
        deals: ds.length,
        capital: sum(ds.map((d) => d.committed || d.ask || 0)),
        won,
        lost,
        winRate: res ? Math.round((won / res) * 100) : null,
      };
    })
    .sort((a, b) => b.capital - a.capital || b.deals - a.deals);

  const byInterest = distribution(dealRows, (d) => d.interest).map((d) => ({ label: d.key, deals: d.count }));
  const byTimeline = distribution(dealRows, (d) => d.timeline).map((d) => ({ label: d.key, deals: d.count }));
  const byLeadSource = distribution(dealRows, (d) => d.leadSource).map((d) => ({ label: d.key, deals: d.count }));
  const reUpRows = dealRows.filter((d) => d.reUp !== null);
  const reUp = reUpRows.length ? { reUp: reUpRows.filter((d) => d.reUp).length, new: reUpRows.filter((d) => !d.reUp).length } : null;

  // Interest x timeline matrix.
  const interestKeys = [...new Set(dealRows.map((d) => d.interest).filter(Boolean))];
  const interestByTimeline = interestKeys.length && timelineKeys.length
    ? {
        rows: interestKeys,
        cols: timelineKeys,
        cells: interestKeys.map((iv) => timelineKeys.map((t) => dealRows.filter((d) => d.interest === iv && d.timeline === t).length)),
      }
    : null;

  // Hygiene: follow-ups, contact recency, stalled deals.
  const upcomingFollowUps = dealRows
    .filter((d) => d.nextFollowUp)
    .map((d) => ({ date: d.nextFollowUp, status: d.status, owner: d.owner, name: d.name, overdue: d.nextFollowUp < todayISO, daysUntil: Math.round((new Date(d.nextFollowUp) - now) / DAY) }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const withLastContact = dealRows.filter((d) => d.lastContact).length;
  const RECENCY = [
    { label: "< 7 days", min: 0, max: 7 },
    { label: "7–30 days", min: 7, max: 30 },
    { label: "30–90 days", min: 30, max: 90 },
    { label: "90+ days", min: 90, max: Infinity },
  ];
  const contactRecency = RECENCY.map((b) => ({
    label: b.label,
    count: dealRows.filter((d) => d.daysSinceContact != null && d.daysSinceContact >= b.min && d.daysSinceContact < b.max).length,
  }));
  const noContactCount = dealRows.filter((d) => d.lastContact == null).length;
  const stalled = dealRows
    .filter((d) => !isWon(d.status) && !isLost(d.status) && (d.daysSinceContact == null || d.daysSinceContact > 45))
    .map((d) => ({ name: d.name, status: d.status, owner: d.owner, daysSinceContact: d.daysSinceContact }))
    .sort((a, b) => (b.daysSinceContact ?? 1e9) - (a.daysSinceContact ?? 1e9));

  // Field-coverage map (honest empty states / hygiene nudge).
  const pop = (fn) => dealRows.filter(fn).length;
  const coverageFields = [
    { key: "target_commitment", label: "Target commitment (ask)", populated: pop((d) => d.ask != null), total: dealRows.length },
    { key: "probability", label: "Probability %", populated: pop((d) => d.probability != null), total: dealRows.length },
    { key: "owner", label: "GP owner", populated: pop((d) => d.owner), total: dealRows.length },
    { key: "interest_level", label: "Interest level", populated: pop((d) => d.interest), total: dealRows.length },
    { key: "decision_timeline", label: "Decision timeline", populated: pop((d) => d.timeline), total: dealRows.length },
    { key: "check_range", label: "Check range", populated: pop((d) => d.checkMin != null || d.checkMax != null), total: dealRows.length },
    { key: "last_contact_date", label: "Last contact date", populated: withLastContact, total: dealRows.length },
    { key: "re_up", label: "Existing LP / re-up", populated: reUpRows.length, total: dealRows.length },
    { key: "lp_type", label: "LP type", populated: lpRows.filter((l) => l.type).length, total: lpRows.length },
  ];

  // -------------------------------------------------------------- headline
  const fundTarget = config.fundTarget ?? null;
  const remainingToTarget = fundTarget ? Math.max(0, fundTarget - capitalCommitted) : null;
  const coverageRatio = remainingToTarget && remainingToTarget > 0 ? weighted.total / remainingToTarget : null;

  return {
    meta: {
      generatedAt: now.toISOString(),
      currency,
      months,
      windowMonths: config.months,
      fundTarget,
      generatedFor: "Torus Capital GPs",
      coverage: {
        lpTotal: lpRows.length,
        lpWithCommitment: committed.length,
        pipelineEntries: dealRows.length,
        fields: coverageFields,
        meetings: meetingsCoverage,
      },
    },
    headline: {
      capitalCommitted,
      fundTarget,
      pctToTarget: fundTarget ? (capitalCommitted / fundTarget) * 100 : null,
      remainingToTarget,
      lpTotal: lpRows.length,
      lpWithCommitment: committed.length,
      avgCheck: committed.length ? Math.round(capitalCommitted / committed.length) : 0,
      medianCheck: median(amounts),
      largestCheck: amounts.length ? Math.max(...amounts) : 0,
      activePipeline: activeCount,
      committedDeals: committedCount,
      declinedDeals: lostCount,
      winRatePct,
      weightedPipeline: weighted.total,
      askPipeline: weighted.ask,
      softCirclePipeline: commitmentLadder.softCircle,
      coverageRatio,
      top1SharePct: conc.top.find((t) => t.n === 1)?.sharePct ?? null,
      top5SharePct: conc.top.find((t) => t.n === 5)?.sharePct ?? null,
      top10SharePct: conc.top.find((t) => t.n === 10)?.sharePct ?? null,
      giniCoefficient: conc.gini,
    },
    channels: channelAgg,
    sizeHistogram,
    checkByChannel,
    concentration: conc,
    topLps,
    growth: { newLps, capitalAdded, cumulativeCapital, cumulativeLps, avgCheckTrend },
    pipeline: {
      funnel,
      lostCount,
      byStage,
      weighted,
      weightedByStage,
      commitmentLadder,
      expectedByTimeline,
      agingByStage,
      checkRange,
    },
    breakdowns: { byType, byOwner, byInterest, byTimeline, byLeadSource, reUp, typeByChannel, interestByTimeline },
    hygiene: { upcomingFollowUps, overdueCount: upcomingFollowUps.filter((f) => f.overdue).length, contactRecency, noContactCount, stalled, withLastContact, pipelineEntries: dealRows.length },
    meetings: meetingsSeries,
    // Row-level detail for client-side drill-down (behind the gate).
    rows: { lps: lpRows, deals: dealRows },
  };
}
