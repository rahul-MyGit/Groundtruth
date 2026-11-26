export function normalize(text: string) {
  return text.replace(/[‘-‛]/gu, "'").replace(/[“-‟]/gu, '"').replace(/[‐-―−]/gu, "-")
    .replace(/\p{White_Space}+/gu, " ").trim();
}

const gap = (gapCode: string, gapReason: string) => ({ value: null, quote: null, gapCode, gapReason });

function isLetterOrDigit(ch: string | undefined) {
  return !!ch && /[\p{L}\p{N}]/u.test(ch);
}

function isDigit(ch: string | undefined) {
  return !!ch && /\p{N}/u.test(ch);
}

function blocked(text: string, outside: number, inside: number) {
  const ch = text[outside];
  if (ch === undefined) return false;
  if (isLetterOrDigit(ch)) return true;
  const neighbor = text[inside];
  const far = text[outside + (outside > inside ? 1 : -1)];
  if ((ch === "." || ch === ",") && isDigit(text[outside + 1])) return true;
  if (ch === "-" && (isLetterOrDigit(neighbor) || isLetterOrDigit(far))) return true;
  return false;
}

export function findBounded(haystack: string, needle: string, ignoreCase: boolean, accept?: (start: number) => boolean) {
  if (!needle) return undefined;
  const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), ignoreCase ? "igu" : "gu");
  let match;
  while ((match = pattern.exec(haystack))) {
    const start = match.index;
    const end = start + match[0].length;
    if (!blocked(haystack, start - 1, start) && !blocked(haystack, end, end - 1) && (!accept || accept(start))) return match[0];
    if (match[0].length === 0) pattern.lastIndex += 1;
  }
  return undefined;
}

export function parseMoney(text: string) {
  const match = text.trim().match(/^\$?(\d{1,3}(?:,\d{3})*|\d+)(?:\.(\d{2}))?$/);
  if (!match) return undefined;
  const cents = BigInt(match[1].replaceAll(",", "")) * 100n + BigInt(match[2] ?? "00");
  return cents.toString();
}

export function formatMoney(cents: string) {
  if (!/^\d+$/.test(cents)) return cents;
  const amount = BigInt(cents);
  const dollars = amount / 100n;
  const remainder = amount % 100n;
  return `${dollars}.${remainder.toString().padStart(2, "0")}`;
}

const currencyCodes = new Set(Intl.supportedValuesOf("currency"));

function hasPlainMoneyContext(text: string, start: number, end: number) {
  // Only a bare number or a number beginning with $ can be the amount.
  // Check the surrounding source too, since a shorter quote could drop a sign or currency.
  const before = text.slice(Math.max(0, start - 5), start).trimEnd();
  const after = text.slice(end, end + 5).trimStart();
  if (/[-+(\p{Sc}]$/u.test(before) || /^[-+)\p{Sc}]/u.test(after)) return false;
  const prefix = before.match(/(?:^|[^\p{L}])([A-Z]{3})$/u)?.[1];
  const suffix = after.match(/^([A-Z]{2,3})(?!\p{L})/u)?.[1];
  return !currencyCodes.has(prefix ?? "") && !currencyCodes.has(suffix ?? "") && suffix !== "CR" && suffix !== "DR";
}

const months: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

function parseDate(text: string) {
  const iso = text.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return calendar(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const english = text.trim().match(/^([A-Za-z]+) (\d{1,2}), (\d{4})$/);
  if (!english) return undefined;
  const month = months[english[1].toLowerCase()];
  return month ? calendar(Number(english[3]), month, Number(english[2])) : undefined;
}

function calendar(year: number, month: number, day: number) {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function parseNumber(text: string) {
  const match = text.trim().match(/^\((\d+)\)$/) ?? text.trim().match(/^(\d+)$/);
  return match ? match[1] : undefined;
}

function parsePercent(text: string) {
  const match = text.trim().match(/^(\d+)\.?(\d*)%?$/);
  if (!match || (match[2] === "" && text.trim().endsWith("."))) return undefined;
  const frac = match[2].replace(/0+$/, "");
  return frac ? `${match[1]}.${frac}` : match[1];
}

const parsers: Record<string, (text: string) => string | undefined> = {
  money: parseMoney, date: parseDate, number: parseNumber, percent: parsePercent,
};

function containsTypedValue(
  quote: string,
  parse: (text: string) => string | undefined,
  expected: string,
  accept?: (start: number, end: number) => boolean,
) {
  for (let start = 0; start < quote.length; start++) {
    if (blocked(quote, start - 1, start)) continue;
    for (let end = start + 1; end <= quote.length && end <= start + 32; end++) {
      if (blocked(quote, end, end - 1)) continue;
      if (parse(quote.slice(start, end)) === expected && (!accept || accept(start, end))) return true;
    }
  }
  return false;
}

export function parseValue(type: string, text: string) {
  const value = normalize(text);
  if (!value) return undefined;
  return parsers[type] ? parsers[type](value) : value;
}

export function ground(text: string, type: string, field?: { value: string | null; quote: string | null; reason: string | null }) {
  if (!field) return gap("missing_from_response", "Provider omitted this field.");
  if (!field.value?.trim()) return gap("not_found", field.reason?.trim() || "No value found.");
  const quote = normalize(field.quote ?? "");
  if (!quote) return gap("evidence_missing", "No source passage supplied.");
  const source = normalize(text);
  if (!findBounded(source, quote, false)) return gap("evidence_not_found", "Passage absent from this version.");
  const parse = parsers[type];
  if (parse) {
    const expected = parseValue(type, field.value);
    if (!expected) return gap("invalid_value", "Typed value could not be parsed.");
    const supported = parse === parseMoney
      ? findBounded(source, quote, false, offset => containsTypedValue(quote, parse, expected,
        (start, end) => hasPlainMoneyContext(source, offset + start, offset + end)))
      : containsTypedValue(quote, parse, expected);
    if (!supported) return gap("value_not_in_evidence", "Value absent from its passage.");
    return { value: expected, quote, gapCode: null, gapReason: null };
  }
  const value = findBounded(quote, normalize(field.value), true);
  if (!value) return gap("value_not_in_evidence", "Value absent from its passage.");
  return { value, quote, gapCode: null, gapReason: null };
}
