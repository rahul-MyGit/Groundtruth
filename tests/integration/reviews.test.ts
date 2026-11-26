import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db } from "@lomi/db";
import type { Field, ReviewInput } from "@lomi/contracts";
import { startWorker } from "../../apps/worker/src/reconcile.js";
import { workspace, until } from "./workspace.js";

after(() => db.$client.end());

const first = {
  invoice_number: { value: "INV-2025-0847", quote: "Invoice Number: INV-2025-0847", reason: null },
  issue_date: { value: "2025-09-14", quote: "Issue Date: 2025-09-14", reason: null },
  due_date: { value: "2025-10-14", quote: "Due Date: 2025-10-14", reason: null },
  vendor_name: {
    value: "MERIDIAN OFFICE SUPPLIES LLC",
    quote: "MERIDIAN OFFICE SUPPLIES LLC",
    reason: null,
  },
  total_amount: { value: "$5,230.29", quote: "Total Due: $5,230.29", reason: null },
};

const revised = {
  ...first,
  issue_date: { ...first.issue_date, quote: "2025-09-14" },
  due_date: { value: "2025-11-13", quote: "Due Date: 2025-11-13", reason: null },
  total_amount: { value: "$6,126.45", quote: "Total Due: $6,126.45", reason: null },
};

function reply(
  fields: Record<string, { value: string | null; quote: string | null; reason: string | null }>,
) {
  return {
    status: 200,
    body: { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(fields) }] },
  };
}

for (const reviewed of [true, false]) {
  test(
    reviewed
      ? "Test 14: a reviewed invoice carries three decisions and shows exactly two changed fields"
      : "Test 15: an unreviewed invoice has two changed fields and three unchanged fields awaiting review",
    async t => {
      const { api, upload, revision, detail } = await workspace(t);
      const receipt = (await upload("invoice", "invoice-001.pdf")).body;
      const id = receipt.documentId;
      const close = startWorker(async versionId =>
        reply(versionId === receipt.versionId ? first : revised),
      );
      const review = (id: string, decision: ReviewInput) =>
        api.post(`/values/${id}/review`).send(decision);
      const progress = () => api.get(`/documents/${id}/progress`).expect(200);
      const empty = {
        version: 1,
        pending: 0,
        approved: 0,
        corrected: 0,
        carriedOver: 0,
        changedPending: 0,
        unchangedUnreviewed: 0,
      };
      try {
        await until(async () => (await detail(id)).status === "extracted");
        const v1 = await detail(id);
        assert.equal(v1.values.length, 5);
        if (reviewed) {
          await review(randomUUID(), { action: "approve" }).expect(404);
          const amount: Field = v1.values.find((f: Field) => f.field === "total_amount");
          await review(amount.id, { action: "correct", value: "5,230.29 pounds" }).expect(400);
          for (const field of v1.values as Field[]) {
            const decision: ReviewInput =
              field.field === "vendor_name"
                ? {
                    action: "correct",
                    value: "Meridian Office Supplies, LLC",
                    note: "Use the registered spelling.",
                    expectedRevision: 0,
                  }
                : { action: "approve", expectedRevision: 0 };
            const { body } = await review(field.id, decision).expect(200);
            assert.equal(body.field.review.revision, 1);
          }
          assert.deepEqual((await progress()).body, { ...empty, approved: 4, corrected: 1 });
        }

        const historical = await detail(id);
        await revision(id, "invoice-001.v2.pdf").expect(202);
        assert.deepEqual((await progress()).body, { ...empty, version: 2 });
        await review(historical.values[0].id, { action: "approve" }).expect(400);
        await until(async () => (await detail(id)).status === "extracted");
        const v2 = await detail(id);
        const expected = {
          ...empty,
          version: 2,
          pending: reviewed ? 2 : 5,
          carriedOver: reviewed ? 3 : 0,
          changedPending: 2,
          unchangedUnreviewed: reviewed ? 0 : 3,
        };
        assert.deepEqual(v2.progress, expected);
        assert.deepEqual((await progress()).body, expected);
        const list = (await api.get("/documents").expect(200)).body;
        assert.deepEqual(
          list.items.find((doc: { documentId: string }) => doc.documentId === id).progress,
          expected,
        );
        assert.deepEqual((await detail(id, 1)).values, historical.values);
        assert.equal(v2.baselineVersion, 1);
        assert.deepEqual(
          v2.values.filter((f: Field) => f.change.status === "changed").map((f: Field) => f.field),
          ["due_date", "total_amount"],
        );
        const oldFields = new Map<string, Field>(
          historical.values.map((field: Field) => [field.field, field]),
        );
        for (const field of v2.values as Field[]) {
          const prior = oldFields.get(field.field)!;
          assert.deepEqual(field.previous, {
            version: 1,
            value: prior.value,
            currency: prior.currency,
            effectiveValue: prior.effectiveValue,
            effectiveCurrency: prior.effectiveCurrency,
            quote: prior.quote,
            gap: prior.gap,
            review: prior.review,
          });
          if (reviewed && field.change.status === "unchanged") {
            assert.deepEqual(field.review, {
              ...prior.review,
              id: field.review?.id,
              revision: 1,
              origin: "carried_over",
              sourceReviewId: prior.review?.id,
            });
            assert.equal(field.effectiveValue, prior.effectiveValue);
            assert.equal(field.bucket, "carriedOver");
          } else {
            assert.deepEqual(field.reviews, []);
            assert.equal(field.bucket, "pending");
          }
        }

        if (reviewed) {
          const carried: Field = v2.values.find((f: Field) => f.field === "vendor_name");
          const attempts = await Promise.all([
            review(carried.id, { action: "approve", expectedRevision: 1 }),
            review(carried.id, { action: "correct", value: "Meridian", expectedRevision: 1 }),
          ]);
          assert.deepEqual(attempts.map(result => result.status).sort(), [200, 409]);
          const committed = attempts.find(result => result.status === 200)!.body;
          assert.equal(committed.field.review.revision, 2);
          assert.equal(committed.field.review.origin, "human");
          assert.deepEqual(committed.field.reviews[0], carried.review);
          assert.equal(committed.progress.carriedOver, 2);
          const appended = await review(carried.id, { action: "approve" }).expect(200);
          assert.equal(appended.body.field.review.revision, 3);
          assert.equal(appended.body.progress.approved, 1);
          assert.deepEqual((await progress()).body, appended.body.progress);
        }
      } finally {
        await close();
      }
    },
  );
}

test("gap decisions keep the machine observation and never authorize a revised field", async t => {
  const { api, upload, revision, detail } = await workspace(t);
  const receipt = (await upload("invoice", "invoice-001.pdf")).body;
  const id = receipt.documentId;
  const oldNumber = { ...first.invoice_number, quote: "INVOICE Invoice Number: INV-2025-0847" };
  const gap = { value: null, quote: null, reason: "Fixture response omitted the value." };
  const close = startWorker(async versionId =>
    reply(
      versionId === receipt.versionId
        ? { ...first, invoice_number: oldNumber, issue_date: gap, vendor_name: gap }
        : { ...revised, vendor_name: gap, due_date: gap },
    ),
  );
  try {
    await until(async () => (await detail(id)).status === "extracted");
    const fields: Field[] = (await detail(id)).values;
    const vendor = fields.find(f => f.field === "vendor_name")!;
    const issue = fields.find(f => f.field === "issue_date")!;
    const confirmed = (
      await api
        .post(`/values/${vendor.id}/review`)
        .send({ action: "approve", expectedRevision: 0 })
        .expect(200)
    ).body;
    assert.equal(confirmed.field.effectiveValue, null);
    assert.equal(confirmed.progress.approved, 1);
    const corrected = (
      await api
        .post(`/values/${issue.id}/review`)
        .send({
          action: "correct",
          value: "September 14, 2025",
          note: "Verified by reviewer.",
        })
        .expect(200)
    ).body;
    assert.equal(corrected.field.effectiveValue, "2025-09-14");
    assert.equal(corrected.field.effectiveCurrency, null);
    assert.equal(corrected.field.review.currency, null);
    assert.equal(corrected.field.value, null);
    assert.deepEqual(corrected.field.gap, issue.gap);
    assert.equal(corrected.progress.corrected, 1);
    const amount = fields.find(f => f.field === "total_amount")!;
    const euros = (
      await api
        .post(`/values/${amount.id}/review`)
        .send({ action: "correct", value: "€6,126.45" })
        .expect(200)
    ).body;
    assert.equal(euros.field.currency, "USD");
    assert.equal(euros.field.effectiveValue, "612645");
    assert.equal(euros.field.effectiveCurrency, "EUR");
    assert.deepEqual(
      [euros.field.review.correctedValue, euros.field.review.currency],
      ["612645", "EUR"],
    );
    const number = fields.find(f => f.field === "invoice_number")!;
    const approved = (
      await api.post(`/values/${number.id}/review`).send({ action: "approve" }).expect(200)
    ).body;

    await revision(id, "invoice-001.v2.pdf").expect(202);
    await until(async () => (await detail(id)).status === "extracted");
    const updated: Field[] = (await detail(id)).values;
    for (const [key, reason, prior] of [
      ["vendor_name", "gap_on_either_side", confirmed.field.review],
      ["issue_date", "now_found", corrected.field.review],
      ["due_date", "now_missing", null],
      ["invoice_number", "evidence_changed", approved.field.review],
    ]) {
      const field = updated.find(f => f.field === key)!;
      assert.deepEqual(field.change, { status: "changed", reason });
      assert.equal(field.bucket, "pending");
      assert.deepEqual(field.previous?.review, prior);
    }
    const updatedNumber = updated.find(f => f.field === "invoice_number")!;
    assert.equal(updatedNumber.previous?.value, updatedNumber.value);
    assert.equal(updatedNumber.previous?.quote, oldNumber.quote);
    assert.equal(updatedNumber.quote, revised.invoice_number.quote);
  } finally {
    await close();
  }
});
