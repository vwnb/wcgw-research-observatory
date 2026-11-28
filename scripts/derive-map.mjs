import { readFile } from "node:fs/promises";
import { buildThreadMap, THREAD_MAP_SCRIPT_VERSION } from "../lib/derive-map.mjs";

const sourcePath = process.argv[2];
if (!sourcePath) {
  process.stderr.write(`usage: node scripts/derive-map.mjs <threads.json>\n`);
  process.exit(2);
}

const parsed = JSON.parse(await readFile(sourcePath, "utf8"));
const threads = Array.isArray(parsed) ? parsed : parsed.threads;
if (!Array.isArray(threads)) {
  process.stderr.write("input must be an array or an object with a threads array\n");
  process.exit(2);
}

const result = buildThreadMap(threads, {
  asOf: parsed.asOf ?? null,
  spacingX: parsed.spacingX,
  spacingY: parsed.spacingY,
  maxLabel: parsed.maxLabel,
});
process.stdout.write(`${JSON.stringify({ scriptVersion: THREAD_MAP_SCRIPT_VERSION, ...result }, null, 2)}\n`);
