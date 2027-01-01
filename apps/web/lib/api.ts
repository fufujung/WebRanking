import "server-only";

const API_URL = process.env.API_URL ?? "http://127.0.0.1:4000";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

/**
 * For data every visitor sees the same (public lists, boards, brackets): kept this many seconds, so a crowd
 * opening a page during a stream costs the server one read instead of one per visitor. Never for anything
 * tied to who is looking (wallets, their own picks) or for admin pages, which must always be fresh.
 */
export const PUBLIC = { revalidate: 10 } as const;

type ApiInit = RequestInit & { json?: unknown; revalidate?: number };

/**
 * A read waits at most this long. When the API is stuck or restarting, a page then shows its error
 * quickly instead of hanging, and stuck page renders don't pile up on the server. Writes (uploads)
 * are not cut short.
 */
export const READ_TIMEOUT_MS = 15_000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ApiError(504, "The API did not answer in time")), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** The logged-in helper, if any. Outside a request (no cookies to read) there is none. */
async function helperId(): Promise<string | null> {
  try {
    const { staffIdForApi } = await import("./auth");
    return await staffIdForApi();
  } catch {
    return null;
  }
}

/** Calls the backend with the server-side API key. Never import this from client components. */
export async function api<T>(path: string, init: ApiInit = {}): Promise<T> {
  const { json, headers, revalidate, ...rest } = init;
  const read = !rest.method || rest.method.toUpperCase() === "GET";
  // A helper's writes go out under their name, so the API keeps them out of Bank's parts and logs them.
  const staffId = read ? null : await helperId();
  const request = fetch(`${API_URL}/api/v1${path}`, {
    ...(revalidate ? { next: { revalidate } } : { cache: "no-store" as const }),
    ...rest,
    headers: {
      "X-API-Key": process.env.API_KEY ?? "",
      ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(staffId ? { "X-Staff-Id": staffId } : {}),
      ...headers,
    },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  // Raced rather than given an AbortSignal: a fetch with a signal is not shared between the parts of
  // one page that ask for the same thing, which would double the reads.
  const res = read ? await withTimeout(request, READ_TIMEOUT_MS) : await request;
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error ?? `Request failed (${res.status})`, body.details);
  return body as T;
}

/** Like api(), but returns null on 404 so pages can render notFound(). */
export async function apiOrNull<T>(path: string, init: ApiInit = {}): Promise<T | null> {
  try {
    return await api<T>(path, init);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

export function qs(params: Record<string, string | number | undefined | null>) {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") s.set(k, String(v));
  const str = s.toString();
  return str ? `?${str}` : "";
}

export { API_URL };
