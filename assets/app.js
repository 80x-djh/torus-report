// Torus report: password gate -> AES-GCM decrypt -> render dashboard.
// Self-contained; no external dependencies. Mirrors scripts/lib/crypto.mjs.

const PBKDF2_ITERATIONS = 250000; // must match config.mjs
const ENC_URL = "report.enc.json";

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function deriveKey(password, salt, iterations) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );
}

async function decryptEnvelope(envelope, password) {
  const salt = b64ToBytes(envelope.kdf.salt);
  const iv = b64ToBytes(envelope.cipher.iv);
  const ct = b64ToBytes(envelope.ct);
  const key = await deriveKey(password, salt, envelope.kdf.iterations || PBKDF2_ITERATIONS);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
  return JSON.parse(dec.decode(plain));
}

// ---- formatting --------------------------------------------------------------
let CURRENCY = "AUD";
const SYMBOL = { AUD: "A$", USD: "$", GBP: "£", EUR: "€" };
const sym = () => SYMBOL[CURRENCY] || "";

function fmtMoney(n) {
  const s = sym();
  const abs = Math.abs(n || 0);
  if (abs >= 1e6) return `${s}${(n / 1e6).toFixed(abs >= 1e7 ? 0 : 2)}M`;
  if (abs >= 1e3) return `${s}${(n / 1e3).toFixed(abs >= 1e5 ? 0 : 1)}k`;
  return `${s}${(n || 0).toLocaleString()}`;
}
function fmtMoneyFull(n) {
  return `${sym()}${Math.round(n || 0).toLocaleString()}`;
}
function fmtInt(n) {
  return (n || 0).toLocaleString();
}
function fmtPct(n, dp = 0) {
  return `${(n || 0).toFixed(dp)}%`;
}
function monthLabel(key) {
  const [y, m] = key.split("-");
  return new Date(Date.UTC(+y, +m - 1, 1)).toLocaleString("en", { month: "short" }) + " " + y.slice(2);
}
function esc(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

// categorical hues (fixed order) + status
const CAT = ["var(--cat-0)", "var(--cat-1)", "var(--cat-2)", "var(--cat-3)"];
const catColor = (i) => CAT[((i % CAT.length) + CAT.length) % CAT.length];
const kindColor = { won: "var(--won)", lost: "var(--lost)", active: "var(--active)" };

// ---- delta pill --------------------------------------------------------------
function deltaHtml(momPct) {
  if (momPct === null) return `<div class="delta flat">new this month</div>`;
  if (momPct === 0) return `<div class="delta flat">→ 0% vs last month</div>`;
  const up = momPct > 0;
  return `<div class="delta ${up ? "up" : "down"}">${up ? "↑" : "↓"} ${Math.abs(momPct).toFixed(0)}% vs last month</div>`;
}

// ---- vertical bar chart (single series over months) --------------------------
function barChartV(metric, { money = false, color = "var(--accent)" } = {}) {
  const W = 480, H = 190;
  const padL = 8, padR = 8, padT = 16, padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const pts = metric.series;
  const max = Math.max(1, ...pts.map((p) => p.value));
  const n = pts.length;
  const slot = plotW / n;
  const bw = Math.min(34, slot * 0.62);
  const fmt = money ? fmtMoney : fmtInt;
  const fmtFull = money ? fmtMoneyFull : fmtInt;

  let grid = "";
  for (let i = 1; i <= 3; i++) {
    const y = padT + plotH - (plotH * i) / 3;
    grid += `<line class="gridline" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"/>`;
  }
  let bars = "";
  pts.forEach((p, i) => {
    const cx = padL + slot * i + slot / 2;
    const h = (p.value / max) * plotH;
    const x = cx - bw / 2;
    const y = padT + plotH - h;
    const labelEvery = n > 8 ? 2 : 1;
    bars += `<rect class="bar" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(h, p.value > 0 ? 2 : 0).toFixed(1)}" rx="4" fill="${color}" data-tip="${monthLabel(p.month)}: ${fmtFull(p.value)}"/>`;
    if (i % labelEvery === 0 || i === n - 1) {
      bars += `<text class="axis-label" x="${cx.toFixed(1)}" y="${(H - 6).toFixed(1)}" text-anchor="middle">${monthLabel(p.month)}</text>`;
    }
    if (i === n - 1 && p.value > 0) {
      bars += `<text class="val-label" x="${cx.toFixed(1)}" y="${(y - 5).toFixed(1)}" text-anchor="middle">${fmt(p.value)}</text>`;
    }
  });
  const baseY = padT + plotH;
  return `<svg viewBox="0 0 ${W} ${H}" role="img">${grid}<line class="baseline" x1="${padL}" y1="${baseY}" x2="${W - padR}" y2="${baseY}"/>${bars}</svg>`;
}

// ---- categorical histogram (count per bucket) --------------------------------
function histogramChart(buckets) {
  const W = 480, H = 210;
  const padL = 8, padR = 8, padT = 18, padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const max = Math.max(1, ...buckets.map((b) => b.count));
  const n = buckets.length;
  const slot = plotW / n;
  const bw = Math.min(46, slot * 0.7);

  let grid = "";
  for (let i = 1; i <= 3; i++) {
    const y = padT + plotH - (plotH * i) / 3;
    grid += `<line class="gridline" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"/>`;
  }
  let bars = "";
  buckets.forEach((b, i) => {
    const cx = padL + slot * i + slot / 2;
    const h = (b.count / max) * plotH;
    const x = cx - bw / 2;
    const y = padT + plotH - h;
    bars += `<rect class="bar" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(h, b.count > 0 ? 2 : 0).toFixed(1)}" rx="4" fill="var(--accent)" data-tip="${esc(b.label)}: ${b.count} LP${b.count === 1 ? "" : "s"} · ${fmtMoneyFull(b.capital)}"/>`;
    if (b.count > 0) bars += `<text class="val-label" x="${cx.toFixed(1)}" y="${(y - 5).toFixed(1)}" text-anchor="middle">${b.count}</text>`;
    bars += `<text class="axis-label" x="${cx.toFixed(1)}" y="${(padT + plotH + 13).toFixed(1)}" text-anchor="middle">${esc(b.label.replace(/A\$/g, ""))}</text>`;
  });
  const baseY = padT + plotH;
  return `<svg viewBox="0 0 ${W} ${H}" role="img">${grid}<line class="baseline" x1="${padL}" y1="${baseY}" x2="${W - padR}" y2="${baseY}"/>${bars}</svg>`;
}

// ---- horizontal bars (funnel / breakdowns) -----------------------------------
// rows: [{label, value, color, valueText, tip, note}]
function hbars(rows) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return `<div class="hbars">${rows
    .map((r) => {
      const pct = (r.value / max) * 100;
      const dot = r.color ? `<span class="dot" style="background:${r.color}"></span>` : "";
      return `<div class="hbar" data-tip="${esc(r.tip || `${r.label}: ${r.valueText ?? r.value}`)}">
        <div class="hb-label">${dot}${esc(r.label)}</div>
        <div class="hb-track"><div class="hb-fill" style="width:${pct.toFixed(1)}%;background:${r.color || "var(--accent)"}"></div></div>
        <div class="hb-val">${r.valueText ?? r.value}${r.note ? ` <span class="muted">${esc(r.note)}</span>` : ""}</div>
      </div>`;
    })
    .join("")}</div>`;
}

// ---- stacked share bar (channels by capital) ---------------------------------
function shareBar(items) {
  const total = items.reduce((s, x) => s + x.value, 0) || 1;
  const segs = items
    .map((it) => {
      const pct = (it.value / total) * 100;
      const label = pct >= 12 ? `<span>${fmtPct(pct)}</span>` : "";
      return `<div class="seg" style="width:${pct.toFixed(2)}%;background:${it.color}" data-tip="${esc(it.label)}: ${fmtMoneyFull(it.value)} (${fmtPct(pct)})">${label}</div>`;
    })
    .join("");
  return `<div class="share">${segs}</div>`;
}

// ---- section renderers -------------------------------------------------------
function renderHero(r) {
  const h = r.headline;
  const el = document.getElementById("hero");
  let right;
  if (h.fundTarget) {
    const pct = Math.min(100, h.pctToTarget || 0);
    right = `<div class="hero-right">
      <div class="meter-row"><span>Progress to target</span><b class="num">${fmtPct(h.pctToTarget, 1)}</b></div>
      <div class="meter-track"><div class="meter-fill" style="width:${pct.toFixed(1)}%"></div></div>
      <div class="meter-row"><span>${fmtMoneyFull(h.capitalCommitted)}</span><span>of ${fmtMoneyFull(h.fundTarget)} target</span></div>
    </div>`;
  } else {
    const facts = [
      { k: "Median check", v: fmtMoney(h.medianCheck) },
      { k: "Largest check", v: fmtMoney(h.largestCheck) },
      { k: "Avg check", v: fmtMoney(h.avgCheck) },
      { k: "Active pipeline", v: `${h.activePipeline} deals` },
    ];
    right = `<div class="hero-right"><div class="hero-facts">${facts
      .map((f) => `<div class="f"><span class="fk">${f.k}</span><span class="fv num">${f.v}</span></div>`)
      .join("")}</div></div>`;
  }
  el.innerHTML = `
    <div class="hero-left">
      <p class="label">Capital committed · Fund I</p>
      <div class="big num">${fmtMoney(h.capitalCommitted)}</div>
      <p class="sub">across ${h.lpWithCommitment} of ${h.lpTotal} LPs with a recorded commitment${h.fundTarget ? "" : ` · avg ${fmtMoney(h.avgCheck)} · median ${fmtMoney(h.medianCheck)}`}</p>
    </div>
    ${right}`;
}

function renderTiles(r) {
  const h = r.headline;
  const tiles = [
    { accent: "--cat-0", k: "Total LPs", v: fmtInt(h.lpTotal), sub: `${h.lpWithCommitment} with a commitment` },
    { accent: "--cat-2", k: "Avg check", v: fmtMoney(h.avgCheck), sub: `median ${fmtMoney(h.medianCheck)}` },
    { accent: "--cat-3", k: "Managed pipeline", v: `${h.activePipeline} active`, sub: `${r.pipeline.funnel.reduce((a, s) => a + s.count, 0) + r.pipeline.lostCount} tracked deals` },
    { accent: "--won", k: "Win rate", v: h.winRatePct == null ? "—" : fmtPct(h.winRatePct), sub: `${h.committedDeals} committed · ${h.declinedDeals} declined` },
  ];
  document.getElementById("tiles").innerHTML = tiles
    .map(
      (t) => `<div class="tile" style="--accent:var(${t.accent})">
        <p class="k"><span class="dot"></span>${t.k}</p>
        <div class="v num">${t.v}</div>
        <div class="sub">${t.sub}</div>
      </div>`
    )
    .join("");
}

function renderChannels(r) {
  const ch = r.channels || [];
  if (!ch.length) return;
  const items = ch.map((c) => ({ label: c.label, value: c.capital, color: catColor(c.colorIndex) }));
  const legend = ch
    .map(
      (c) => `<div class="li"><span class="dot" style="background:${catColor(c.colorIndex)}"></span>${esc(c.label)} — <b>${fmtInt(c.lps)} LPs</b> · <b>${fmtMoney(c.capital)}</b> · avg <b>${fmtMoney(c.avgCheck)}</b></div>`
    )
    .join("");
  document.getElementById("channels-section").innerHTML = `
    <div class="section-head"><h2>Capital by channel</h2><span class="hint">where the commitments come from</span></div>
    <div class="card">
      ${shareBar(items)}
      <div class="legend">${legend}</div>
    </div>`;
}

function renderDistribution(r) {
  const buckets = r.sizeHistogram || [];
  const top = r.topLps || [];
  const chColor = {};
  (r.channels || []).forEach((c) => (chColor[c.label] = catColor(c.colorIndex)));
  const rows = top
    .map(
      (l, i) => `<tr>
        <td class="rank">${i + 1}</td>
        <td>${esc(l.name)}</td>
        <td>${l.source ? `<span class="dot" style="background:${chColor[l.source] || "var(--muted)"}"></span>${esc(l.source)}` : ""}</td>
        <td class="num">${fmtMoneyFull(l.amount)}</td>
      </tr>`
    )
    .join("");
  document.getElementById("dist-section").innerHTML = `
    <div class="grid-2">
      <div class="card">
        <h3>Commitment size distribution</h3>
        <p class="csub">LPs by commitment band</p>
        ${histogramChart(buckets)}
      </div>
      <div class="card">
        <h3>Top commitments</h3>
        <p class="csub">largest ${top.length} LP commitments</p>
        <table class="tbl">
          <thead><tr><th class="rank">#</th><th>LP</th><th>Channel</th><th class="num">Commitment</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>`;
}

function renderPipeline(r) {
  const p = r.pipeline;
  const funnelRows = p.funnel.map((s) => ({
    label: s.stage,
    value: s.count,
    color: kindColor[s.kind] || "var(--active)",
    valueText: String(s.count),
    tip: `${s.stage}: ${s.count} deal${s.count === 1 ? "" : "s"}`,
  }));
  if (p.lostCount) {
    funnelRows.push({
      label: "Declined",
      value: p.lostCount,
      color: kindColor.lost,
      valueText: String(p.lostCount),
      tip: `Declined / lost: ${p.lostCount} deal${p.lostCount === 1 ? "" : "s"}`,
    });
  }
  const anyValue = p.byStage.some((s) => s.amount > 0);
  const stageRows = p.byStage
    .map(
      (s) => `<tr>
        <td><span class="pill ${s.kind}">${esc(s.stage)}</span></td>
        <td class="num">${fmtInt(s.count)}</td>
        <td class="num">${anyValue ? fmtMoneyFull(s.amount) : "—"}</td>
      </tr>`
    )
    .join("");
  const weighted =
    p.weighted && p.weighted.coverage > 0
      ? `<p class="csub">Probability-weighted pipeline: <b>${fmtMoneyFull(p.weighted.total)}</b> (from ${p.weighted.coverage} deals with an ask × probability)</p>`
      : `<p class="csub">Pipeline value shows deal counts — target/committed $ and probability aren't recorded on these entries yet.</p>`;
  document.getElementById("pipeline-section").innerHTML = `
    <div class="section-head"><h2>Managed pipeline</h2><span class="hint">actively-tracked LP conversations</span></div>
    <div class="grid-2">
      <div class="card">
        <h3>Funnel</h3>
        <p class="csub">deals by stage${r.headline.winRatePct != null ? ` · win rate ${fmtPct(r.headline.winRatePct)}` : ""}</p>
        ${hbars(funnelRows)}
      </div>
      <div class="card">
        <h3>Stage detail</h3>
        ${weighted}
        <table class="tbl">
          <thead><tr><th>Stage</th><th class="num">Deals</th><th class="num">Value</th></tr></thead>
          <tbody>${stageRows}</tbody>
        </table>
      </div>
    </div>`;
}

function renderGrowth(r) {
  const g = r.growth;
  document.getElementById("growth-section").innerHTML = `
    <div class="section-head"><h2>Growth</h2><span class="hint">trailing ${r.meta.windowMonths} months</span></div>
    <div class="grid-2">
      <div class="card">
        <h3>New LPs added</h3>
        <p class="csub">${r.meta.windowMonths}-month total: ${fmtInt(g.newLps.total)}</p>
        ${barChartV(g.newLps, { color: "var(--cat-0)" })}
      </div>
      <div class="card">
        <h3>Capital added</h3>
        <p class="csub">${r.meta.windowMonths}-month total: ${fmtMoney(g.capitalAdded.total)}</p>
        ${barChartV(g.capitalAdded, { money: true, color: "var(--cat-2)" })}
      </div>
    </div>`;
}

function renderBreakdowns(r) {
  const b = r.breakdowns || {};
  const cards = [];
  const catRows = (arr, valueKey, money) =>
    arr.map((d, i) => ({
      label: d.label,
      value: d[valueKey],
      color: catColor(i),
      valueText: money ? fmtMoney(d.capital) : String(d[valueKey]),
      note: money ? `${d[valueKey]}` : undefined,
    }));
  if (b.byType?.length) cards.push({ title: "LP type", sub: "by count", body: hbars(catRows(b.byType, "lps")) });
  if (b.byOwner?.length) cards.push({ title: "By GP owner", sub: "deals owned", body: hbars(catRows(b.byOwner, "deals")) });
  if (b.byInterest?.length) cards.push({ title: "Interest level", sub: "deals", body: hbars(catRows(b.byInterest, "deals")) });
  if (b.byTimeline?.length) cards.push({ title: "Decision timeline", sub: "deals", body: hbars(catRows(b.byTimeline, "deals")) });
  if (b.reUp) {
    cards.push({
      title: "Existing LP / re-up",
      sub: "deals",
      body: hbars([
        { label: "Re-up", value: b.reUp.reUp, color: catColor(2), valueText: String(b.reUp.reUp) },
        { label: "New", value: b.reUp.new, color: catColor(0), valueText: String(b.reUp.new) },
      ]),
    });
  }
  const el = document.getElementById("breakdowns-section");
  if (!cards.length) {
    el.innerHTML = "";
    return;
  }
  el.innerHTML = `
    <div class="section-head"><h2>Breakdowns</h2></div>
    <div class="grid-3">${cards
      .map((c) => `<div class="card"><h3>${esc(c.title)}</h3><p class="csub">${esc(c.sub)}</p>${c.body}</div>`)
      .join("")}</div>`;
}

function renderCoverage(r) {
  const fields = r.meta.coverage?.fields || [];
  if (!fields.length) return;
  const rows = fields
    .map((f) => {
      const pct = f.total ? (f.populated / f.total) * 100 : 0;
      return `<div class="cov-row" data-tip="${esc(f.label)}: ${f.populated}/${f.total} populated">
        <span class="cov-label">${esc(f.label)}</span>
        <div class="cov-track"><div class="cov-fill${pct === 0 ? " empty" : ""}" style="width:${Math.max(pct, 0).toFixed(1)}%"></div></div>
        <span class="cov-pct">${f.populated}/${f.total}</span>
      </div>`;
    })
    .join("");
  const populated = fields.filter((f) => f.populated > 0).length;
  document.getElementById("coverage-section").innerHTML = `
    <div class="section-head"><h2>CRM data coverage</h2><span class="hint">${populated}/${fields.length} tracked fields in use — these sections light up as they're filled in Attio</span></div>
    <div class="card"><div class="coverage">${rows}</div></div>`;
}

function renderCaveats(r) {
  const notes = [];
  // front-load note
  const g = r.growth?.newLps;
  if (g && g.total > 0) {
    const peak = g.series.reduce((m, p) => (p.value > m.value ? p : m), g.series[0]);
    if (peak.value / g.total >= 0.7) {
      notes.push(
        `Most LPs (${peak.value} of ${g.total}) were added to Attio in ${monthLabel(peak.month)}, so month-over-month growth reflects that initial import rather than steady-state deal flow.`
      );
    }
  }
  // pipeline $ note
  const anyStageValue = (r.pipeline?.byStage || []).some((s) => s.amount > 0);
  if (!anyStageValue) {
    notes.push(
      `Capital committed is computed from the LP records (which carry commitment amounts). The 17 managed-pipeline entries don't yet have deal-level target/committed $, so the funnel shows counts.`
    );
  }
  // meetings
  const mc = r.meta.coverage?.meetings;
  if (mc) {
    notes.push(
      `Meetings: ${fmtInt(mc.external)} external of ${fmtInt(mc.total)} calendar events (latest ${mc.latest ? new Date(mc.latest).toLocaleDateString("en", { month: "short", year: "numeric" }) : "n/a"}). Not linked to LP records in Attio — treat as a rough activity proxy.`
    );
  }
  document.getElementById("caveat").innerHTML = notes.map((n) => `<div class="note">${esc(n)}</div>`).join("");
}

// ---- tooltip -----------------------------------------------------------------
function wireTooltips() {
  const tip = document.getElementById("tip");
  document.querySelectorAll("[data-tip]").forEach((el) => {
    el.addEventListener("mousemove", (e) => {
      tip.textContent = el.getAttribute("data-tip");
      tip.style.left = e.clientX + 12 + "px";
      tip.style.top = e.clientY - 8 + "px";
      tip.style.opacity = "1";
    });
    el.addEventListener("mouseleave", () => (tip.style.opacity = "0"));
  });
}

// ---- render ------------------------------------------------------------------
function render(report) {
  CURRENCY = report.meta.currency || "AUD";
  document.getElementById("ccy").textContent = CURRENCY;
  const gen = new Date(report.meta.generatedAt);
  document.getElementById("meta").textContent = `Generated ${gen.toLocaleString("en", {
    dateStyle: "medium",
    timeStyle: "short",
  })} · ${CURRENCY} · trailing ${report.meta.windowMonths} months`;

  renderHero(report);
  renderTiles(report);
  renderChannels(report);
  renderDistribution(report);
  renderPipeline(report);
  renderGrowth(report);
  renderBreakdowns(report);
  renderCoverage(report);
  renderCaveats(report);

  wireTooltips();
  document.getElementById("gate").classList.add("hidden");
  document.getElementById("app").classList.remove("hidden");
}

// ---- gate wiring -------------------------------------------------------------
let ENVELOPE = null;

async function boot() {
  try {
    // Cache-bust so a stale CDN edge can never serve an old encrypted payload
    // (a mismatched verifier would otherwise read as "wrong password").
    const res = await fetch(`${ENC_URL}?v=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error(String(res.status));
    ENVELOPE = await res.json();
  } catch (e) {
    document.getElementById("gate-error").textContent =
      "Report data unavailable. It may not have been published yet.";
  }
}

async function unlock(ev) {
  ev.preventDefault();
  const input = document.getElementById("pw");
  const btn = document.getElementById("unlock-btn");
  const err = document.getElementById("gate-error");
  const pw = input.value;
  err.textContent = "";
  if (!pw || !ENVELOPE) return;

  btn.disabled = true;
  btn.textContent = "Unlocking…";
  try {
    if (ENVELOPE.verifier) {
      const h = await sha256Hex(pw);
      if (h !== ENVELOPE.verifier) throw new Error("bad-password");
    }
    const report = await decryptEnvelope(ENVELOPE, pw);
    sessionStorage.setItem("torus-ok", "1");
    render(report);
  } catch (e) {
    err.textContent = "Incorrect password.";
    btn.disabled = false;
    btn.textContent = "Unlock report";
    input.select();
  }
}

document.addEventListener("DOMContentLoaded", () => {
  boot();
  document.getElementById("gate-form").addEventListener("submit", unlock);
});
