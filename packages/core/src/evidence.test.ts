import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatMoney,
  validateEvidence,
  parseMoney,
  parseValue,
  presentMoney,
  readMoney,
  readValue,
} from "./index.js";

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
  vendor_name: {
    value: "MERIDIAN OFFICE SUPPLIES LLC",
    quote: "MERIDIAN OFFICE SUPPLIES LLC",
    reason: null,
  },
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
    const result = validateEvidence(invoice, type, field);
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
    const result = validateEvidence(invoice + "\nAmount: $3,525.00", field.type, {
      ...field,
      reason: null,
    });
    assert.equal(result.value, null, field.value);
    assert.equal(
      result.gapCode,
      field.value === "2025-10" ? "invalid_value" : "value_not_in_evidence",
      field.value,
    );
  }
});

test("a clipped quote is not found in the source", () => {
  const result = validateEvidence(invoice, "money", {
    value: "$5,230.29",
    quote: "Total Due: $5,230",
    reason: null,
  });
  assert.equal(result.value, null);
  assert.equal(result.gapCode, "evidence_not_found");
});

test("stores money as integer cents and dates as ISO", () => {
  const money = validateEvidence(invoice, "money", invoiceFields.total_amount);
  assert.equal(money.value, "523029");
  assert.equal(money.quote, "Total Due: $5,230.29");
  const english = validateEvidence("The term ends March 1, 2025.", "date", {
    value: "March 1, 2025",
    quote: "The term ends March 1, 2025.",
    reason: null,
  });
  assert.equal(english.value, "2025-03-01");
  const fromIso = validateEvidence("The term ends March 1, 2025.", "date", {
    value: "2025-03-01",
    quote: "The term ends March 1, 2025.",
    reason: null,
  });
  assert.equal(fromIso.value, "2025-03-01");
});

const lease = `2. TERM. The initial term of this Lease shall be twenty-four (24)
months, commencing on March 1, 2025 and ending on February 28, 2027,
unless terminated earlier in accordance with this Agreement.`;

test("a wrapped quote matches and a case-changed quote does not", () => {
  const quote = "twenty-four (24) months, commencing on March 1, 2025";
  const result = validateEvidence(lease, "date", { value: "March 1, 2025", quote, reason: null });
  assert.equal(result.gapCode, null);
  assert.equal(result.value, "2025-03-01");
  assert.equal(result.quote, quote);
  const cased = validateEvidence(lease, "date", {
    value: "March 1, 2025",
    quote: quote.toUpperCase(),
    reason: null,
  });
  assert.equal(cased.value, null);
  assert.equal(cased.gapCode, "evidence_not_found");
});

test("a title-cased vendor stores the document's spelling", () => {
  const result = validateEvidence("MERIDIAN OFFICE SUPPLIES LLC", "string", {
    value: "Meridian Office Supplies Llc",
    quote: "MERIDIAN OFFICE SUPPLIES LLC",
    reason: null,
  });
  assert.equal(result.gapCode, null);
  assert.equal(result.value, "MERIDIAN OFFICE SUPPLIES LLC");
});

test("stores a whole-dollar amount, a count and a percent", () => {
  const money = validateEvidence("Average asking rent reached $1,985 per month", "money", {
    value: "$1,985",
    quote: "Average asking rent reached $1,985 per month",
    reason: null,
  });
  assert.equal(money.value, "198500");
  const count = validateEvidence(lease, "number", {
    value: "24",
    quote: "twenty-four (24) months",
    reason: null,
  });
  assert.equal(count.value, "24");
  const parenthesized = validateEvidence(lease, "number", {
    value: "(24)",
    quote: "twenty-four (24) months",
    reason: null,
  });
  assert.equal(parenthesized.value, "24");
  const percent = validateEvidence(
    "The overall vacancy rate declined to 4.2%, down from 4.9%.",
    "percent",
    {
      value: "4.2%",
      quote: "The overall vacancy rate declined to 4.2%, down from 4.9%.",
      reason: null,
    },
  );
  assert.equal(percent.value, "4.2");
  const bare = validateEvidence(
    "The overall vacancy rate declined to 4.2%, down from 4.9%.",
    "percent",
    {
      value: "4.2",
      quote: "vacancy rate declined to 4.2%",
      reason: null,
    },
  );
  assert.equal(bare.value, "4.2");
});

test("a clipped percent does not verify", () => {
  const result = validateEvidence("The overall vacancy rate declined to 4.2%.", "percent", {
    value: "4",
    quote: "vacancy rate declined to 4.2%",
    reason: null,
  });
  assert.equal(result.value, null);
  assert.equal(result.gapCode, "value_not_in_evidence");
});

test("money matching is exact to every decimal and uses no floating point", () => {
  const quote = "Total Due: $5,230.29";
  for (const value of ["5230.3", "5230.290", "5230.28"]) {
    const result = validateEvidence(invoice, "money", { value, quote, reason: null });
    assert.equal(result.value, null, value);
    assert.equal(
      result.gapCode,
      value === "5230.290" ? "invalid_value" : "value_not_in_evidence",
      value,
    );
  }
  const printed = validateEvidence(invoice, "money", { value: "$5,230.29", quote, reason: null });
  assert.equal(printed.value, "523029");
});

test("money evidence rejects signs, currency words and unclear context", () => {
  const cases = [
    ["Total (EUR): 5,230.29", "5,230.29"],
    ["Rs. 50.00", "50.00"],
    ["eur 50.00", "50.00"],
    ["5,230.29 euros", "5,230.29"],
    ["50.00 Cr", "50.00"],
    ["5,230.29 (EUR)", "5,230.29"],
    ["- $50.00", "$50.00"],
    ["C$50.00", "50.00"],
    ["Credit: -$50.00", "$50.00"],
    ["Fee: + $50.00", "$50.00"],
    ["Credit: ($50.00)", "$50.00"],
    ["Credit: - €50.00", "€50.00"],
    ["50.00-", "50.00"],
    ["50.00 yen", "50.00"],
    ["50.00 pounds", "50.00"],
    ["Total (EUR):\n5,230.29", "5,230.29"],
  ];
  for (const [text, amount] of cases) {
    for (const quote of [text, amount]) {
      const result = validateEvidence(text, "money", { value: amount, quote, reason: null });
      assert.equal(result.value, null, `${JSON.stringify(text)} quoted as ${quote}`);
    }
  }
  for (const garbage of [
    "50.00 pounds",
    "$$50",
    "5,23.00",
    "50.123",
    "XYZ 50.00",
    "$50.00 EUR",
    "abc",
  ]) {
    assert.equal(parseMoney(garbage), undefined, garbage);
  }
});

test("money evidence accepts a currency symbol or ISO code next to the amount", () => {
  for (const [text, value, cents, currency] of [
    ["Total: JPY 5,230.29", "JPY 5,230.29", "523029", "JPY"],
    ["Total: €5,230.29", "€5,230.29", "523029", "EUR"],
    ["Total: EUR 5,230.29", "EUR 5,230.29", "523029", "EUR"],
    ["Total: 5,230.29 EUR", "5,230.29 EUR", "523029", "EUR"],
    ["Total: 5,230.29 €", "5,230.29 €", "523029", "EUR"],
    ["Fee: £50.00", "£50.00", "5000", "GBP"],
    ["Fee: ₹1,200", "₹1,200", "120000", "INR"],
    ["Fee: ¥500", "¥500", "50000", "JPY"],
    ["Fee: 50.00 CHF", "50.00 CHF", "5000", "CHF"],
    ["Fee: USD 50.00", "USD 50.00", "5000", "USD"],
    ["Fee: 50.00", "50.00", "5000", "USD"],
  ]) {
    const result = validateEvidence(text, "money", { value, quote: text, reason: null });
    assert.deepEqual([result.value, result.currency], [cents, currency], text);
  }
  assert.equal(
    validateEvidence("Total: JPY 5,230.29", "money", {
      value: "5,230.29",
      quote: "Total: JPY 5,230.29",
      reason: null,
    }).value,
    null,
    "a bare value means USD, so it does not match a JPY amount",
  );
});

test("money evidence accepts bare and dollar-prefixed amounts in allowed passages", () => {
  for (const [text, quote] of [
    ["$50.00", "$50.00"],
    ["50.00", "50.00"],
    ["Fee: $50.00", "Fee: $50.00"],
    ["Fee: 50.00", "Fee: 50.00"],
    ["Credit: - $50.00. Fee: $50.00.", "$50.00"],
    ["Total Due:\n$50.00", "Total Due: $50.00"],
    ["Total Due:\n$50.00", "$50.00"],
  ]) {
    assert.equal(
      validateEvidence(text, "money", { value: "50.00", quote, reason: null }).value,
      "5000",
      text,
    );
  }
});

test("currency words elsewhere in the document do not gap a valid amount", () => {
  const text = `123 Oak Dr
All amounts in USD
Payment is denominated in euros.
Total Due: $5,230.29`;
  const result = validateEvidence(text, "money", {
    value: "$5,230.29",
    quote: "Total Due: $5,230.29",
    reason: null,
  });
  assert.equal(result.value, "523029");
});

test("money amounts may have 0, 1 or 2 decimals", () => {
  assert.equal(parseMoney("$1212.2"), "121220");
  assert.equal(parseMoney("$123"), "12300");
  assert.equal(parseMoney("$1,985"), "198500");
  assert.equal(parseMoney("$5,230.29"), "523029");
  assert.equal(
    validateEvidence("Total: $1212.2", "money", {
      value: "$1212.2",
      quote: "Total: $1212.2",
      reason: null,
    }).value,
    "121220",
  );
  assert.equal(
    validateEvidence("Total: $123", "money", {
      value: "$123",
      quote: "Total: $123",
      reason: null,
    }).value,
    "12300",
  );
});

test("cents format as decimals and round-trip through the parser", () => {
  assert.equal(formatMoney("523029"), "5230.29");
  assert.equal(formatMoney("198500"), "1985.00");
  assert.equal(parseMoney(formatMoney("523029")), "523029");
  assert.equal(parseMoney(formatMoney("198500")), "198500");
  assert.equal(parseMoney("6126.45"), "612645");
  assert.equal(formatMoney("612645"), "6126.45");
  for (const legacy of ["", "$50.00", "invalid", "-9999", "1985.00", "5000 JPY"])
    assert.equal(formatMoney(legacy), legacy);
});

test("presented money keeps its currency through the parser", () => {
  assert.equal(presentMoney("523029", "USD"), "$5,230.29");
  assert.equal(presentMoney("523029", null), "$5,230.29");
  assert.equal(presentMoney("50000", "JPY"), "¥500.00");
  assert.equal(presentMoney("120000", "INR"), "₹1,200.00");
  assert.equal(presentMoney("5000", "CHF"), "CHF 50.00");
  assert.equal(presentMoney("not-cents", "EUR"), "not-cents");
  for (const [cents, currency] of [
    ["523029", "USD"],
    ["523029", "JPY"],
    ["5000", "EUR"],
    ["5000", "CHF"],
  ] as const) {
    assert.deepEqual(readMoney(presentMoney(cents, currency)), { value: cents, currency });
  }
});

test("provider omissions become gaps with the model reason when available", () => {
  assert.deepEqual(validateEvidence(invoice, "string", undefined), {
    value: null,
    currency: null,
    quote: null,
    gapCode: "missing_from_response",
    gapReason: "Provider omitted this field.",
  });
  assert.deepEqual(
    validateEvidence(invoice, "string", {
      value: " ",
      quote: null,
      reason: "Vendor block was unreadable.",
    }),
    {
      value: null,
      currency: null,
      quote: null,
      gapCode: "not_found",
      gapReason: "Vendor block was unreadable.",
    },
  );
  assert.deepEqual(
    validateEvidence(invoice, "money", {
      value: "$5,230.29",
      quote: "   ",
      reason: null,
    }),
    {
      value: null,
      currency: null,
      quote: null,
      gapCode: "evidence_missing",
      gapReason: "No source passage supplied.",
    },
  );
});

test("normalization matches curly quotes and unicode dashes in the PDF", () => {
  const source = `Invoice Number: INV-2025-0847
Total Due: \u201c$5,230.29\u201d`;
  const result = validateEvidence(source, "money", {
    value: "$5,230.29",
    quote: '"$5,230.29"',
    reason: null,
  });
  assert.equal(result.gapCode, null);
  assert.equal(result.value, "523029");
});

test("written numbers and impossible dates stay gaps", () => {
  const quote = "twenty-four months";
  assert.equal(parseValue("number", "twenty-four (24)"), undefined);
  assert.equal(parseValue("date", "2025-02-30"), undefined);
  assert.deepEqual(
    validateEvidence(quote, "number", { value: "twenty-four", quote, reason: null }),
    {
      value: null,
      currency: null,
      quote: null,
      gapCode: "invalid_value",
      gapReason: "Typed value could not be parsed.",
    },
  );
});

test("a value wrapped in its printed wording keeps the one typed value inside it", () => {
  const quote = "twenty-four (24) months";
  const wrapped = validateEvidence(lease, "number", {
    value: "twenty-four (24)",
    quote,
    reason: null,
  });
  assert.equal(wrapped.gapCode, null);
  assert.equal(wrapped.value, "24");
  assert.equal(wrapped.quote, quote);

  const percent = validateEvidence("Vacancy declined to 4.2 percent.", "percent", {
    value: "4.2 percent",
    quote: "declined to 4.2 percent",
    reason: null,
  });
  assert.equal(percent.value, "4.2");

  // Two different figures are ambiguous, and a figure the quote does not print is unsupported.
  const range = "a term of 12 to 24 months";
  const ambiguous = validateEvidence(range, "number", {
    value: "12 to 24",
    quote: range,
    reason: null,
  });
  assert.equal(ambiguous.gapCode, "invalid_value");
  const unsupported = validateEvidence(lease, "number", {
    value: "thirty-six (36)",
    quote,
    reason: null,
  });
  assert.equal(unsupported.gapCode, "value_not_in_evidence");
});

test("a quote in the document cannot support a different value", () => {
  const result = validateEvidence(invoice, "money", {
    value: "$5,230.28",
    quote: invoiceFields.total_amount.quote,
    reason: null,
  });
  assert.equal(result.gapCode, "value_not_in_evidence");
  assert.equal(result.value, null);
});

test("readValue returns the currency for money and null for other types", () => {
  assert.deepEqual(readValue("money", "JPY 5,230.29"), { value: "523029", currency: "JPY" });
  assert.deepEqual(readValue("money", "$50"), { value: "5000", currency: "USD" });
  assert.deepEqual(readValue("date", "March 1, 2025"), { value: "2025-03-01", currency: null });
  assert.equal(readValue("money", "50.00 pounds"), undefined);
  const date = validateEvidence("Issue Date: 2025-09-14", "date", {
    value: "2025-09-14",
    quote: "Issue Date: 2025-09-14",
    reason: null,
  });
  assert.equal(date.currency, null);
  assert.equal(
    validateEvidence("Total Due: $5,230.29", "money", {
      value: "$5,230.29",
      quote: "Total Due: $5,230.29",
      reason: null,
    }).currency,
    "USD",
  );
});
