type Schema<T> = { parse(value: unknown): T };

export function documentPath(id: string, version?: number) {
  return `/documents/${encodeURIComponent(id)}${version === undefined ? "" : `?version=${version}`}`;
}

export async function readApi<T>(url: string | URL, schema: Schema<T>, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { cache: "no-store", signal });
  if (!response.ok) throw new ApiError(response.status, "Could not load the latest document data.");
  return schema.parse(await response.json());
}

export async function sendApi(path: string, body: FormData | object) {
  const multipart = body instanceof FormData;
  const response = await fetch(`/api${path}`, {
    method: "POST",
    headers: multipart ? undefined : { "Content-Type": "application/json" },
    body: multipart ? body : JSON.stringify(body),
  });
  const payload = await response.json();
  if (!response.ok) throw new ApiError(response.status, payload.error?.message ?? "Request failed.");
  return payload as unknown;
}

export class ApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export function isActive(status: string) {
  return status === "queued" || status === "extracting";
}
