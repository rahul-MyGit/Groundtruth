import { findBounded, normalize } from "./evidence.js";

type Observation = { value: string | null; currency?: string | null; quote: string | null };

export function compareField(previous: Observation | undefined, current: Observation, normalizedText: string) {
  if (!previous) return { status: "new", reason: "no_baseline" } as const;
  if (previous.value === null && current.value === null) return { status: "changed", reason: "gap_on_either_side" } as const;
  if (previous.value === null) return { status: "changed", reason: "now_found" } as const;
  if (current.value === null) return { status: "changed", reason: "now_missing" } as const;
  if (normalize(previous.value) !== normalize(current.value) || (previous.currency ?? null) !== (current.currency ?? null)) return { status: "changed", reason: "value_changed" } as const;
  if (!previous.quote || !findBounded(normalizedText, normalize(previous.quote), false)) {
    return { status: "changed", reason: "evidence_changed" } as const;
  }
  return { status: "unchanged", reason: "evidence_and_value_unchanged" } as const;
}
