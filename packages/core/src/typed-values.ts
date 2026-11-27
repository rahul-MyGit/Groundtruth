import { readMoney } from "./money.js";
import { continuesToken, normalize } from "./text.js";

// Canonical stored forms: dates as YYYY-MM-DD, counts as digits, percents without "%" or
// trailing zeros ("4.20%" -> "4.2"), and money as cents (see money.ts). Strings are kept as-is.

type Parser = (text: string) => string | undefined;

const longestTypedValue = 32;

export const typedParsers: Record<string, Parser> = {
  money: text => readMoney(text)?.value,
  date: parseDate,
  number: parseNumber,
  percent: parsePercent,
};

// A typed value plus its currency code. Only money has a currency; every other type gets null.
export function readValue(type: string, text: string) {
  const value = normalize(text);
  if (!value) return undefined;
  if (type === "money") return readMoney(value);
  const parse = typedParsers[type];
  const parsed = parse ? parse(value) : value;
  return parsed === undefined ? undefined : { value: parsed, currency: null };
}

export function parseValue(type: string, text: string) {
  return readValue(type, text)?.value;
}

// True when some token-bounded span of `quote` parses to `expected`.
export function containsTypedValue(quote: string, parse: Parser, expected: string) {
  for (const value of typedValuesIn(quote, parse)) if (value === expected) return true;
  return false;
}

// The one typed value printed inside `text`, such as "24" in "twenty-four (24)". Undefined when
// there is none or more than one, so a range or a second figure is never picked by guesswork.
export function soleTypedValue(text: string, parse: Parser) {
  const values = new Set(typedValuesIn(text, parse));
  return values.size === 1 ? [...values][0] : undefined;
}

// Every value that a token-bounded span of `text` parses to.
function* typedValuesIn(text: string, parse: Parser) {
  for (let start = 0; start < text.length; start++) {
    if (continuesToken(text, start - 1, start)) continue;
    const lastEnd = Math.min(text.length, start + longestTypedValue);
    for (let end = start + 1; end <= lastEnd; end++) {
      if (continuesToken(text, end, end - 1)) continue;
      const value = parse(text.slice(start, end));
      if (value !== undefined) yield value;
    }
  }
}

const monthNumbers: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
};

// Accepts "2025-03-01" or "March 1, 2025".
function parseDate(text: string) {
  const iso = text.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return isoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const written = text.trim().match(/^([A-Za-z]+) (\d{1,2}), (\d{4})$/);
  if (!written) return undefined;
  const month = monthNumbers[written[1].toLowerCase()];
  return month ? isoDate(Number(written[3]), month, Number(written[2])) : undefined;
}

// Rejects impossible dates such as 2025-02-30.
function isoDate(year: number, month: number, day: number) {
  const date = new Date(Date.UTC(year, month - 1, day));
  const isRealDate =
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  if (!isRealDate) return undefined;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

// Accepts "24" or "(24)".
function parseNumber(text: string) {
  const match = text.trim().match(/^\((\d+)\)$/) ?? text.trim().match(/^(\d+)$/);
  return match ? match[1] : undefined;
}

// Accepts "4", "4.2" or "4.2%", but not a dangling "4.".
function parsePercent(text: string) {
  const match = text.trim().match(/^(\d+)\.?(\d*)%?$/);
  if (!match || (match[2] === "" && text.trim().endsWith("."))) return undefined;
  const fraction = match[2].replace(/0+$/, "");
  return fraction ? `${match[1]}.${fraction}` : match[1];
}
