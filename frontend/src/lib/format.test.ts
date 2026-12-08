import test from "node:test";
import assert from "node:assert/strict";
import { formatDuration, formatRate, runLabel } from "./format";

test("a rate with nothing judged has no number", () => {
  assert.equal(formatRate(null), "no signal yet");
  assert.equal(formatRate(2 / 3), "67%");
});

test("durations read in the unit that fits", () => {
  assert.equal(formatDuration(null), "unknown");
  assert.equal(formatDuration(850), "850 ms");
  assert.equal(formatDuration(12_340), "12.3 s");
  assert.equal(formatDuration(125_000), "2 min 5 s");
});

test("a run says what happened and why", () => {
  assert.equal(runLabel(null), "Reviewed");
  assert.equal(runLabel({ status: "done", reason: null }), "Reviewed");
  assert.equal(runLabel({ status: "queued", reason: null }), "Queued");
  assert.equal(runLabel({ status: "queued", reason: "retrying" }), "Waiting to retry");
  assert.equal(runLabel({ status: "running", reason: null }), "Reviewing");
  assert.equal(runLabel({ status: "failed", reason: "error" }), "Failed");
  assert.equal(runLabel({ status: "skipped", reason: "daily_limit" }), "Skipped: daily limit reached");
  assert.equal(runLabel({ status: "skipped", reason: "no_reviewable_files" }), "Skipped: no files to review");
  assert.equal(runLabel({ status: "skipped", reason: "error" }), "Skipped");
});
