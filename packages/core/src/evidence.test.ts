import assert from "node:assert/strict";
import { test } from "node:test";
import { formatMoney, ground, parseMoney } from "./evidence.js";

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
    const stored = field.value === "$5,230.29" ? "523029" : field.value;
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

test("stores money as integer cents and dates as ISO", () => {
  const money = ground(invoice, "money", invoiceFields.total_amount);
  assert.equal(money.value, "523029");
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

const lease = `2. TERM. The initial term of this Lease shall be twenty-four (24)
months, commencing on March 1, 2025 and ending on February 28, 2027,
unless terminated earlier in accordance with this Agreement.`;

test("a wrapped quote matches and a case-changed quote does not", () => {
  const quote = "twenty-four (24) months, commencing on March 1, 2025";
  const result = ground(lease, "date", { value: "March 1, 2025", quote, reason: null });
  assert.equal(result.gapCode, null);
  assert.equal(result.value, "2025-03-01");
  assert.equal(result.quote, quote);
  const cased = ground(lease, "date", { value: "March 1, 2025", quote: quote.toUpperCase(), reason: null });
  assert.equal(cased.value, null);
  assert.equal(cased.gapCode, "evidence_not_found");
});

test("a title-cased vendor stores the document's spelling", () => {
  const result = ground("MERIDIAN OFFICE SUPPLIES LLC", "string", {
    value: "Meridian Office Supplies Llc",
    quote: "MERIDIAN OFFICE SUPPLIES LLC",
    reason: null,
  });
  assert.equal(result.gapCode, null);
  assert.equal(result.value, "MERIDIAN OFFICE SUPPLIES LLC");
});

test("stores a whole-dollar amount, a count and a percent", () => {
  const money = ground("Average asking rent reached $1,985 per month", "money", {
    value: "$1,985", quote: "Average asking rent reached $1,985 per month", reason: null,
  });
  assert.equal(money.value, "198500");
  const count = ground(lease, "number", {
    value: "24", quote: "twenty-four (24) months", reason: null,
  });
  assert.equal(count.value, "24");
  const parenthesized = ground(lease, "number", {
    value: "(24)", quote: "twenty-four (24) months", reason: null,
  });
  assert.equal(parenthesized.value, "24");
  const percent = ground("The overall vacancy rate declined to 4.2%, down from 4.9%.", "percent", {
    value: "4.2%", quote: "The overall vacancy rate declined to 4.2%, down from 4.9%.", reason: null,
  });
  assert.equal(percent.value, "4.2");
  const bare = ground("The overall vacancy rate declined to 4.2%, down from 4.9%.", "percent", {
    value: "4.2", quote: "vacancy rate declined to 4.2%", reason: null,
  });
  assert.equal(bare.value, "4.2");
});

test("a clipped percent does not verify", () => {
  const result = ground("The overall vacancy rate declined to 4.2%.", "percent", {
    value: "4", quote: "vacancy rate declined to 4.2%", reason: null,
  });
  assert.equal(result.value, null);
  assert.equal(result.gapCode, "value_not_in_evidence");
});

test("money matching is exact to every decimal and uses no floating point", () => {
  const quote = "Total Due: $5,230.29";
  for (const value of ["5230.3", "5230.290", "5230.28"]) {
    const result = ground(invoice, "money", { value, quote, reason: null });
    assert.equal(result.value, null, value);
    assert.equal(result.gapCode, value === "5230.28" ? "value_not_in_evidence" : "invalid_value", value);
  }
  const printed = ground(invoice, "money", { value: "$5,230.29", quote, reason: null });
  assert.equal(printed.value, "523029");
});

test("sign and currency are part of a money match", () => {
  const cases = [
    { value: "$50.00", quote: "-$50.00", text: "Credit: -$50.00" },
    { value: "$50.00", quote: "$50.00", text: "Credit: - $50.00" },
    { value: "$50.00", quote: "Credit: - $50.00", text: "Credit: - $50.00" },
    { value: "$50.00", quote: "C$50.00", text: "Fee: C$50.00" },
    { value: "5230.29", quote: "5,230.29", text: "Total: EUR 5,230.29" },
    { value: "5230.29", quote: "EUR 5,230.29", text: "Total: EUR 5,230.29" },
    { value: "5230.29", quote: "5,230.29 €", text: "Total: 5,230.29 €" },
    { value: "50.00", quote: "50.00 CR", text: "Balance: 50.00 CR" },
    { value: "50.00", quote: "50.00-", text: "Balance: 50.00-" },
    { value: "$50.00", quote: "Fee: + $50.00", text: "Fee: + $50.00" },
    { value: "$50.00", quote: "($50.00)", text: "Credit: ($50.00)" },
    { value: "5,230.29", quote: "€5,230.29", text: "Total: €5,230.29" },
  ];
  for (const field of cases) {
    const result = ground(field.text, "money", { value: field.value, quote: field.quote, reason: null });
    assert.equal(result.value, null, field.quote);
    assert.equal(result.gapCode, "value_not_in_evidence", field.quote);
  }
  const supported = ground("Fee: $50.00", "money", {
    value: "$50.00", quote: "Fee: $50.00", reason: null,
  });
  assert.equal(supported.value, "5000");
  assert.equal(ground("Fee: 50.00", "money", { value: "50.00", quote: "Fee: 50.00", reason: null }).value, "5000");
  assert.equal(ground("Credit: - $50.00. Fee: $50.00.", "money", { value: "50.00", quote: "$50.00", reason: null }).value,
    "5000");
  const currency = ground("Total: €5,230.29", "money", {
    value: "€5,230.29", quote: "Total: €5,230.29", reason: null,
  });
  assert.equal(currency.value, null);
  assert.equal(currency.gapCode, "invalid_value");
});

test("cents format as decimal dollars and round-trip through the parser", () => {
  assert.equal(formatMoney("523029"), "5230.29");
  assert.equal(formatMoney("198500"), "1985.00");
  assert.equal(parseMoney(formatMoney("523029")), "523029");
  assert.equal(parseMoney(formatMoney("198500")), "198500");
  assert.equal(parseMoney("6126.45"), "612645");
  assert.equal(formatMoney("612645"), "6126.45");
  for (const legacy of ["", "$50.00", "invalid", "-9999"]) assert.equal(formatMoney(legacy), legacy);
});
