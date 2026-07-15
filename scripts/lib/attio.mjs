// Minimal Attio v2 API client: token resolution + paginated queries.

import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { config } from "../../config.mjs";

/** Resolve the Attio token from env (CI) or ~/.attio-torus.json (local). */
export function resolveToken() {
  if (process.env.ATTIO_TOKEN) return process.env.ATTIO_TOKEN.trim();
  const local = join(homedir(), ".attio-torus.json");
  if (existsSync(local)) {
    const j = JSON.parse(readFileSync(local, "utf8"));
    if (j.token) return String(j.token).trim();
  }
  throw new Error(
    "No Attio token. Set ATTIO_TOKEN env or create ~/.attio-torus.json {\"token\":\"...\"}"
  );
}

async function apiPost(path, body, token) {
  const res = await fetch(`${config.attio.apiBase}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Attio POST ${path} -> ${res.status}: ${text}`);
  }
  return res.json();
}

async function apiGet(path, token) {
  const res = await fetch(`${config.attio.apiBase}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Attio GET ${path} -> ${res.status}: ${text}`);
  }
  return res.json();
}

/** Page through every record of an object. */
export async function queryAllRecords(object, token, filter) {
  const out = [];
  const limit = 500;
  let offset = 0;
  for (;;) {
    const body = { limit, offset };
    if (filter) body.filter = filter;
    const { data } = await apiPost(`/objects/${object}/records/query`, body, token);
    out.push(...data);
    if (data.length < limit) break;
    offset += limit;
  }
  return out;
}

/** Page through every entry of a list (includes when each record was added). */
export async function queryAllListEntries(list, token) {
  const out = [];
  const limit = 500;
  let offset = 0;
  for (;;) {
    const { data } = await apiPost(`/lists/${list}/entries/query`, { limit, offset }, token);
    out.push(...data);
    if (data.length < limit) break;
    offset += limit;
  }
  return out;
}

/** Page through meetings (cursor-based; the API caps page size at 50). */
export async function queryAllMeetings(token, { maxPages = 320 } = {}) {
  const out = [];
  let cursor = null;
  for (let i = 0; i < maxPages; i++) {
    const qs = new URLSearchParams({ limit: "50" });
    if (cursor) qs.set("cursor", cursor);
    const j = await apiGet(`/meetings?${qs.toString()}`, token);
    const data = j.data || [];
    out.push(...data);
    cursor = j.pagination?.next_cursor || null;
    if (!cursor || data.length === 0) break;
  }
  return out;
}

/** Read the object's attribute definitions (slugs, types, title). */
export async function getObjectAttributes(object, token) {
  const { data } = await apiGet(`/objects/${object}/attributes`, token);
  return data;
}

/** Read a list's own attributes (e.g. the pipeline stage/status attribute). */
export async function getListAttributes(list, token) {
  const { data } = await apiGet(`/lists/${list}/attributes`, token);
  return data;
}

// ---- value helpers (Attio returns each attribute as an array of value objs) ----

/** First value object for an attribute slug, or undefined. */
export function firstValue(values, slug) {
  const arr = values?.[slug];
  return Array.isArray(arr) && arr.length ? arr[0] : undefined;
}

/** Numeric value of a number/currency attribute. */
export function numberOf(values, slug) {
  const v = firstValue(values, slug);
  if (!v) return undefined;
  const n = v.value ?? v.currency_value ?? v.number_value;
  return typeof n === "number" ? n : undefined;
}

/** Status/select title for an attribute. */
export function statusTitleOf(values, slug) {
  const v = firstValue(values, slug);
  return v?.status?.title ?? v?.option?.title ?? v?.value ?? undefined;
}

/** ISO date string of a date attribute (or top-level field). */
export function dateOf(values, slug) {
  const v = firstValue(values, slug);
  return v?.value ?? undefined;
}
