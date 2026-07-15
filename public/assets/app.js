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

function fmtMoney(n) {
  const s = SYMBOL[CURRENCY] || "";
  const abs = Math.abs(n);
  if (abs >= 1e6) return `${s}${(n / 1e6).toFixed(abs >= 1e7 ? 0 : 1)}M`;
  if (abs >= 1e3) return `${s}${(n / 1e3).toFixed(0)}k`;
  return `${s}${n.toLocaleString()}`;
}
function fmtInt(n) {
  return n.toLocaleString();
}
function monthLabel(key) {
  const [y, m] = key.split("-");
  return new Date(Date.UTC(+y, +m - 1, 1)).toLocaleString("en", { month: "short" }) + " " + y.slice(2);
}

// ---- delta pill --------------------------------------------------------------
function deltaHtml(momPct) {
  if (momPct === null) return `<div class="delta flat">new this month</div>`;
  if (momPct === 0) return `<div class="delta flat">→ 0% vs last month</div>`;
  const up = momPct > 0;
  const arrow = up ? "↑" : "↓";
  return `<div class="delta ${up ? "up" : "down"}">${arrow} ${Math.abs(momPct).toFixed(0)}% vs last month</div>`;
}

// ---- bar chart (single series over months) -----------------------------------
function barChart(metric, { money = false } = {}) {
  const W = 480, H = 190;
  const padL = 8, padR = 8, padT = 14, padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const pts = metric.series;
  const max = Math.max(1, ...pts.map((p) => p.value));
  const n = pts.length;
  const slot = plotW / n;
  const bw = Math.min(34, slot * 0.62);
  const fmt = money ? fmtMoney : fmtInt;

  const gridN = 3;
  let grid = "";
  for (let i = 1; i <= gridN; i++) {
    const y = padT + plotH - (plotH * i) / gridN;
    grid += `<line class="gridline" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"/>`;
  }

  let bars = "";
  pts.forEach((p, i) => {
    const cx = padL + slot * i + slot / 2;
    const h = (p.value / max) * plotH;
    const x = cx - bw / 2;
    const y = padT + plotH - h;
    const showLabel = n <= 12; // every-Nth handled below for density
    const labelEvery = n > 8 ? 2 : 1;
    bars += `<rect class="bar" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(h, p.value > 0 ? 2 : 0).toFixed(1)}" rx="4" fill="var(--accent)" data-m="${p.month}" data-v="${p.value}" data-money="${money ? 1 : 0}"/>`;
    // month axis label
    if (i % labelEvery === 0 || i === n - 1) {
      bars += `<text class="axis-label" x="${cx.toFixed(1)}" y="${(H - 6).toFixed(1)}" text-anchor="middle">${monthLabel(p.month)}</text>`;
    }
    // value label on the last bar only (selective direct label)
    if (i === n - 1 && p.value > 0) {
      bars += `<text class="val-label" x="${cx.toFixed(1)}" y="${(y - 5).toFixed(1)}" text-anchor="middle">${fmt(p.value)}</text>`;
    }
  });

  const baseY = padT + plotH;
  return `<svg viewBox="0 0 ${W} ${H}" role="img">
    ${grid}
    <line class="baseline" x1="${padL}" y1="${baseY}" x2="${W - padR}" y2="${baseY}"/>
    ${bars}
  </svg>`;
}

// ---- render ------------------------------------------------------------------
function render(report) {
  CURRENCY = report.meta.currency || "AUD";
  const M = report.metrics;

  const gen = new Date(report.meta.generatedAt);
  document.getElementById("meta").textContent =
    `Generated ${gen.toLocaleString("en", { dateStyle: "medium", timeStyle: "short" })} · ${CURRENCY} · trailing ${report.meta.windowMonths} months`;

  const tileDefs = [
    { key: "newLeads", accent: "--m-leads", label: "New LP leads", m: M.newLeads, money: false },
    { key: "newInPipeline", accent: "--m-pipeline", label: "New LPs in pipeline", m: M.newInPipeline, money: false },
    { key: "salesMeetings", accent: "--m-meetings", label: "LP sales meetings", m: M.salesMeetings, money: false },
    { key: "closed", accent: "--m-closed", label: "Closed", m: M.closed, money: true },
  ];

  // KPI tiles (current-month value + MoM delta)
  document.getElementById("tiles").innerHTML = tileDefs
    .map((t) => {
      const v = t.money ? fmtMoney(t.m.current) : fmtInt(t.m.current);
      return `<div class="tile" style="--accent:var(${t.accent})">
        <p class="k"><span class="dot"></span>${t.label} · this month</p>
        <div class="v">${v}</div>
        ${deltaHtml(t.m.momPct)}
      </div>`;
    })
    .join("");

  // charts
  document.getElementById("charts").innerHTML = tileDefs
    .map((t) => {
      const totalTxt = t.money ? fmtMoney(t.m.total) : fmtInt(t.m.total);
      const sub = `${report.meta.windowMonths}-month total: ${totalTxt}`;
      return `<div class="card" style="--accent:var(${t.accent})">
        <h3>${t.label}</h3>
        <p class="csub">${sub}</p>
        ${barChart(t.m, { money: t.money })}
      </div>`;
    })
    .join("");

  // pipeline-by-stage table
  const stages = report.pipeline?.byStage || [];
  if (stages.length) {
    const rows = stages
      .map(
        (s) =>
          `<tr><td>${s.stage}</td><td class="num">${fmtInt(s.count)}</td><td class="num">${fmtMoney(s.amount)}</td></tr>`
      )
      .join("");
    document.getElementById("stage-section").innerHTML = `
      <h2>Current pipeline by stage</h2>
      <table class="stage">
        <thead><tr><th>Stage</th><th class="num">LPs</th><th class="num">Target commitment</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
  }

  // Honest data-coverage notes.
  const cov = report.meta.coverage || {};
  const notes = [];
  if (cov.pipelineEntries != null && cov.entriesWithAmount === 0) {
    notes.push(
      `Commitment amounts are not yet recorded on the ${cov.pipelineEntries} pipeline entries in Attio, so closed and pipeline values read as ${SYMBOL[CURRENCY] || ""}0. They populate here automatically once entered.`
    );
  }
  const latest = cov.latestMeeting ? new Date(cov.latestMeeting) : null;
  const windowStart = report.meta.months?.[0];
  const staleMeetings =
    cov.meetingsExternal === 0 ||
    (latest && windowStart && cov.latestMeeting.slice(0, 7) < windowStart);
  if (staleMeetings) {
    notes.push(
      latest
        ? `Calendar sync looks stale (latest meeting ${latest.toLocaleDateString("en", { month: "short", year: "numeric" })}). Reconnect a calendar in Attio for current meeting counts.`
        : "No calendar is connected in Attio, so meeting counts are 0. Connect one to populate this."
    );
  } else if (cov.meetingsExternal > 0) {
    notes.push(
      "Sales meetings counts calendar meetings with at least one external participant, as a proxy for LP and prospect meetings (Attio meetings are not linked to specific LP records)."
    );
  }
  document.getElementById("caveat").innerHTML = notes.map((n) => `<span>${n}</span>`).join("<br>");

  wireTooltips();
  document.getElementById("gate").classList.add("hidden");
  document.getElementById("app").classList.remove("hidden");
}

function wireTooltips() {
  const tip = document.getElementById("tip");
  document.querySelectorAll("rect.bar").forEach((r) => {
    r.addEventListener("mousemove", (e) => {
      const money = r.dataset.money === "1";
      const v = +r.dataset.v;
      tip.textContent = `${monthLabel(r.dataset.m)}: ${money ? fmtMoney(v) : fmtInt(v)}`;
      tip.style.left = e.clientX + 12 + "px";
      tip.style.top = e.clientY - 8 + "px";
      tip.style.opacity = "1";
    });
    r.addEventListener("mouseleave", () => (tip.style.opacity = "0"));
  });
}

// ---- gate wiring -------------------------------------------------------------
let ENVELOPE = null;

async function boot() {
  try {
    const res = await fetch(ENC_URL, { cache: "no-store" });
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
    // Fast pre-check against the verifier hash.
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
