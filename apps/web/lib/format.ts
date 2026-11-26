export function statusLabel(status: string) {
  if (status === "queued") return "Waiting";
  if (status === "extracting") return "Working";
  if (status === "extracted") return "Extracted";
  if (status === "failed") return "Failed";
  return status;
}

export function versionHeadline(version: number, status: string, errorMessage?: string | null) {
  if (status === "queued") return `v${version} is waiting`;
  if (status === "extracting") return `v${version} is working`;
  if (status === "failed") return `v${version} failed${errorMessage ? `: ${errorMessage}` : ""}`;
  return `v${version} extracted`;
}

export function formatReviewDate(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
  return date.toLocaleDateString("en-GB", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function correctionHint(type: string) {
  if (type === "money")
    return {
      placeholder: "e.g. $5,230.29 or JPY 5,230.29",
      help: "A symbol or ISO code sets the currency. An amount with neither is USD.",
    };
  if (type === "date")
    return {
      placeholder: "YYYY-MM-DD or March 15, 2026",
      help: "Use an ISO date or Month D, YYYY.",
    };
  if (type === "percent")
    return { placeholder: "e.g. 5 or 5.2%", help: "Enter a percentage, with or without %." };
  if (type === "number") return { placeholder: "e.g. 12", help: "Enter a whole number." };
  return { placeholder: "", help: "" };
}
