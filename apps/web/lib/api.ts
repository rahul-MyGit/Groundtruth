type Schema<T> = { parse(value: unknown): T };

export function documentPath(id: string, version?: number) {
  return `/documents/${encodeURIComponent(id)}${version === undefined ? "" : `?version=${version}`}`;
}

async function readJson(response: Response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function errorMessage(payload: unknown, fallback: string) {
  if (payload && typeof payload === "object" && "error" in payload) {
    const error = (payload as { error?: { message?: unknown } }).error;
    if (error && typeof error.message === "string" && error.message.trim()) return error.message;
  }
  return fallback;
}

export async function readApi<T>(
  url: string | URL,
  schema: Schema<T>,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(url, { cache: "no-store", signal });
  const payload = await readJson(response);
  if (!response.ok) throw new ApiError(response.status, "Could not load the latest document data.");
  return schema.parse(payload);
}

export async function sendApi(path: string, body: FormData | object) {
  const multipart = body instanceof FormData;
  const response = await fetch(`/api${path}`, {
    method: "POST",
    headers: multipart ? undefined : { "Content-Type": "application/json" },
    body: multipart ? body : JSON.stringify(body),
  });
  const payload = await readJson(response);
  if (!response.ok) throw new ApiError(response.status, errorMessage(payload, "Request failed."));
  return payload;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function isActive(status: string) {
  return status === "queued" || status === "extracting";
}
