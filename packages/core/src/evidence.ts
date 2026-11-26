export function normalize(text: string) {
  return normalizeWhitespace(text, false);
}

function normalizeWhitespace(text: string, keepLineBreaks: boolean) {
  return text.replace(/[‘-‛]/gu, "'").replace(/[“-‟]/gu, '"').replace(/[‐-―−]/gu, "-")
    .replace(/\p{White_Space}+/gu, spaces => keepLineBreaks && /[\r\n\f]/.test(spaces) ? "\n" : " ").trim();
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

function* boundedMatches(text: string, phrase: string, ignoreCase: boolean) {
  if (!phrase) return;
  const pattern = new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), ignoreCase ? "igu" : "gu");
  for (const match of text.matchAll(pattern)) {
    const end = match.index + match[0].length;
    if (!blocked(text, match.index - 1, match.index) && !blocked(text, end, end - 1)) yield match;
  }
}

export function findBounded(text: string, phrase: string, ignoreCase: boolean) {
  for (const match of boundedMatches(text, phrase, ignoreCase)) return match[0];
  return undefined;
}

export function parseMoney(text: string) {
  const match = text.trim().match(/^\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/);
  if (!match) return undefined;
  const cents = BigInt(match[1].replaceAll(",", "")) * 100n + BigInt((match[2] ?? "").padEnd(2, "0"));
  return cents.toString();
}

export function formatMoney(cents: string) {
  if (!/^\d+$/.test(cents)) return cents;
  const amount = BigInt(cents);
  const dollars = amount / 100n;
  const remainder = amount % 100n;
  return `${dollars}.${remainder.toString().padStart(2, "0")}`;
}

// A money token is an optional "$", digits with optional thousands commas, and up to two decimals.
function moneyTokens(text: string) {
  return text.matchAll(/\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?/g);
}

function hasOtherCurrency(text: string) {
  if (/[A-Za-z]\$/.test(text)) return true;
  const rest = text.replace(/\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?/g, " ");
  if (/[$\p{Sc}]/u.test(rest)) return true;
  return /\b(?:eur|euros?|usd|gbp|inr|cad|rs|cr|dr)\b/i.test(rest);
}

function signedAt(text: string, start: number, end: number) {
  const prev = text.slice(0, start).trimEnd().at(-1);
  const next = text.slice(end).trimStart()[0];
  return prev === "-" || prev === "+" || prev === "(" || next === "-" || next === ")";
}

function quoteSupportsMoney(text: string, quote: string, expected: string) {
  if (hasOtherCurrency(quote) || hasOtherCurrency(text)) return false;
  const source = normalize(text);
  for (const match of boundedMatches(source, quote, false)) {
    const from = match.index;
    const slice = source.slice(from, from + quote.length);
    for (const token of moneyTokens(slice)) {
      const start = from + token.index;
      const end = start + token[0].length;
      if (blocked(source, start - 1, start) || blocked(source, end, end - 1)) continue;
      if (signedAt(source, start, end)) continue;
      if (parseMoney(token[0]) === expected) return true;
    }
  }
  return false;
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
) {
  for (let start = 0; start < quote.length; start++) {
    if (blocked(quote, start - 1, start)) continue;
    for (let end = start + 1; end <= quote.length && end <= start + 32; end++) {
      if (blocked(quote, end, end - 1)) continue;
      if (parse(quote.slice(start, end)) === expected) return true;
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
    const supported = type === "money" ? quoteSupportsMoney(text, quote, expected) : containsTypedValue(quote, parse, expected);
    if (!supported) return gap("value_not_in_evidence", "Value absent from its passage.");
    return { value: expected, quote, gapCode: null, gapReason: null };
  }
  const value = findBounded(quote, normalize(field.value), true);
  if (!value) return gap("value_not_in_evidence", "Value absent from its passage.");
  return { value, quote, gapCode: null, gapReason: null };
}
