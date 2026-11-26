import assert from "node:assert/strict";
import { test } from "node:test";
import { ground } from "./evidence.js";

const invoice = `MERIDIAN OFFICE SUPPLIES LLC
482 Commerce Way, Suite 210
Eastport, CA 94702
INVOICE
Invoice Number: INV-2025-0847
Issue Date: 2025-09-14
Due Date: 2025-10-14
Total Due: $5,230.29`;

const invoiceFields = {
  invoice_number: { value: "INV-2025-0847", quote: "Invoice Number: INV-2025-0847", reason: null },
  issue_date: { value: "2025-09-14", quote: "Issue Date: 2025-09-14", reason: null },
  due_date: { value: "2025-10-14", quote: "Due Date: 2025-10-14", reason: null },
  vendor_name: { value: "MERIDIAN OFFICE SUPPLIES LLC", quote: "MERIDIAN OFFICE SUPPLIES LLC", reason: null },
  total_amount: { value: "$5,230.29", quote: "Total Due: $5,230.29", reason: null },
};

test("invoice-001's five full values still verify", () => {
  for (const [type, field] of [
    ["string", invoiceFields.invoice_number],
    ["date", invoiceFields.issue_date],
    ["date", invoiceFields.due_date],
    ["string", invoiceFields.vendor_name],
    ["money", invoiceFields.total_amount],
  ] as const) {
    const stored = field.value === "$5,230.29" ? "5230.29" : field.value;
    const result = ground(invoice, type, field);
    assert.equal(result.gapCode, null, field.value);
    assert.equal(result.value, stored);
    assert.equal(result.quote, field.quote);
  }
});

test("clipped amounts, dates and identifiers do not verify", () => {
  const clipped = [
    { value: "5,230", quote: "Total Due: $5,230.29", type: "money" },
    { value: "$5,230", quote: "Total Due: $5,230.29", type: "money" },
    { value: "525.00", quote: "$3,525.00", type: "money" },
    { value: "2025-10", quote: "Due Date: 2025-10-14", type: "date" },
    { value: "INV-2025", quote: "Invoice Number: INV-2025-0847", type: "string" },
  ];
  for (const field of clipped) {
    const result = ground(invoice + "\nAmount: $3,525.00", field.type, { ...field, reason: null });
    assert.equal(result.value, null, field.value);
    assert.equal(result.gapCode, field.value === "2025-10" ? "invalid_value" : "value_not_in_evidence", field.value);
  }
});

test("a clipped quote is not found in the source", () => {
  const result = ground(invoice, "money", {
    value: "$5,230.29",
    quote: "Total Due: $5,230",
    reason: null,
  });
  assert.equal(result.value, null);
  assert.equal(result.gapCode, "evidence_not_found");
});

test("stores money as a plain decimal and dates as ISO", () => {
  const money = ground(invoice, "money", invoiceFields.total_amount);
  assert.equal(money.value, "5230.29");
  assert.equal(money.quote, "Total Due: $5,230.29");
  const english = ground("The term ends March 1, 2025.", "date", {
    value: "March 1, 2025", quote: "The term ends March 1, 2025.", reason: null,
  });
  assert.equal(english.value, "2025-03-01");
  const fromIso = ground("The term ends March 1, 2025.", "date", {
    value: "2025-03-01", quote: "The term ends March 1, 2025.", reason: null,
  });
  assert.equal(fromIso.value, "2025-03-01");
});
