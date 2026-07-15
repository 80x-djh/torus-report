// One-off: dump the live Torus schema so we can confirm MAPPING in fetch-attio.mjs.
// Run: node scripts/inspect-attio.mjs   (needs ATTIO_TOKEN or ~/.attio-torus.json)

import { config } from "../config.mjs";
import {
  resolveToken,
  getObjectAttributes,
  getListAttributes,
  queryAllRecords,
  queryAllListEntries,
} from "./lib/attio.mjs";

const token = resolveToken();

const objAttrs = await getObjectAttributes(config.attio.lpsObject, token);
console.log(`\n=== ${config.attio.lpsObject} object attributes ===`);
for (const a of objAttrs) {
  const opts =
    a.type === "status" || a.type === "select"
      ? " [statuses/options: read from a sample record below]"
      : "";
  console.log(`  ${a.api_slug.padEnd(28)} ${a.type}${opts}  "${a.title}"`);
}

try {
  const listAttrs = await getListAttributes(config.attio.pipelineList, token);
  console.log(`\n=== ${config.attio.pipelineList} list attributes ===`);
  for (const a of listAttrs) {
    console.log(`  ${a.api_slug.padEnd(28)} ${a.type}  "${a.title}"`);
  }
} catch (e) {
  console.log(`\n(list attributes: ${e.message})`);
}

const records = await queryAllRecords(config.attio.lpsObject, token);
console.log(`\n=== ${records.length} records; sample values (first 3) ===`);
for (const r of records.slice(0, 3)) {
  console.log(`\n-- record ${r.id?.record_id || r.id} created_at=${r.created_at}`);
  console.log(JSON.stringify(r.values, null, 2).slice(0, 2000));
}

const entries = await queryAllListEntries(config.attio.pipelineList, token);
console.log(`\n=== ${entries.length} pipeline entries; sample (first 2) ===`);
for (const e of entries.slice(0, 2)) {
  console.log(JSON.stringify(e, null, 2).slice(0, 1200));
}

// Distinct status titles actually in use.
const titles = new Set();
for (const r of records) {
  const s = r.values?.status?.[0]?.status?.title;
  if (s) titles.add(s);
}
console.log(`\n=== distinct status titles in use ===\n  ${[...titles].join("\n  ")}`);
