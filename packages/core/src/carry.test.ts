import assert from "node:assert/strict";
import { test } from "node:test";
import { compareField } from "./carry.js";
import { normalize } from "./text.js";

const previous = { value: "2025-09-14", quote: "Issue Date: 2025-09-14" };
const fresh = { ...previous, quote: "2025-09-14" };
const gap = { value: null, quote: null };

test("Test 4: a relocated old passage survives different fresh quote boundaries", () => {
  const text = normalize("Revision of 2025-09-14\fINVOICE\nIssue Date: 2025-09-14");
  assert.deepEqual(compareField(previous, fresh, text), {
    status: "unchanged",
    reason: "evidence_and_value_unchanged",
  });
});

test("Test 5: both the canonical value and the bounded original passage must match", () => {
  assert.equal(compareField(previous, fresh, "Issued 2025-09-14").reason, "evidence_changed");
  assert.equal(compareField(previous, fresh, "Issue Date: 2025-09-140").reason, "evidence_changed");
  assert.equal(compareField(previous, fresh, "issue date: 2025-09-14").reason, "evidence_changed");
  assert.equal(
    compareField(previous, { ...fresh, value: "2025-09-15" }, previous.quote).reason,
    "value_changed",
  );
  assert.equal(
    compareField({ value: "ACME", quote: "ACME" }, { value: "Acme", quote: "Acme" }, "ACME Acme")
      .reason,
    "value_changed",
  );
  const usd = { value: "523029", currency: "USD", quote: "Total: 523029" };
  assert.equal(compareField(usd, { ...usd, currency: "JPY" }, usd.quote).reason, "value_changed");
});

test("whitespace-normalized quotes still count as unchanged evidence", () => {
  const spaced = { value: "2025-09-14", quote: "Issue  Date:\u00a02025-09-14" };
  const text = normalize("Issue Date: 2025-09-14");
  assert.deepEqual(compareField(spaced, previous, text), {
    status: "unchanged",
    reason: "evidence_and_value_unchanged",
  });
});

test("Test 6: a gap on either side requires a new decision", () => {
  assert.equal(compareField(undefined, gap, "").reason, "no_baseline");
  assert.equal(compareField(gap, gap, "").reason, "gap_on_either_side");
  assert.equal(compareField(previous, gap, previous.quote).reason, "now_missing");
  assert.equal(compareField(gap, fresh, previous.quote).reason, "now_found");
});
