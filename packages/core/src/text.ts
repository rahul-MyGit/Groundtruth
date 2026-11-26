// Text matching shared by evidence checks and carry-over: quotes are compared after
// normalization, and a match only counts when it starts and ends on a token boundary.

export function normalize(text: string) {
  return text
    .replace(/[‘-‛]/gu, "'")
    .replace(/[“-‟]/gu, '"')
    .replace(/[‐-―−]/gu, "-")
    .replace(/\p{White_Space}+/gu, " ")
    .trim();
}

export function findBounded(text: string, phrase: string, ignoreCase: boolean) {
  for (const match of boundedMatches(text, phrase, ignoreCase)) return match[0];
  return undefined;
}

export function* boundedMatches(text: string, phrase: string, ignoreCase: boolean) {
  if (!phrase) return;
  const pattern = new RegExp(escapeRegExp(phrase), ignoreCase ? "igu" : "gu");
  for (const match of text.matchAll(pattern)) {
    const end = match.index + match[0].length;
    const startsOnBoundary = !continuesToken(text, match.index - 1, match.index);
    const endsOnBoundary = !continuesToken(text, end, end - 1);
    if (startsOnBoundary && endsOnBoundary) yield match;
  }
}

// True when the character just outside a match (at `outside`) continues the token at the match
// edge (at `inside`), e.g. the "9" in "$5,230.29" past a quoted "$5,230.2".
export function continuesToken(text: string, outside: number, inside: number) {
  const ch = text[outside];
  if (ch === undefined) return false;
  if (isLetterOrDigit(ch)) return true;
  if ((ch === "." || ch === ",") && isDigit(text[outside + 1])) return true;
  if (ch === "-") {
    const edge = text[inside];
    const beyond = text[outside + (outside > inside ? 1 : -1)];
    return isLetterOrDigit(edge) || isLetterOrDigit(beyond);
  }
  return false;
}

export function isLetter(ch: string | undefined) {
  return !!ch && /\p{L}/u.test(ch);
}

export function isCurrencyMark(ch: string | undefined) {
  return !!ch && /\p{Sc}/u.test(ch);
}

function isDigit(ch: string | undefined) {
  return !!ch && /\p{N}/u.test(ch);
}

function isLetterOrDigit(ch: string | undefined) {
  return !!ch && /[\p{L}\p{N}]/u.test(ch);
}

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
