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
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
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
const fmtMoneyFull = (n) => `${sym()}${Math.round(n || 0).toLocaleString()}`;
const fmtInt = (n) => (n || 0).toLocaleString();
const fmtPct = (n, dp = 0) => `${(n || 0).toFixed(dp)}%`;
function monthLabel(key) {
  const [y, m] = key.split("-");
  return new Date(Date.UTC(+y, +m - 1, 1)).toLocaleString("en", { month: "short" }) + " " + y.slice(2);
}
function esc(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}
// Commitment-size bands — mirror scripts/lib/compute.mjs so client-side drill
// filters match the server-computed histogram exactly.
const BANDS = [
  { label: "< A$5k", min: 0, max: 5000 },
  { label: "A$5k–10k", min: 5000, max: 10000 },
  { label: "A$10k–25k", min: 10000, max: 25000 },
  { label: "A$25k–50k", min: 25000, max: 50000 },
  { label: "A$50k–100k", min: 50000, max: 100000 },
  { label: "A$100k–250k", min: 100000, max: 250000 },
  { label: "A$250k+", min: 250000, max: Infinity },
];
const bandOf = (amt) => BANDS.find((b) => amt >= b.min && amt < b.max)?.label ?? null;

// categorical hues (fixed order) + status
const CAT = ["var(--cat-0)", "var(--cat-1)", "var(--cat-2)", "var(--cat-3)"];
const catColor = (i) => CAT[((i % CAT.length) + CAT.length) % CAT.length];
const kindColor = { won: "var(--won)", lost: "var(--lost)", active: "var(--active)" };

let REPORT = null; // decrypted payload, kept for drill-down handlers
let CHANNEL_COLOR = {}; // label -> css var

// ---- delta pill --------------------------------------------------------------
function deltaHtml(momPct) {
  if (momPct === null || momPct === undefined) return `<div class="delta flat">new this month</div>`;
  if (momPct === 0) return `<div class="delta flat">→ 0% vs last month</div>`;
  const up = momPct > 0;
  return `<div class="delta ${up ? "up" : "down"}">${up ? "↑" : "↓"} ${Math.abs(momPct).toFixed(0)}% vs last month</div>`;
}

// ---- vertical bar chart (single series over months) --------------------------
function barChartV(metric, { money = false, color = "var(--accent)" } = {}) {
  const W = 480, H = 190;
  const padL = 8, padR = 8, padT = 16, padB = 22;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const pts = metric.series;
  const max = Math.max(1, ...pts.map((p) => p.value));
  const n = pts.length, slot = plotW / n, bw = Math.min(34, slot * 0.62);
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
    const x = cx - bw / 2, y = padT + plotH - h;
    const labelEvery = n > 8 ? 2 : 1;
    bars += `<rect class="bar" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(h, p.value > 0 ? 2 : 0).toFixed(1)}" rx="4" fill="${color}" data-tip="${monthLabel(p.month)}: ${fmtFull(p.value)}"/>`;
    if (i % labelEvery === 0 || i === n - 1)
      bars += `<text class="axis-label" x="${cx.toFixed(1)}" y="${(H - 6).toFixed(1)}" text-anchor="middle">${monthLabel(p.month)}</text>`;
    if (i === n - 1 && p.value > 0)
      bars += `<text class="val-label" x="${cx.toFixed(1)}" y="${(y - 5).toFixed(1)}" text-anchor="middle">${fmt(p.value)}</text>`;
  });
  const baseY = padT + plotH;
  return `<svg viewBox="0 0 ${W} ${H}" role="img">${grid}<line class="baseline" x1="${padL}" y1="${baseY}" x2="${W - padR}" y2="${baseY}"/>${bars}</svg>`;
}

// ---- line / area chart (cumulative series) -----------------------------------
function lineChart(metric, { money = false, color = "var(--cat-2)" } = {}) {
  const W = 480, H = 190;
  const padL = 8, padR = 8, padT = 16, padB = 22;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const pts = metric.series;
  const max = Math.max(1, ...pts.map((p) => p.value));
  const n = pts.length;
  const fmt = money ? fmtMoney : fmtInt;
  const fmtFull = money ? fmtMoneyFull : fmtInt;
  const x = (i) => padL + (plotW * i) / Math.max(1, n - 1);
  const y = (v) => padT + plotH - (v / max) * plotH;
  let grid = "";
  for (let i = 1; i <= 3; i++) {
    const gy = padT + plotH - (plotH * i) / 3;
    grid += `<line class="gridline" x1="${padL}" y1="${gy.toFixed(1)}" x2="${W - padR}" y2="${gy.toFixed(1)}"/>`;
  }
  const line = pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const area = `M${x(0).toFixed(1)},${(padT + plotH).toFixed(1)} ` + pts.map((p, i) => `L${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ") + ` L${x(n - 1).toFixed(1)},${(padT + plotH).toFixed(1)} Z`;
  let dots = "";
  pts.forEach((p, i) => {
    const labelEvery = n > 8 ? 2 : 1;
    dots += `<circle class="pt" cx="${x(i).toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="3.2" fill="${color}" data-tip="${monthLabel(p.month)}: ${fmtFull(p.value)}"/>`;
    if (i % labelEvery === 0 || i === n - 1)
      dots += `<text class="axis-label" x="${x(i).toFixed(1)}" y="${(H - 6).toFixed(1)}" text-anchor="middle">${monthLabel(p.month)}</text>`;
  });
  const last = pts.at(-1);
  const lastLabel = last ? `<text class="val-label" x="${x(n - 1).toFixed(1)}" y="${(y(last.value) - 8).toFixed(1)}" text-anchor="end">${fmt(last.value)}</text>` : "";
  const baseY = padT + plotH;
  return `<svg viewBox="0 0 ${W} ${H}" role="img">${grid}<line class="baseline" x1="${padL}" y1="${baseY}" x2="${W - padR}" y2="${baseY}"/>
    <path d="${area}" fill="${color}" opacity="0.12"/><path d="${line}" fill="none" stroke="${color}" stroke-width="2.2"/>${dots}${lastLabel}</svg>`;
}

// ---- Lorenz curve (capital concentration) ------------------------------------
function lorenzChart(conc) {
  const W = 300, H = 220, pad = 26;
  const plot = Math.min(W, H) - pad * 2;
  const x = (p) => pad + p * plot;
  const y = (s) => pad + plot - s * plot;
  const path = conc.lorenz.map((pt, i) => `${i ? "L" : "M"}${x(pt.p).toFixed(1)},${y(pt.share).toFixed(1)}`).join(" ");
  const area = `M${x(0)},${y(0)} ` + conc.lorenz.map((pt) => `L${x(pt.p).toFixed(1)},${y(pt.share).toFixed(1)}`).join(" ") + ` L${x(1)},${y(0)} Z`;
  return `<svg viewBox="0 0 ${W} ${H}" role="img">
    <line class="gridline" x1="${x(0)}" y1="${y(0)}" x2="${x(1)}" y2="${y(1)}" stroke-dasharray="4 4"/>
    <path d="${area}" fill="var(--cat-3)" opacity="0.12"/>
    <path d="${path}" fill="none" stroke="var(--cat-3)" stroke-width="2.2"/>
    <text class="axis-label" x="${x(0.5).toFixed(1)}" y="${H - 6}" text-anchor="middle">share of LPs →</text>
    <text class="axis-label" x="10" y="${y(0.5).toFixed(1)}" text-anchor="middle" transform="rotate(-90 10 ${y(0.5).toFixed(1)})">share of capital →</text>
  </svg>`;
}

// ---- categorical histogram (count per bucket, clickable) ---------------------
function histogramChart(buckets, drillPrefix) {
  const W = 480, H = 210;
  const padL = 8, padR = 8, padT = 18, padB = 34;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const max = Math.max(1, ...buckets.map((b) => b.count));
  const n = buckets.length, slot = plotW / n, bw = Math.min(46, slot * 0.7);
  let grid = "";
  for (let i = 1; i <= 3; i++) {
    const y = padT + plotH - (plotH * i) / 3;
    grid += `<line class="gridline" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"/>`;
  }
  let bars = "";
  buckets.forEach((b, i) => {
    const cx = padL + slot * i + slot / 2;
    const h = (b.count / max) * plotH;
    const x = cx - bw / 2, y = padT + plotH - h;
    const drill = drillPrefix ? `data-drill="${drillPrefix}:${esc(b.label)}" class="bar drill"` : `class="bar"`;
    bars += `<rect ${drill} x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(h, b.count > 0 ? 2 : 0).toFixed(1)}" rx="4" fill="var(--accent)" data-tip="${esc(b.label)}: ${b.count} LP${b.count === 1 ? "" : "s"}${b.capital != null ? ` · ${fmtMoneyFull(b.capital)}` : ""}"/>`;
    if (b.count > 0) bars += `<text class="val-label" x="${cx.toFixed(1)}" y="${(y - 5).toFixed(1)}" text-anchor="middle">${b.count}</text>`;
    bars += `<text class="axis-label" x="${cx.toFixed(1)}" y="${(padT + plotH + 13).toFixed(1)}" text-anchor="middle">${esc(b.label.replace(/A\$/g, ""))}</text>`;
  });
  const baseY = padT + plotH;
  return `<svg viewBox="0 0 ${W} ${H}" role="img">${grid}<line class="baseline" x1="${padL}" y1="${baseY}" x2="${W - padR}" y2="${baseY}"/>${bars}</svg>`;
}

// ---- horizontal bars (funnel / breakdowns) -----------------------------------
// rows: [{label, value, color, valueText, tip, note, drill}]
function hbars(rows) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return `<div class="hbars">${rows
    .map((r) => {
      const pct = (r.value / max) * 100;
      const dot = r.color ? `<span class="dot" style="background:${r.color}"></span>` : "";
      const drill = r.drill ? ` data-drill="${esc(r.drill)}"` : "";
      return `<div class="hbar${r.drill ? " drill" : ""}"${drill} data-tip="${esc(r.tip || `${r.label}: ${r.valueText ?? r.value}`)}">
        <div class="hb-label">${dot}${esc(r.label)}</div>
        <div class="hb-track"><div class="hb-fill" style="width:${pct.toFixed(1)}%;background:${r.color || "var(--accent)"}"></div></div>
        <div class="hb-val">${r.valueText ?? r.value}${r.note ? ` <span class="muted">${esc(r.note)}</span>` : ""}</div>
      </div>`;
    })
    .join("")}</div>`;
}

// ---- stacked share bar (channels by capital, clickable) ----------------------
function shareBar(items) {
  const total = items.reduce((s, x) => s + x.value, 0) || 1;
  const segs = items
    .map((it) => {
      const pct = (it.value / total) * 100;
      const label = pct >= 12 ? `<span>${fmtPct(pct)}</span>` : "";
      const drill = it.drill ? ` data-drill="${esc(it.drill)}" class="seg drill"` : ` class="seg"`;
      return `<div${drill} style="width:${pct.toFixed(2)}%;background:${it.color}" data-tip="${esc(it.label)}: ${fmtMoneyFull(it.value)} (${fmtPct(pct)})">${label}</div>`;
    })
    .join("");
  return `<div class="share">${segs}</div>`;
}

// ---- heatmap matrix ----------------------------------------------------------
function matrix(m, { color = "47, 111, 208" } = {}) {
  if (!m || !m.rows.length || !m.cols.length) return "";
  const flat = m.cells.flat();
  const max = Math.max(1, ...flat);
  const head = `<tr><th></th>${m.cols.map((c) => `<th class="num">${esc(c.replace(/A\$/g, ""))}</th>`).join("")}</tr>`;
  const body = m.rows
    .map((r, ri) => {
      const cells = m.cells[ri]
        .map((v) => {
          const a = v ? 0.12 + 0.6 * (v / max) : 0;
          return `<td class="num heat" style="background:rgba(${color},${a.toFixed(3)})">${v || ""}</td>`;
        })
        .join("");
      return `<tr><th class="rowlab">${esc(r)}</th>${cells}</tr>`;
    })
    .join("");
  return `<table class="tbl matrix"><thead>${head}</thead><tbody>${body}</tbody></table>`;
}

// ---- generic detail table ----------------------------------------------------
// columns: [{key,label,align,fmt,html}]  rows: array of objects
function tableHtml(columns, rows, { rank = false } = {}) {
  const head = `<tr>${rank ? '<th class="rank">#</th>' : ""}${columns.map((c) => `<th class="${c.align === "num" ? "num" : ""}">${esc(c.label)}</th>`).join("")}</tr>`;
  const body = rows
    .map((row, i) => {
      const cells = columns
        .map((c) => {
          const raw = row[c.key];
          const val = c.html ? c.html(row) : c.fmt ? c.fmt(raw, row) : esc(raw ?? "—");
          return `<td class="${c.align === "num" ? "num" : ""}">${val}</td>`;
        })
        .join("");
      return `<tr>${rank ? `<td class="rank">${i + 1}</td>` : ""}${cells}</tr>`;
    })
    .join("");
  return `<table class="tbl"><thead>${head}</thead><tbody>${body || `<tr><td colspan="${columns.length + (rank ? 1 : 0)}" class="empty-state">Nothing here.</td></tr>`}</tbody></table>`;
}

const channelDotHtml = (label) => `<span class="dot" style="background:${CHANNEL_COLOR[label] || "var(--muted)"}"></span>${esc(label)}`;
const stagePill = (row) => `<span class="pill ${row.kind || (row.status === "Committed" ? "won" : "active")}">${esc(row.status)}</span>`;

const LP_COLUMNS = [
  { key: "name", label: "LP" },
  { key: "channel", label: "Channel", html: (r) => channelDotHtml(r.channel) },
  { key: "type", label: "Type", fmt: (v) => esc(v ?? "—") },
  { key: "month", label: "Added", fmt: (v) => (v ? monthLabel(v) : "—") },
  { key: "amount", label: "Commitment", align: "num", fmt: (v) => (v ? fmtMoneyFull(v) : "—") },
];
const DEAL_COLUMNS = [
  { key: "name", label: "LP", fmt: (v) => esc(v ?? "—") },
  { key: "status", label: "Stage", html: (r) => stagePill(r) },
  { key: "owner", label: "Owner", fmt: (v) => esc(v ?? "—") },
  { key: "ask", label: "Ask", align: "num", fmt: (v) => (v ? fmtMoney(v) : "—") },
  { key: "probability", label: "Prob", align: "num", fmt: (v) => (v == null ? "—" : `${v}%`) },
  { key: "weighted", label: "Weighted", align: "num", fmt: (v) => (v ? fmtMoney(v) : "—") },
  { key: "daysSinceContact", label: "Last contact", align: "num", fmt: (v) => (v == null ? "—" : `${v}d ago`) },
];

// ---- drill-down drawer -------------------------------------------------------
function openDrawer(title, subtitle, bodyHtml) {
  document.getElementById("drawer-title").textContent = title;
  document.getElementById("drawer-sub").textContent = subtitle || "";
  document.getElementById("drawer-body").innerHTML = bodyHtml;
  document.getElementById("drawer").classList.add("open");
  document.getElementById("scrim").classList.add("open");
  wireTooltips(document.getElementById("drawer"));
}
function closeDrawer() {
  document.getElementById("drawer").classList.remove("open");
  document.getElementById("scrim").classList.remove("open");
}
function drill(type, value) {
  if (!REPORT) return;
  const lps = REPORT.rows?.lps || [];
  const deals = REPORT.rows?.deals || [];
  if (type === "channel") {
    const rows = lps.filter((l) => l.channel === value).sort((a, b) => (b.amount || 0) - (a.amount || 0));
    const cap = rows.reduce((s, l) => s + (l.amount || 0), 0);
    openDrawer(value, `${rows.length} LPs · ${fmtMoneyFull(cap)} committed`, tableHtml(LP_COLUMNS, rows, { rank: true }));
  } else if (type === "band") {
    const rows = lps.filter((l) => l.amount != null && bandOf(l.amount) === value).sort((a, b) => (b.amount || 0) - (a.amount || 0));
    const cap = rows.reduce((s, l) => s + (l.amount || 0), 0);
    openDrawer(`Commitment ${value}`, `${rows.length} LPs · ${fmtMoneyFull(cap)}`, tableHtml(LP_COLUMNS, rows, { rank: true }));
  } else if (type === "type") {
    const rows = lps.filter((l) => l.type === value).sort((a, b) => (b.amount || 0) - (a.amount || 0));
    const cap = rows.reduce((s, l) => s + (l.amount || 0), 0);
    openDrawer(`LP type · ${value}`, `${rows.length} LPs · ${fmtMoneyFull(cap)}`, tableHtml(LP_COLUMNS, rows, { rank: true }));
  } else if (type === "stage") {
    const rows = deals.filter((d) => d.status === value);
    openDrawer(`Pipeline · ${value}`, `${rows.length} deal${rows.length === 1 ? "" : "s"}`, tableHtml(DEAL_COLUMNS, rows));
  } else if (type === "owner") {
    const rows = deals.filter((d) => d.owner === value);
    openDrawer(`GP owner · ${value}`, `${rows.length} deal${rows.length === 1 ? "" : "s"}`, tableHtml(DEAL_COLUMNS, rows));
  } else if (type === "lead") {
    const rows = deals.filter((d) => d.leadSource === value);
    openDrawer(`Lead source · ${value}`, `${rows.length} deal${rows.length === 1 ? "" : "s"}`, tableHtml(DEAL_COLUMNS, rows));
  }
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
      <div class="meter-row"><span class="muted">${fmtMoneyFull(h.remainingToTarget)} remaining</span><span class="muted">${h.weightedPipeline ? `${fmtMoney(h.weightedPipeline)} weighted pipeline` : ""}</span></div>
    </div>`;
  } else {
    const facts = [
      { k: "Median check", v: fmtMoney(h.medianCheck) },
      { k: "Largest check", v: fmtMoney(h.largestCheck) },
      { k: "Avg check", v: fmtMoney(h.avgCheck) },
      { k: "Active pipeline", v: `${h.activePipeline} deals` },
    ];
    right = `<div class="hero-right"><div class="hero-facts">${facts.map((f) => `<div class="f"><span class="fk">${f.k}</span><span class="fv num">${f.v}</span></div>`).join("")}</div></div>`;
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
  const trackedDeals = r.pipeline.funnel.reduce((a, s) => a + s.count, 0) + r.pipeline.lostCount;
  const tiles = [
    { accent: "--cat-0", k: "Total LPs", v: fmtInt(h.lpTotal), sub: `${h.lpWithCommitment} with a commitment` },
    { accent: "--won", k: "Capital committed", v: fmtMoney(h.capitalCommitted), sub: h.fundTarget ? `${fmtPct(h.pctToTarget, 0)} of target` : "Fund I" },
    { accent: "--cat-2", k: "Avg check", v: fmtMoney(h.avgCheck), sub: `median ${fmtMoney(h.medianCheck)}` },
    { accent: "--cat-1", k: "Largest check", v: fmtMoney(h.largestCheck), sub: h.top1SharePct != null ? `${fmtPct(h.top1SharePct)} of capital` : "" },
    { accent: "--cat-3", k: "Top-5 concentration", v: h.top5SharePct != null ? fmtPct(h.top5SharePct) : "—", sub: `Gini ${h.giniCoefficient ?? "—"}` },
    { accent: "--cat-0", k: "Managed pipeline", v: `${h.activePipeline} active`, sub: `${trackedDeals} tracked deals` },
    { accent: "--won", k: "Win rate", v: h.winRatePct == null ? "—" : fmtPct(h.winRatePct), sub: `${h.committedDeals} committed · ${h.declinedDeals} declined` },
    { accent: "--active", k: "Weighted pipeline", v: h.weightedPipeline ? fmtMoney(h.weightedPipeline) : "—", sub: `${fmtMoney(h.askPipeline)} total ask` },
    { accent: "--cat-1", k: "Soft-circled", v: h.softCirclePipeline ? fmtMoney(h.softCirclePipeline) : "—", sub: "indicated, not committed" },
    { accent: "--cat-2", k: "Pipeline coverage", v: h.coverageRatio != null ? `${h.coverageRatio.toFixed(1)}×` : "—", sub: "weighted ÷ remaining to target" },
    { accent: "--lost", k: "Remaining to target", v: h.remainingToTarget != null ? fmtMoney(h.remainingToTarget) : "—", sub: h.fundTarget ? `of ${fmtMoney(h.fundTarget)}` : "no target set" },
    { accent: "--cat-3", k: "Follow-ups due", v: fmtInt(r.hygiene.upcomingFollowUps.length), sub: `${r.hygiene.overdueCount} overdue` },
  ];
  document.getElementById("tiles").innerHTML = tiles
    .map((t) => `<div class="tile" style="--accent:var(${t.accent})"><p class="k"><span class="dot"></span>${t.k}</p><div class="v num">${t.v}</div><div class="sub">${t.sub}</div></div>`)
    .join("");
}

function renderChannels(r) {
  const ch = r.channels || [];
  if (!ch.length) return;
  const items = ch.map((c) => ({ label: c.label, value: c.capital, color: catColor(c.colorIndex), drill: `channel:${c.label}` }));
  const legend = ch
    .map((c) => `<div class="li drill" data-drill="channel:${esc(c.label)}"><span class="dot" style="background:${catColor(c.colorIndex)}"></span>${esc(c.label)} — <b>${fmtInt(c.lps)} LPs</b> · <b>${fmtMoney(c.capital)}</b> · avg <b>${fmtMoney(c.avgCheck)}</b></div>`)
    .join("");
  document.getElementById("channels-section").innerHTML = `
    <div class="section-head"><h2>Capital by channel</h2><span class="hint">where the commitments come from · click to drill in</span></div>
    <div class="card">${shareBar(items)}<div class="legend">${legend}</div></div>`;
}

function renderConcentration(r) {
  const c = r.concentration;
  const h = r.headline;
  if (!c || !c.top?.length) return;
  const shareRows = c.top.map((t, i) => ({
    label: `Top ${t.n} LP${t.n === 1 ? "" : "s"}`,
    value: t.sharePct,
    color: catColor(i),
    valueText: fmtPct(t.sharePct),
    tip: `The largest ${t.n} LP${t.n === 1 ? "" : "s"} hold ${fmtPct(t.sharePct)} of committed capital`,
  }));
  document.getElementById("concentration-section").innerHTML = `
    <div class="section-head"><h2>Capital concentration</h2><span class="hint">how much of the raise sits in the biggest cheques</span></div>
    <div class="grid-2">
      <div class="card">
        <h3>Share held by the largest LPs</h3>
        <p class="csub">Gini ${c.gini} · higher = more concentrated</p>
        ${hbars(shareRows)}
        <p class="csub" style="margin-top:12px">Exclude the single largest LP and the raise is <b>${fmtMoneyFull(c.exclTop1.capital)}</b> (${fmtPct(c.exclTop1.pct)} of committed) — a read on whale dependency.</p>
      </div>
      <div class="card">
        <h3>Lorenz curve</h3>
        <p class="csub">distance from the dashed line = inequality of cheque sizes</p>
        ${lorenzChart(c)}
      </div>
    </div>`;
}

function renderDistribution(r) {
  const buckets = r.sizeHistogram || [];
  const top = r.topLps || [];
  const rows = top
    .map((l, i) => `<tr>
      <td class="rank">${i + 1}</td>
      <td>${esc(l.name)}</td>
      <td>${l.source ? channelDotHtml(l.source) : ""}</td>
      <td class="num">${fmtMoneyFull(l.amount)}</td>
    </tr>`)
    .join("");
  document.getElementById("dist-section").innerHTML = `
    <div class="section-head"><h2>Commitment sizes</h2><span class="hint">click a band to list its LPs</span></div>
    <div class="grid-2">
      <div class="card">
        <h3>Commitment size distribution</h3>
        <p class="csub">LPs by commitment band</p>
        ${histogramChart(buckets, "band")}
      </div>
      <div class="card">
        <div class="card-head"><h3>Top commitments</h3><button class="link-btn" data-scroll="explorer-section">View all LPs →</button></div>
        <p class="csub">largest ${top.length} LP commitments</p>
        <table class="tbl"><thead><tr><th class="rank">#</th><th>LP</th><th>Channel</th><th class="num">Commitment</th></tr></thead><tbody>${rows}</tbody></table>
      </div>
    </div>`;
}

function renderChecks(r) {
  const rows = (r.checkByChannel || []).filter((c) => c.lps > 0);
  if (!rows.length) return;
  const bars = rows.map((c) => ({
    label: c.label,
    value: c.avgCheck,
    color: catColor(c.colorIndex),
    valueText: fmtMoney(c.avgCheck),
    note: `med ${fmtMoney(c.medianCheck)}`,
    tip: `${c.label}: avg ${fmtMoneyFull(c.avgCheck)} · median ${fmtMoneyFull(c.medianCheck)} · ${c.lps} LPs`,
    drill: `channel:${c.label}`,
  }));
  document.getElementById("checks-section").innerHTML = `
    <div class="section-head"><h2>Check size by channel</h2><span class="hint">average cheque, with the median alongside</span></div>
    <div class="card">${hbars(bars)}</div>`;
}

function renderGrowth(r) {
  const g = r.growth;
  document.getElementById("growth-section").innerHTML = `
    <div class="section-head"><h2>Growth</h2><span class="hint">trailing ${r.meta.windowMonths} months</span></div>
    <div class="grid-2">
      <div class="card"><h3>New LPs added</h3><p class="csub">${r.meta.windowMonths}-month total: ${fmtInt(g.newLps.total)}</p>${barChartV(g.newLps, { color: "var(--cat-0)" })}</div>
      <div class="card"><h3>Capital added</h3><p class="csub">${r.meta.windowMonths}-month total: ${fmtMoney(g.capitalAdded.total)}</p>${barChartV(g.capitalAdded, { money: true, color: "var(--cat-2)" })}</div>
    </div>`;
}

function renderGrowth2(r) {
  const g = r.growth;
  document.getElementById("growth2-section").innerHTML = `
    <div class="grid-2">
      <div class="card"><h3>Cumulative capital raised</h3><p class="csub">running total to ${fmtMoney(g.cumulativeCapital.total)}</p>${lineChart(g.cumulativeCapital, { money: true, color: "var(--won)" })}</div>
      <div class="card"><h3>Average check over time</h3><p class="csub">capital-to-date ÷ committed LPs-to-date · now ${fmtMoney(g.avgCheckTrend.total)}</p>${lineChart(g.avgCheckTrend, { money: true, color: "var(--cat-1)" })}</div>
    </div>`;
}

function renderPipeline(r) {
  const p = r.pipeline;
  const funnelRows = p.funnel.map((s) => ({
    label: s.stage,
    value: s.count,
    color: kindColor[s.kind] || "var(--active)",
    valueText: String(s.count),
    tip: `${s.stage}: ${s.count} deal${s.count === 1 ? "" : "s"} · click to list`,
    drill: `stage:${s.stage}`,
  }));
  if (p.lostCount) {
    const declinedStage = p.byStage.find((s) => s.kind === "lost")?.stage || "Declined";
    funnelRows.push({ label: "Declined", value: p.lostCount, color: kindColor.lost, valueText: String(p.lostCount), tip: `Declined / lost: ${p.lostCount}`, drill: `stage:${declinedStage}` });
  }
  const anyValue = p.byStage.some((s) => s.amount > 0);
  const stageRows = p.byStage
    .map((s) => `<tr data-drill="stage:${esc(s.stage)}" class="drill"><td>${stagePill(s)}</td><td class="num">${fmtInt(s.count)}</td><td class="num">${anyValue ? fmtMoneyFull(s.amount) : "—"}</td></tr>`)
    .join("");
  const weighted = p.weighted && p.weighted.coverage > 0
    ? `<p class="csub">Probability-weighted pipeline: <b>${fmtMoneyFull(p.weighted.total)}</b> (from ${p.weighted.coverage} deals with an ask × probability)</p>`
    : `<p class="csub">Pipeline value shows deal counts — target/committed $ and probability aren't recorded on these entries yet.</p>`;
  document.getElementById("pipeline-section").innerHTML = `
    <div class="section-head"><h2>Managed pipeline</h2><span class="hint">actively-tracked LP conversations · click a stage to drill in</span></div>
    <div class="grid-2">
      <div class="card"><h3>Funnel</h3><p class="csub">deals by stage${r.headline.winRatePct != null ? ` · win rate ${fmtPct(r.headline.winRatePct)}` : ""}</p>${hbars(funnelRows)}</div>
      <div class="card"><h3>Stage detail</h3>${weighted}<table class="tbl"><thead><tr><th>Stage</th><th class="num">Deals</th><th class="num">Value</th></tr></thead><tbody>${stageRows}</tbody></table></div>
    </div>`;
}

function renderPipelineValue(r) {
  const p = r.pipeline;
  const el = document.getElementById("pipeline-value-section");
  const hasWeighted = (p.weightedByStage || []).some((s) => s.weighted > 0);
  const ladder = p.commitmentLadder || {};
  const hasLadder = ladder.ask > 0 || ladder.softCircle > 0 || ladder.committed > 0;
  if (!hasWeighted && !hasLadder) {
    el.innerHTML = "";
    return;
  }
  const cards = [];
  if (hasWeighted) {
    const rows = p.weightedByStage.map((s, i) => ({
      label: s.stage,
      value: s.weighted,
      color: catColor(i),
      valueText: fmtMoney(s.weighted),
      note: `${s.coverage}/${s.count}`,
      tip: `${s.stage}: ${fmtMoneyFull(s.weighted)} weighted (${s.coverage} of ${s.count} deals priced)`,
      drill: `stage:${s.stage}`,
    }));
    cards.push(`<div class="card"><h3>Probability-weighted pipeline</h3><p class="csub">ask × probability, by stage</p>${hbars(rows)}</div>`);
  }
  if (hasLadder) {
    const rows = [
      { label: "Total ask", value: ladder.ask, color: "var(--cat-0)", valueText: fmtMoney(ladder.ask), tip: `Total ask across the pipeline: ${fmtMoneyFull(ladder.ask)}` },
      { label: "Soft-circled", value: ladder.softCircle, color: "var(--cat-1)", valueText: fmtMoney(ladder.softCircle), tip: `Soft-circled: ${fmtMoneyFull(ladder.softCircle)}` },
      { label: "Committed", value: ladder.committed, color: "var(--won)", valueText: fmtMoney(ladder.committed), tip: `Hard-committed: ${fmtMoneyFull(ladder.committed)}` },
    ];
    cards.push(`<div class="card"><h3>Commitment ladder</h3><p class="csub">how far intent has firmed up</p>${hbars(rows)}</div>`);
  }
  el.innerHTML = `<div class="section-head"><h2>Pipeline value</h2></div><div class="grid-2">${cards.join("")}</div>`;
}

function renderPipelineTiming(r) {
  const p = r.pipeline;
  const el = document.getElementById("pipeline-timing-section");
  const cards = [];
  if ((p.expectedByTimeline || []).length) {
    const rows = p.expectedByTimeline.map((t, i) => ({
      label: t.label,
      value: t.weighted || t.ask || t.deals,
      color: catColor(i),
      valueText: t.weighted ? fmtMoney(t.weighted) : `${t.deals} deals`,
      note: t.weighted ? `${t.deals} deals` : "",
      tip: `${t.label}: ${t.deals} deals · ${fmtMoneyFull(t.ask)} ask · ${fmtMoneyFull(t.weighted)} weighted`,
    }));
    cards.push(`<div class="card"><h3>Expected capital by timeline</h3><p class="csub">weighted pipeline by decision window</p>${hbars(rows)}</div>`);
  }
  if ((p.agingByStage || []).length) {
    const rows = p.agingByStage.map((s, i) => ({
      label: s.stage,
      value: s.avgDays || 0,
      color: catColor(i),
      valueText: `${s.avgDays ?? "—"}d`,
      note: `max ${s.maxDays ?? "—"}d`,
      tip: `${s.stage}: avg ${s.avgDays ?? "—"} days in stage across ${s.count} deals (oldest ${s.maxDays ?? "—"}d)`,
      drill: `stage:${s.stage}`,
    }));
    cards.push(`<div class="card"><h3>Deal aging</h3><p class="csub">average days in current stage</p>${hbars(rows)}</div>`);
  }
  if (!cards.length) {
    el.innerHTML = "";
    return;
  }
  el.innerHTML = `<div class="section-head"><h2>Pipeline timing</h2></div><div class="grid-2">${cards.join("")}</div>`;
}

function renderOwners(r) {
  const b = r.breakdowns || {};
  const el = document.getElementById("owners-section");
  const cards = [];
  if (b.byOwner?.length) {
    const rows = b.byOwner
      .map((o) => `<tr data-drill="owner:${esc(o.label)}" class="drill">
        <td>${esc(o.label)}</td>
        <td class="num">${o.deals}</td>
        <td class="num">${fmtMoney(o.capital)}</td>
        <td class="num">${o.winRate == null ? "—" : fmtPct(o.winRate)}</td>
      </tr>`)
      .join("");
    cards.push(`<div class="card"><h3>By GP owner</h3><p class="csub">click a GP to list their deals</p>
      <table class="tbl"><thead><tr><th>Owner</th><th class="num">Deals</th><th class="num">Capital</th><th class="num">Win rate</th></tr></thead><tbody>${rows}</tbody></table></div>`);
  }
  if (b.byLeadSource?.length) {
    const rows = b.byLeadSource.map((d, i) => ({ label: d.label, value: d.deals, color: catColor(i), valueText: String(d.deals), drill: `lead:${d.label}`, tip: `${d.label}: ${d.deals} deals · click to list` }));
    cards.push(`<div class="card"><h3>Lead source</h3><p class="csub">how deals entered the pipeline</p>${hbars(rows)}</div>`);
  }
  if (!cards.length) {
    el.innerHTML = "";
    return;
  }
  el.innerHTML = `<div class="section-head"><h2>Ownership & sourcing</h2></div><div class="grid-2">${cards.join("")}</div>`;
}

function renderBreakdowns(r) {
  const b = r.breakdowns || {};
  const cards = [];
  const catRows = (arr, valueKey) => arr.map((d, i) => ({ label: d.label, value: d[valueKey], color: catColor(i), valueText: String(d[valueKey]) }));
  if (b.byType?.length) {
    const rows = b.byType.map((d, i) => ({ label: d.label, value: d.lps, color: catColor(i), valueText: String(d.lps), note: fmtMoney(d.capital), drill: `type:${d.label}`, tip: `${d.label}: ${d.lps} LPs · ${fmtMoneyFull(d.capital)}` }));
    cards.push({ body: `<div class="card"><h3>LP type</h3><p class="csub">count · capital · click to list</p>${hbars(rows)}</div>` });
  }
  if (b.byInterest?.length) cards.push({ body: `<div class="card"><h3>Interest level</h3><p class="csub">deals</p>${hbars(catRows(b.byInterest, "deals"))}</div>` });
  if (b.byTimeline?.length) cards.push({ body: `<div class="card"><h3>Decision timeline</h3><p class="csub">deals</p>${hbars(catRows(b.byTimeline, "deals"))}</div>` });
  if (b.reUp) {
    cards.push({
      body: `<div class="card"><h3>Existing LP / re-up</h3><p class="csub">deals</p>${hbars([
        { label: "Re-up", value: b.reUp.reUp, color: catColor(2), valueText: String(b.reUp.reUp) },
        { label: "New", value: b.reUp.new, color: catColor(0), valueText: String(b.reUp.new) },
      ])}</div>`,
    });
  }
  const el = document.getElementById("breakdowns-section");
  if (!cards.length) {
    el.innerHTML = "";
    return;
  }
  el.innerHTML = `<div class="section-head"><h2>Segmentation</h2></div><div class="grid-3">${cards.map((c) => c.body).join("")}</div>`;
}

function renderMatrices(r) {
  const b = r.breakdowns || {};
  const el = document.getElementById("matrices-section");
  const cards = [];
  if (b.typeByChannel && b.typeByChannel.rows.length && b.typeByChannel.cols.length && b.typeByChannel.cells.flat().some((v) => v > 0)) {
    cards.push(`<div class="card"><h3>LP type × channel</h3><p class="csub">LP counts — darker = more</p><div class="scroll-x">${matrix(b.typeByChannel, { color: "47, 111, 208" })}</div></div>`);
  }
  if (b.interestByTimeline && b.interestByTimeline.rows.length && b.interestByTimeline.cols.length && b.interestByTimeline.cells.flat().some((v) => v > 0)) {
    cards.push(`<div class="card"><h3>Interest × decision timeline</h3><p class="csub">deal counts — darker = more</p><div class="scroll-x">${matrix(b.interestByTimeline, { color: "27, 158, 119" })}</div></div>`);
  }
  if (!cards.length) {
    el.innerHTML = "";
    return;
  }
  el.innerHTML = `<div class="section-head"><h2>Cross-cuts</h2></div><div class="grid-2">${cards.join("")}</div>`;
}

function renderHygiene(r) {
  const hy = r.hygiene || {};
  const el = document.getElementById("hygiene-section");
  const cards = [];
  if (hy.upcomingFollowUps?.length) {
    const rows = hy.upcomingFollowUps
      .map((f) => `<tr>
        <td>${esc(f.name || "—")}</td>
        <td>${stagePill({ status: f.status })}</td>
        <td>${esc(f.owner || "—")}</td>
        <td class="num">${f.overdue ? `<span class="pill warn">${Math.abs(f.daysUntil)}d overdue</span>` : `in ${f.daysUntil}d`}</td>
      </tr>`)
      .join("");
    cards.push(`<div class="card"><h3>Follow-up schedule</h3><p class="csub">${hy.overdueCount} overdue · ${hy.upcomingFollowUps.length} scheduled</p>
      <table class="tbl"><thead><tr><th>LP</th><th>Stage</th><th>Owner</th><th class="num">Due</th></tr></thead><tbody>${rows}</tbody></table></div>`);
  }
  if ((hy.contactRecency || []).some((b) => b.count > 0) || hy.noContactCount) {
    const rows = hy.contactRecency.map((b, i) => ({ label: b.label, value: b.count, color: i >= 3 ? "var(--lost)" : i === 2 ? "var(--cat-1)" : "var(--won)", valueText: String(b.count) }));
    if (hy.noContactCount) rows.push({ label: "No contact date", value: hy.noContactCount, color: "var(--muted)", valueText: String(hy.noContactCount) });
    const stalled = (hy.stalled || []).length
      ? `<p class="csub" style="margin-top:12px"><b>${hy.stalled.length}</b> active deal${hy.stalled.length === 1 ? "" : "s"} with no contact in 45+ days${hy.stalled[0]?.name ? ` — oldest: ${esc(hy.stalled[0].name)} (${hy.stalled[0].daysSinceContact ?? "no date"}${hy.stalled[0].daysSinceContact != null ? "d" : ""})` : ""}.</p>`
      : "";
    cards.push(`<div class="card"><h3>Contact recency</h3><p class="csub">days since last logged contact</p>${hbars(rows)}${stalled}</div>`);
  }
  if (!cards.length) {
    el.innerHTML = "";
    return;
  }
  el.innerHTML = `<div class="section-head"><h2>Relationship hygiene</h2><span class="hint">keeping the pipeline warm</span></div><div class="grid-2">${cards.join("")}</div>`;
}

// ---- LP explorer (search + sort + filter) ------------------------------------
const EXPLORER = { search: "", channel: "all", sort: "amount", dir: -1 };
function renderExplorer(r) {
  const lps = r.rows?.lps || [];
  if (!lps.length) return;
  const channels = [...new Set(lps.map((l) => l.channel))];
  const chips = ["all", ...channels]
    .map((c) => `<button class="chip${EXPLORER.channel === c ? " on" : ""}" data-chan="${esc(c)}">${c === "all" ? "All channels" : esc(c)}</button>`)
    .join("");
  const q = EXPLORER.search.trim().toLowerCase();
  let rows = lps.filter((l) => (EXPLORER.channel === "all" || l.channel === EXPLORER.channel) && (!q || l.name.toLowerCase().includes(q)));
  const dir = EXPLORER.dir;
  rows = rows.sort((a, b) => {
    const s = EXPLORER.sort;
    if (s === "name") return dir * a.name.localeCompare(b.name);
    if (s === "channel") return dir * String(a.channel).localeCompare(String(b.channel));
    if (s === "type") return dir * String(a.type || "").localeCompare(String(b.type || ""));
    if (s === "month") return dir * String(a.month || "").localeCompare(String(b.month || ""));
    return dir * ((a.amount || 0) - (b.amount || 0));
  });
  const cap = rows.reduce((s, l) => s + (l.amount || 0), 0);
  const arrow = (k) => (EXPLORER.sort === k ? (EXPLORER.dir < 0 ? " ↓" : " ↑") : "");
  const head = `<tr>
    <th class="rank">#</th>
    <th class="sortable" data-sort="name">LP${arrow("name")}</th>
    <th class="sortable" data-sort="channel">Channel${arrow("channel")}</th>
    <th class="sortable" data-sort="type">Type${arrow("type")}</th>
    <th class="sortable" data-sort="month">Added${arrow("month")}</th>
    <th class="sortable num" data-sort="amount">Commitment${arrow("amount")}</th>
  </tr>`;
  const body = rows
    .map((l, i) => `<tr><td class="rank">${i + 1}</td><td>${esc(l.name)}</td><td>${channelDotHtml(l.channel)}</td><td>${esc(l.type || "—")}</td><td>${l.month ? monthLabel(l.month) : "—"}</td><td class="num">${l.amount ? fmtMoneyFull(l.amount) : "—"}</td></tr>`)
    .join("");
  document.getElementById("explorer-section").innerHTML = `
    <div class="section-head"><h2>LP explorer</h2><span class="hint">search, sort and filter every LP</span></div>
    <div class="card">
      <div class="explorer-controls">
        <input id="lp-search" class="search" type="search" placeholder="Search LPs by name…" value="${esc(EXPLORER.search)}" />
        <div class="chips">${chips}</div>
      </div>
      <p class="csub">${rows.length} LP${rows.length === 1 ? "" : "s"} · ${fmtMoneyFull(cap)} shown</p>
      <div class="tbl-scroll"><table class="tbl">${`<thead>${head}</thead>`}<tbody>${body || `<tr><td colspan="6" class="empty-state">No LPs match.</td></tr>`}</tbody></table></div>
    </div>`;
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
  const g = r.growth?.newLps;
  if (g && g.total > 0) {
    const peak = g.series.reduce((m, p) => (p.value > m.value ? p : m), g.series[0]);
    if (peak.value / g.total >= 0.7)
      notes.push(`Most LPs (${peak.value} of ${g.total}) were added to Attio in ${monthLabel(peak.month)}, so month-over-month growth reflects that initial import rather than steady-state deal flow.`);
  }
  const anyStageValue = (r.pipeline?.byStage || []).some((s) => s.amount > 0);
  if (!anyStageValue)
    notes.push(`Capital committed is computed from the LP records (which carry commitment amounts). The managed-pipeline entries don't yet have deal-level target/committed $, so the funnel shows counts.`);
  const mc = r.meta.coverage?.meetings;
  if (mc)
    notes.push(`Meetings: ${fmtInt(mc.external)} external of ${fmtInt(mc.total)} calendar events (latest ${mc.latest ? new Date(mc.latest).toLocaleDateString("en", { month: "short", year: "numeric" }) : "n/a"}). Not linked to LP records in Attio — treat as a rough activity proxy.`);
  document.getElementById("caveat").innerHTML = notes.map((n) => `<div class="note">${esc(n)}</div>`).join("");
}

// ---- section nav -------------------------------------------------------------
const SECTIONS = [
  ["hero", "Overview"],
  ["channels-section", "Channels"],
  ["concentration-section", "Concentration"],
  ["dist-section", "Sizes"],
  ["growth-section", "Growth"],
  ["pipeline-section", "Pipeline"],
  ["pipeline-value-section", "Value"],
  ["owners-section", "Owners"],
  ["breakdowns-section", "Segments"],
  ["hygiene-section", "Hygiene"],
  ["explorer-section", "Explorer"],
];
function renderNav() {
  const nav = document.getElementById("nav");
  if (!nav) return;
  nav.innerHTML = SECTIONS.filter(([id]) => {
    const el = document.getElementById(id);
    return el && el.innerHTML.trim().length;
  })
    .map(([id, label]) => `<button class="nav-link" data-scroll="${id}">${label}</button>`)
    .join("");
}

// ---- tooltip -----------------------------------------------------------------
function wireTooltips(scope = document) {
  const tip = document.getElementById("tip");
  scope.querySelectorAll("[data-tip]").forEach((el) => {
    if (el.dataset.tipWired) return;
    el.dataset.tipWired = "1";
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
  REPORT = report;
  CURRENCY = report.meta.currency || "AUD";
  CHANNEL_COLOR = {};
  (report.channels || []).forEach((c) => (CHANNEL_COLOR[c.label] = catColor(c.colorIndex)));
  document.getElementById("ccy").textContent = CURRENCY;
  const gen = new Date(report.meta.generatedAt);
  document.getElementById("meta").textContent = `Generated ${gen.toLocaleString("en", { dateStyle: "medium", timeStyle: "short" })} · ${CURRENCY} · trailing ${report.meta.windowMonths} months`;

  renderHero(report);
  renderTiles(report);
  renderChannels(report);
  renderConcentration(report);
  renderDistribution(report);
  renderChecks(report);
  renderGrowth(report);
  renderGrowth2(report);
  renderPipeline(report);
  renderPipelineValue(report);
  renderPipelineTiming(report);
  renderOwners(report);
  renderBreakdowns(report);
  renderMatrices(report);
  renderHygiene(report);
  renderExplorer(report);
  renderCoverage(report);
  renderCaveats(report);
  renderNav();

  wireTooltips();
  document.getElementById("gate").classList.add("hidden");
  document.getElementById("app").classList.remove("hidden");
}

// ---- interaction wiring (event delegation) -----------------------------------
function wireInteractions() {
  document.addEventListener("click", (e) => {
    const drillEl = e.target.closest("[data-drill]");
    if (drillEl) {
      const [type, ...rest] = drillEl.getAttribute("data-drill").split(":");
      drill(type, rest.join(":"));
      return;
    }
    const scrollEl = e.target.closest("[data-scroll]");
    if (scrollEl) {
      const target = document.getElementById(scrollEl.getAttribute("data-scroll"));
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const sortEl = e.target.closest("th.sortable");
    if (sortEl) {
      const key = sortEl.getAttribute("data-sort");
      if (EXPLORER.sort === key) EXPLORER.dir *= -1;
      else {
        EXPLORER.sort = key;
        EXPLORER.dir = key === "name" || key === "channel" || key === "type" ? 1 : -1;
      }
      renderExplorer(REPORT);
      wireTooltips();
      return;
    }
    const chip = e.target.closest(".chip");
    if (chip) {
      EXPLORER.channel = chip.getAttribute("data-chan");
      renderExplorer(REPORT);
      wireTooltips();
      return;
    }
    if (e.target.id === "drawer-close" || e.target.id === "scrim") closeDrawer();
  });
  document.addEventListener("input", (e) => {
    if (e.target.id === "lp-search") {
      EXPLORER.search = e.target.value;
      const scroll = document.querySelector(".tbl-scroll")?.scrollTop || 0;
      renderExplorer(REPORT);
      document.getElementById("lp-search").focus();
      const s = document.querySelector(".tbl-scroll");
      if (s) s.scrollTop = scroll;
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeDrawer();
  });
}

// ---- gate wiring -------------------------------------------------------------
let ENVELOPE = null;

async function boot() {
  try {
    const res = await fetch(`${ENC_URL}?v=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error(String(res.status));
    ENVELOPE = await res.json();
  } catch (e) {
    document.getElementById("gate-error").textContent = "Report data unavailable. It may not have been published yet.";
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
  wireInteractions();
  document.getElementById("gate-form").addEventListener("submit", unlock);
});
