import { boundedMatches, continuesToken, isCurrencyMark, isLetter } from "./text.js";

// Money is stored as integer cents (x100) plus an ISO currency code:
// "JPY 5,230.29" -> { value: "523029", currency: "JPY" }. An amount without a mark is USD.

export interface Money {
  value: string;
  currency: string;
}

const isoCurrencyCodes = new Set(Intl.supportedValuesOf("currency"));
const currencyForSymbol: Record<string, string> = {
  $: "USD",
  "€": "EUR",
  "£": "GBP",
  "¥": "JPY",
  "₹": "INR",
};
const symbolForCurrency = Object.fromEntries(
  Object.entries(currencyForSymbol).map(([symbol, code]) => [code, symbol]),
);

// Digits with optional thousands commas and 0-2 decimals, with an optional currency symbol or
// 3-letter ISO code right before or after.
const isoCode = String.raw`(?<![A-Za-z])(?:${[...isoCurrencyCodes].join("|")})(?![A-Za-z])`;
const currencyMark = String.raw`[$€£¥₹]|${isoCode}`;
const amount = String.raw`(?<whole>\d{1,3}(?:,\d{3})+|\d+)(?:\.(?<decimals>\d{1,2}))?`;
const moneyToken = String.raw`(?:(?<before>${currencyMark}) ?)?${amount}(?: ?(?<after>${currencyMark}))?`;

export function readMoney(text: string): Money | undefined {
  const match = text.trim().match(new RegExp(`^(?:${moneyToken})$`));
  if (!match?.groups) return undefined;
  const { before, whole, decimals, after } = match.groups;
  const currency = currencyCode(before ?? after);
  const hasConflictingMarks = before && after && currencyCode(after) !== currency;
  if (!currency || hasConflictingMarks) return undefined;
  const cents = BigInt(whole.replaceAll(",", "")) * 100n + BigInt((decimals ?? "").padEnd(2, "0"));
  return { value: cents.toString(), currency };
}

export function parseMoney(text: string) {
  return readMoney(text)?.value;
}

// "523029" -> "5230.29". Anything else is returned unchanged.
export function formatMoney(cents: string) {
  if (!/^\d+$/.test(cents)) return cents;
  const total = BigInt(cents);
  return `${total / 100n}.${(total % 100n).toString().padStart(2, "0")}`;
}

// Shows a stored amount in a form readMoney accepts again: a known symbol when there is one
// ("$5,230.29"), otherwise the ISO code in front ("CHF 5,230.29").
export function presentMoney(cents: string, currency: string | null) {
  if (!/^\d+$/.test(cents)) return cents;
  const [whole, fraction] = formatMoney(cents).split(".");
  const grouped = `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${fraction}`;
  const code = currency ?? "USD";
  const symbol = symbolForCurrency[code];
  return symbol ? `${symbol}${grouped}` : `${code} ${grouped}`;
}

// True when `quote` occurs in `source` and contains a clearly printed amount equal to `expected`.
export function quoteSupportsMoney(source: string, quote: string, expected: Money) {
  for (const match of boundedMatches(source, quote, false)) {
    const quoted = source.slice(match.index, match.index + quote.length);
    for (const token of quoted.matchAll(new RegExp(moneyToken, "g"))) {
      const start = match.index + token.index;
      const end = start + token[0].length;
      if (!isCleanAmount(source, start, end, token.groups)) continue;
      const found = readMoney(token[0]);
      if (found?.value === expected.value && found.currency === expected.currency) return true;
    }
  }
  return false;
}

function currencyCode(mark: string | undefined) {
  if (mark === undefined) return "USD";
  const code = currencyForSymbol[mark] ?? mark;
  return isoCurrencyCodes.has(code) ? code : undefined;
}

function isCleanAmount(
  source: string,
  start: number,
  end: number,
  groups: Record<string, string | undefined> | undefined,
) {
  if (continuesToken(source, start - 1, start) || continuesToken(source, end, end - 1))
    return false;
  const hasCurrency = groups?.before !== undefined || groups?.after !== undefined;
  return (
    !hasSignNearby(source, start, end) && !hasConfusingNeighbour(source, start, end, hasCurrency)
  );
}

function hasSignNearby(text: string, start: number, end: number) {
  const previous = text.slice(0, start).trimEnd().at(-1);
  const next = text.slice(end).trimStart()[0];
  return previous === "-" || previous === "+" || previous === "(" || next === "-" || next === ")";
}

// Rejects an amount whose surroundings change its meaning: a letter or currency mark glued to it,
// a sign, bracket or extra mark beside it, or a word beside a bare amount (so "50.00 pounds" fails
// while "$1,985 per month" passes). A label ending in ":" is fine unless a parenthetical sits
// right before that colon.
function hasConfusingNeighbour(text: string, start: number, end: number, hasCurrency: boolean) {
  if (isGlued(text[start - 1]) || isGlued(text[end])) return true;
  const left = skipSpacesLeft(text, start - 1);
  if (left >= 0 && leftNeighbourConfuses(text, left, hasCurrency)) return true;
  const right = skipSpacesRight(text, end);
  return right < text.length && sideNeighbourConfuses(text[right], hasCurrency);
}

function leftNeighbourConfuses(text: string, left: number, hasCurrency: boolean) {
  const ch = text[left];
  if (sideNeighbourConfuses(ch, hasCurrency)) return true;
  if (ch === "." && left > 0 && isLetter(text[left - 1])) return true;
  return ch === ":" && hasParentheticalBefore(text, left);
}

function sideNeighbourConfuses(ch: string, hasCurrency: boolean) {
  const isSignOrMark = ch === "-" || ch === "+" || ch === "(" || isCurrencyMark(ch);
  return isSignOrMark || (isLetter(ch) && !hasCurrency);
}

function hasParentheticalBefore(text: string, colon: number) {
  const close = skipSpacesLeft(text, colon - 1);
  if (close < 0 || text[close] !== ")") return false;
  const open = text.lastIndexOf("(", close);
  return open >= 0 && /\p{L}/u.test(text.slice(open, close + 1));
}

function isGlued(ch: string | undefined) {
  return isLetter(ch) || isCurrencyMark(ch);
}

function skipSpacesLeft(text: string, index: number) {
  while (index >= 0 && /\s/.test(text[index])) index--;
  return index;
}

function skipSpacesRight(text: string, index: number) {
  while (index < text.length && /\s/.test(text[index])) index++;
  return index;
}
