function normalize(text: string) {
  return text.replace(/[‘-‛]/gu, "'").replace(/[“-‟]/gu, '"').replace(/[‐-―−]/gu, "-")
    .replace(/\p{White_Space}+/gu, " ").trim();
}

const gap = (gapCode: string, gapReason: string) => ({ value: null, quote: null, gapCode, gapReason });

export function ground(text: string, type: string, field?: { value: string | null; quote: string | null; reason: string | null }) {
  if (!field) return gap("missing_from_response", "Provider omitted this field.");
  if (!field.value?.trim()) return gap("not_found", field.reason?.trim() || "No value found.");
  const quote = normalize(field.quote ?? "");
  if (!quote) return gap("evidence_missing", "No source passage supplied.");
  if (!normalize(text).includes(quote)) return gap("evidence_not_found", "Passage absent from this version.");
  if (type !== "string") return gap("invalid_value", "Typed value verification is unavailable.");
  const literal = normalize(field.value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = quote.match(new RegExp(`(?<![\\p{L}\\p{N}])${literal}(?![\\p{L}\\p{N}])`, "iu"));
  if (!match) return gap("value_not_in_evidence", "Value absent from its passage.");
  return { value: match[0], quote, gapCode: null, gapReason: null };
}
