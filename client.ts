/**
 * Threadhawk's read-only API as the tools call it: GET only, a bearer token,
 * every answer parsed with Zod. A refusal or an answer that does not parse
 * throws one sentence, which prifly returns to the session as a tool error.
 */

import type { z } from "zod";
import type { Target } from "./credentials";
import { ApiProblem, ApiProducts, ApiQueue, ApiThread } from "./schemas";

export type QueueQuery = {
  product: string;
  status: string;
  sort: string;
  venue: string | null;
};

export function queuePath(q: QueueQuery): string {
  const params = new URLSearchParams({ product: q.product, status: q.status, sort: q.sort });
  if (q.venue !== null) params.set("venue", q.venue);
  return `queue?${params}`;
}

/** The sentence for a non-2xx answer. */
function refusal(target: Target, what: string, status: number, body: unknown): string {
  const problem = ApiProblem.safeParse(body);
  const said = problem.success ? `: ${problem.data.message}` : "";
  if (status === 401) {
    const fix =
      target.token === null
        ? "enter the API token in Settings → Extensions → Threadhawk"
        : "check the API token in Settings → Extensions → Threadhawk, and that this Threadhawk serves /api/v1 (a dashboard without the API also answers 401)";
    return `Threadhawk ${what}: not authorised (HTTP 401${said}); ${fix}.`;
  }
  if (status === 404) return `Threadhawk ${what}: not found (HTTP 404${said}).`;
  return `Threadhawk ${what}: HTTP ${status}${said || " with no message"}.`;
}

export async function apiGet<T>(target: Target, path: string, schema: z.ZodType<T>): Promise<T> {
  const what = path.split("?")[0] ?? path;
  const url = `${target.baseUrl}/api/v1/${path}`;
  const headers: Record<string, string> = { accept: "application/json" };
  if (target.token !== null) headers["authorization"] = `Bearer ${target.token}`;
  let res: Response;
  try {
    res = await fetch(url, { headers, redirect: "manual" });
  } catch (caught) {
    const why = caught instanceof Error ? caught.message : String(caught);
    throw new Error(`Threadhawk ${what}: could not reach ${target.baseUrl} (${why}).`);
  }
  const body: unknown = await res.json().catch(() => undefined);
  if (!res.ok) throw new Error(refusal(target, what, res.status, body));
  if (body === undefined) {
    throw new Error(`Threadhawk ${what}: the answer was not JSON (HTTP ${res.status}).`);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const where =
      first === undefined ? "" : ` (${first.path.join(".") || "root"}: ${first.message})`;
    throw new Error(`Threadhawk ${what}: unexpected answer${where}.`);
  }
  return parsed.data;
}

export const getProducts = (t: Target) => apiGet(t, "products", ApiProducts);
export const getQueue = (t: Target, q: QueueQuery) => apiGet(t, queuePath(q), ApiQueue);
export const getThread = (t: Target, id: number) => apiGet(t, `thread/${id}`, ApiThread);
