#!/usr/bin/env node
// Reads coverage/coverage-summary.json (Vitest V8 json-summary reporter) and
// prints the SS5 coverage-contract line as the final stdout line (SS11.1).
// Fails closed: a missing or malformed summary exits non-zero and prints no line.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const summaryPath = join(process.cwd(), "coverage/coverage-summary.json");

let summary;
try {
  summary = JSON.parse(readFileSync(summaryPath, "utf8"));
} catch {
  console.error(`coverage-line: cannot read ${summaryPath}`);
  process.exit(1);
}

const pct = summary?.total?.lines?.pct;
if (typeof pct !== "number" || !Number.isFinite(pct) || pct < 0 || pct > 100) {
  console.error(
    "coverage-line: missing or invalid total.lines.pct in coverage summary",
  );
  process.exit(1);
}

const value = Math.round((pct / 100) * 10000) / 10000;
console.log(`loomcode-coverage: ${value}`);
