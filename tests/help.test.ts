import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { disputeWindowHours, feePercent, hoursText } from "../src/lib/rules.ts";

const PAGE = path.join(import.meta.dirname, "../src/app/how-it-works/page.tsx");

test("How it Works quotes rule numbers from rules.ts instead of typing them in", () => {
  // Strip comments, then look for numbers written next to the units the rules use.
  const src = fs.readFileSync(PAGE, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const hardcoded = src.match(/\b\d+(\.\d+)?\s*(%|percent|hours?|days?|minutes?|attempts?|times|tries)\b/gi) ?? [];
  assert.deepEqual(hardcoded, [], "Use the values from src/lib/rules.ts so the page changes when the rules do");
});

test("How it Works covers every topic the site links to", () => {
  const src = fs.readFileSync(PAGE, "utf8");
  for (const id of ["verify", "bidding", "winning", "escrow", "delivery", "problems", "failed", "fees", "riders", "selling", "payouts", "safety", "statuses"]) {
    assert.ok(src.includes(`["${id}",`), `missing section #${id}`);
  }
  // Every /how-it-works#anchor used elsewhere in the app must exist on the page.
  const appDir = path.join(import.meta.dirname, "../src");
  const files = fs.readdirSync(appDir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && /\.tsx?$/.test(f.name));
  for (const f of files) {
    const text = fs.readFileSync(path.join(f.parentPath, f.name), "utf8");
    for (const m of text.matchAll(/\/how-it-works#([\w-]+)/g)) assert.ok(src.includes(`["${m[1]}",`), `${f.name} links to missing #${m[1]}`);
  }
});

test("rules read their environment overrides", () => {
  const before = { fee: process.env.PLATFORM_FEE_PERCENT, win: process.env.DISPUTE_WINDOW_HOURS };
  process.env.PLATFORM_FEE_PERCENT = "7.5";
  process.env.DISPUTE_WINDOW_HOURS = "12";
  try {
    assert.equal(feePercent(), 7.5);
    assert.equal(disputeWindowHours(), 12);
    assert.equal(hoursText(disputeWindowHours()), "12 hours");
    assert.equal(hoursText(1), "1 hour");
  } finally {
    if (before.fee === undefined) delete process.env.PLATFORM_FEE_PERCENT;
    else process.env.PLATFORM_FEE_PERCENT = before.fee;
    if (before.win === undefined) delete process.env.DISPUTE_WINDOW_HOURS;
    else process.env.DISPUTE_WINDOW_HOURS = before.win;
  }
});
