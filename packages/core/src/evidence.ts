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

// A money amount: digits with optional thousands commas and 0-2 decimals,
// with an optional currency symbol or 3-letter ISO code right before or after it.
const isoCurrencyCodes = new Set(Intl.supportedValuesOf("currency"));
const currencyMark = String.raw`[$€£¥₹]|(?<![A-Za-z])(?:${[...isoCurrencyCodes].join("|")})(?![A-Za-z])`;
const moneyToken = String.raw`(?:(${currencyMark}) ?)?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(?: ?(${currencyMark}))?`;

const currencyForSymbol: Record<string, string> = { "$": "USD", "€": "EUR", "£": "GBP", "¥": "JPY", "₹": "INR" };

function currencyCode(mark: string | undefined) {
  if (mark === undefined) return "USD";
  const code = currencyForSymbol[mark] ?? mark;
  return isoCurrencyCodes.has(code) ? code : undefined;
}

// Money is stored as integer cents (x100). USD is plain cents ("523029");
// any other currency keeps its code after the cents ("523029 JPY").
export function parseMoney(text: string) {
  const match = text.trim().match(new RegExp(`^(?:${moneyToken})$`));
  if (!match) return undefined;
  const [, before, whole, decimals, after] = match;
  const currency = currencyCode(before ?? after);
  if (!currency || (before && after && currencyCode(after) !== currency)) return undefined;
  const cents = (BigInt(whole.replaceAll(",", "")) * 100n + BigInt((decimals ?? "").padEnd(2, "0"))).toString();
  return currency === "USD" ? cents : `${cents} ${currency}`;
}

// "523029" -> "5230.29", "523029 JPY" -> "JPY 5230.29". Anything else is returned unchanged.
export function formatMoney(value: string) {
  const match = value.match(/^(\d+)(?: ([A-Z]{3}))?$/);
  if (!match || (match[2] && !isoCurrencyCodes.has(match[2]))) return value;
  const amount = BigInt(match[1]);
  const plain = `${amount / 100n}.${(amount % 100n).toString().padStart(2, "0")}`;
  return match[2] ? `${match[2]} ${plain}` : plain;
}

function moneyTokens(text: string) {
  return text.matchAll(new RegExp(moneyToken, "g"));
}

function isLetter(ch: string | undefined) {
  return !!ch && /\p{L}/u.test(ch);
}

function signedAt(text: string, start: number, end: number) {
  const prev = text.slice(0, start).trimEnd().at(-1);
  const next = text.slice(end).trimStart()[0];
  return prev === "-" || prev === "+" || prev === "(" || next === "-" || next === ")";
}

function skipSpacesLeft(text: string, index: number) {
  while (index >= 0 && /\s/.test(text[index])) index--;
  return index;
}

function skipSpacesRight(text: string, index: number) {
  while (index < text.length && /\s/.test(text[index])) index++;
  return index;
}

function isCurrencyMark(ch: string | undefined) {
  return !!ch && /\p{Sc}/u.test(ch);
}

// Fail if a letter or extra currency symbol is attached to the amount, or a sign sits next to it.
// A label ending in ":" is allowed; a parenthetical immediately before that colon is not.
// A word next to a bare amount (no symbol or code) is rejected, so "50.00 pounds" fails closed,
// while "$1,985 per month" still matches.
function badNeighbour(text: string, start: number, end: number, hasCurrency: boolean) {
  const leftAttached = text[start - 1];
  const rightAttached = text[end];
  if (isLetter(leftAttached) || isCurrencyMark(leftAttached)) return true;
  if (isLetter(rightAttached) || isCurrencyMark(rightAttached)) return true;

  const left = skipSpacesLeft(text, start - 1);
  if (left >= 0) {
    const ch = text[left];
    if (ch === "-" || ch === "+" || ch === "(" || isCurrencyMark(ch)) return true;
    if (ch === "." && left > 0 && isLetter(text[left - 1])) return true;
    if (isLetter(ch) && !hasCurrency) return true;
    if (ch === ":") {
      const beforeColon = skipSpacesLeft(text, left - 1);
      if (beforeColon >= 0 && text[beforeColon] === ")") {
        const open = text.lastIndexOf("(", beforeColon);
        if (open >= 0 && /\p{L}/u.test(text.slice(open, beforeColon + 1))) return true;
      }
    }
  }

  const right = skipSpacesRight(text, end);
  if (right < text.length) {
    const ch = text[right];
    if (ch === "-" || ch === "+" || ch === "(" || isCurrencyMark(ch)) return true;
    if (isLetter(ch) && !hasCurrency) return true;
  }
  return false;
}

function quoteSupportsMoney(source: string, quote: string, expected: string) {
  for (const match of boundedMatches(source, quote, false)) {
    const from = match.index;
    const slice = source.slice(from, from + quote.length);
    for (const token of moneyTokens(slice)) {
      const start = from + token.index;
      const end = start + token[0].length;
      if (blocked(source, start - 1, start) || blocked(source, end, end - 1)) continue;
      const hasCurrency = token[1] !== undefined || token[4] !== undefined;
      if (signedAt(source, start, end) || badNeighbour(source, start, end, hasCurrency)) continue;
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
    const supported = type === "money" ? quoteSupportsMoney(source, quote, expected) : containsTypedValue(quote, parse, expected);
    if (!supported) return gap("value_not_in_evidence", "Value absent from its passage.");
    return { value: expected, quote, gapCode: null, gapReason: null };
  }
  const value = findBounded(quote, normalize(field.value), true);
  if (!value) return gap("value_not_in_evidence", "Value absent from its passage.");
  return { value, quote, gapCode: null, gapReason: null };
}
