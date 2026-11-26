import assert from "node:assert/strict";
import { after, test } from "node:test";
import { db } from "@lomi/db";
import { startWorker } from "../../apps/worker/src/reconcile.js";
import { workspace, until } from "./workspace.js";

after(() => db.$client.end());

const invoice = {
  invoice_number: { value: "INV-2025-0847", quote: "Invoice Number: INV-2025-0847", reason: null },
  issue_date: { value: "2025-09-14", quote: "Issue Date: 2025-09-14", reason: null },
  due_date: { value: "2025-10-14", quote: "Due Date: 2025-10-14", reason: null },
  vendor_name: { value: "MERIDIAN OFFICE SUPPLIES LLC", quote: "MERIDIAN OFFICE SUPPLIES LLC", reason: null },
  total_amount: { value: "$5,230.29", quote: "Total Due: $5,230.29", reason: null },
};

test("an uploaded invoice publishes its verified number, dates, amount and audited call", async t => {
  const { upload, detail } = await workspace(t);
  const receipt = (await upload("invoice", "invoice-001.pdf")).body;
  const close = startWorker(async () => ({
    status: 200, requestId: "fixture-call", body: { stop_reason: "end_turn", content: [{
      type: "text", text: JSON.stringify(invoice),
    }] },
  }));
  try {
    await until(async () => (await detail(receipt.documentId)).status === "extracted");
    const doc = await detail(receipt.documentId);
    assert.equal(doc.values.length, 5);
    assert.equal(doc.progress.pending, 5);
    assert.ok(doc.values.every((f: { value: string | null; gap: unknown }) => f.value && !f.gap));
    const stored = { ...Object.fromEntries(Object.entries(invoice).map(([field, { value, quote }]) => [field, [value, quote]])),
      total_amount: ["523029", invoice.total_amount.quote] };
    assert.deepEqual(Object.fromEntries(doc.values.map((f: { field: string; value: string; quote: string }) => [f.field, [f.value, f.quote]])),
      stored);
    assert.equal(doc.calls[0].runId, receipt.runId);
    assert.equal(doc.calls[0].attempt, 1);
    assert.equal(doc.calls[0].requestBody, undefined);
    assert.equal(doc.calls[0].responseBody, undefined);
    const audit = await db.$client.query(
      "select request_body, response_body from llm_calls where run_id = $1 and attempt = 1",
      [receipt.runId],
    );
    const schema = JSON.parse(audit.rows[0].request_body).output_config.format.schema;
    assert.deepEqual(schema.required.sort(), ["due_date", "invoice_number", "issue_date", "total_amount", "vendor_name"]);
    assert.equal(schema.additionalProperties, false);
    assert.ok(audit.rows[0].response_body.includes(invoice.invoice_number.quote));
  } finally {
    await close();
  }
});

const fixtureCredentials = {
  ANTHROPIC_API_KEY: "fixture-only-api-key",
  ANTHROPIC_AUTH_TOKEN: "fixture-only-auth-token",
};

const rejectedReplies = [
  {
    name: "malformed structured output",
    code: "provider_error",
    body: { stop_reason: "end_turn", content: [{
      type: "text", text: JSON.stringify({ invoice_number: {
        value: 123, quote: Object.values(fixtureCredentials).join(" "), reason: null,
      } }),
    }] },
  },
  {
    name: "a token limit even with valid parsed output",
    code: "max_tokens",
    body: { stop_reason: "max_tokens", parsed_output: invoice,
      content: [{ type: "text", text: JSON.stringify(invoice) }] },
  },
  {
    name: "a refusal with non-JSON text",
    code: "refusal",
    body: { stop_reason: "refusal", content: [{ type: "text", text: "I cannot process this document." }] },
  },
  {
    name: "a missing stop_reason",
    code: "provider_error",
    body: { content: [{ type: "text", text: JSON.stringify(invoice) }] },
  },
  {
    name: "an unknown stop_reason",
    code: "provider_error",
    body: { stop_reason: "not_a_stop_reason", content: [{ type: "text", text: JSON.stringify(invoice) }] },
  },
];

for (const { name, code, body } of rejectedReplies) {
  test(`${name} fails the run and preserves the audited response`, async t => {
    const { upload, detail } = await workspace(t);
    const receipt = (await upload("invoice", "invoice-001.pdf")).body;
    let expectedBody = JSON.stringify(body);
    for (const [variable, credential] of Object.entries(fixtureCredentials)) {
      const previous = process.env[variable];
      process.env[variable] = credential;
      t.after(() => {
        if (previous === undefined) delete process.env[variable];
        else process.env[variable] = previous;
      });
      expectedBody = expectedBody.replaceAll(credential, "[redacted]");
    }
    const logs = t.mock.method(console, "log", () => {});
    const errors = t.mock.method(console, "error", () => {});
    const close = startWorker(async () => ({ status: 200, requestId: "rejected-fixture", body }));
    try {
      await until(async () => ["extracted", "failed"].includes((await detail(receipt.documentId)).status));
      const doc = await detail(receipt.documentId);
      assert.equal(doc.status, "failed");
      assert.equal(doc.error.code, code);
      assert.match(doc.error.message, /\S/);
      assert.deepEqual(doc.values, []);
      const audit = await db.$client.query(
        "select response_body, outcome from llm_calls where run_id = $1 and attempt = 1",
        [receipt.runId],
      );
      assert.deepEqual(audit.rows, [{ response_body: expectedBody, outcome: "error" }]);
      const responseLog = logs.mock.calls.map(call => JSON.parse(call.arguments[0]))
        .find(entry => entry.requestId === "rejected-fixture");
      assert.equal(responseLog?.responseBody, expectedBody);
      const logged = JSON.stringify([...logs.mock.calls, ...errors.mock.calls].map(call => call.arguments));
      for (const credential of Object.values(fixtureCredentials)) {
        assert.ok(!logged.includes(credential));
      }
    } finally {
      await close();
    }
  });
}

test("an invented quote and omitted fields become gaps", async t => {
  const { upload, detail } = await workspace(t);
  const receipt = (await upload("invoice", "invoice-001.pdf")).body;
  const quote = "Invoice Number: INV-2025-0847";
  const close = startWorker(async () => ({
    status: 200, requestId: "fixture-call", body: { stop_reason: "end_turn", content: [{
      type: "text", text: JSON.stringify({
        invoice_number: { value: "INV-2025-0847", quote, reason: null },
        vendor_name: { value: "Imaginary", quote: "Imaginary vendor", reason: null },
      }),
    }] },
  }));
  try {
    await until(async () => (await detail(receipt.documentId)).status === "extracted");
    const doc = await detail(receipt.documentId);
    const byField = Object.fromEntries(doc.values.map((f: { field: string }) => [f.field, f]));
    assert.equal(byField.invoice_number.value, "INV-2025-0847");
    assert.equal(byField.invoice_number.quote, quote);
    assert.equal(byField.vendor_name.value, null);
    assert.equal(byField.vendor_name.gap.code, "evidence_not_found");
    for (const field of ["issue_date", "due_date", "total_amount"]) {
      assert.equal(byField[field].value, null, field);
      assert.equal(byField[field].gap.code, "missing_from_response", field);
    }
  } finally {
    await close();
  }
});

type PublishedField = {
  field: string;
  value: string | null;
  quote: string | null;
  gap: { code: string; reason: string } | null;
};

function byField(values: PublishedField[]) {
  return Object.fromEntries(values.map(({ field, value, quote, gap }) => [field, { value, quote, gap }]));
}

test("uploaded leases publish typed fields across a line wrap and reject a case-changed quote", async t => {
  const { upload, detail } = await workspace(t);
  const lease = (await upload("lease", "lease-excerpt-001.pdf")).body;
  const changed = (await upload("lease", "lease-excerpt-001.pdf")).body;
  const candidates = {
    tenant_name: { value: "Dana Okafor", quote: 'Dana Okafor ("Tenant")', reason: null },
    monthly_rent: { value: "$2,350.00", quote: "monthly rent of $2,350.00", reason: null },
    security_deposit: { value: "$3,525.00", quote: "the sum of $3,525.00", reason: null },
    lease_start: { value: "March 1, 2025", quote: "commencing on March 1, 2025", reason: null },
    term_months: { value: "24", quote: "The initial term of this Lease shall be twenty-four (24) months", reason: null },
  };
  const changedCandidates = {
    ...candidates,
    tenant_name: { ...candidates.tenant_name, quote: 'DANA OKAFOR ("Tenant")' },
  };
  const close = startWorker(async versionId => ({
    status: 200, requestId: "fixture-call", body: { stop_reason: "end_turn", content: [{
      type: "text", text: JSON.stringify(versionId === changed.versionId ? changedCandidates : candidates),
    }] },
  }));
  try {
    const expected = {
      monthly_rent: { value: "235000", quote: candidates.monthly_rent.quote, gap: null },
      security_deposit: { value: "352500", quote: candidates.security_deposit.quote, gap: null },
      lease_start: { value: "2025-03-01", quote: candidates.lease_start.quote, gap: null },
      term_months: { value: "24", quote: candidates.term_months.quote, gap: null },
    };
    await until(async () => (await detail(lease.documentId)).status === "extracted");
    const verified = await detail(lease.documentId);
    assert.equal(verified.values.length, 5);
    assert.deepEqual(byField(verified.values), {
      ...expected,
      tenant_name: { value: "Dana Okafor", quote: candidates.tenant_name.quote, gap: null },
    });

    await until(async () => (await detail(changed.documentId)).status === "extracted");
    const rejected = await detail(changed.documentId);
    assert.equal(rejected.values.length, 5);
    const { tenant_name: tenant, ...otherFields } = byField(rejected.values);
    assert.deepEqual(otherFields, expected);
    assert.equal(tenant.value, null);
    assert.equal(tenant.quote, null);
    assert.equal(tenant.gap?.code, "evidence_not_found");
    assert.match(tenant.gap?.reason ?? "", /\S/);
  } finally {
    await close();
  }
});

test("an uploaded market report publishes five fields and an explicit income gap", async t => {
  const { upload, detail } = await workspace(t);
  const receipt = (await upload("market_report", "market-report-excerpt-001.pdf")).body;
  const candidates = {
    report_quarter: { value: "Q3 2025", quote: "Reporting Period: Q3 2025", reason: null },
    market_area: { value: "Eastport-Harborview Submarket", quote: "Market Area: Eastport-Harborview Submarket", reason: null },
    vacancy_rate: { value: "4.2%", quote: "overall vacancy rate declined to 4.2%", reason: null },
    average_rent_1br: { value: "$1,985", quote: "Average asking rent for a one-bedroom unit reached $1,985", reason: null },
    year_over_year_rent_growth: { value: "3.8%", quote: "a year-over-year increase of 3.8%", reason: null },
  };
  const close = startWorker(async () => ({
    status: 200, requestId: "fixture-call", body: { stop_reason: "end_turn", content: [{
      type: "text", text: JSON.stringify(candidates),
    }] },
  }));
  try {
    await until(async () => (await detail(receipt.documentId)).status === "extracted");
    const doc = await detail(receipt.documentId);
    assert.equal(doc.values.length, 6);
    const { median_household_income: income, ...verified } = byField(doc.values);
    assert.deepEqual(verified, {
      report_quarter: { value: "Q3 2025", quote: candidates.report_quarter.quote, gap: null },
      market_area: { value: "Eastport-Harborview Submarket", quote: candidates.market_area.quote, gap: null },
      vacancy_rate: { value: "4.2", quote: candidates.vacancy_rate.quote, gap: null },
      average_rent_1br: { value: "198500", quote: candidates.average_rent_1br.quote, gap: null },
      year_over_year_rent_growth: { value: "3.8", quote: candidates.year_over_year_rent_growth.quote, gap: null },
    });
    assert.equal(income.value, null);
    assert.equal(income.quote, null);
    assert.equal(income.gap?.code, "missing_from_response");
    assert.match(income.gap?.reason ?? "", /\S/);
  } finally {
    await close();
  }
});
