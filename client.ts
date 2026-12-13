/**
 * Threadhawk's API as the tools, the chip and the page's bridge call it: a
 * bearer token, every answer parsed with Zod, redirects never followed (a
 * sign-in page must not look like an answer). The reading tools throw one
 * sentence (`apiGet`, which prifly returns to the session as a tool error);
 * everything else gets outcomes as data (`read`, `postAct`, `problemOf`). The
 * token is only ever put in a request header, and is scrubbed out of any text
 * a failure carries.
 */

import type { z } from "zod";
import type { Target } from "./credentials";
import { ApiActed, ApiProblem, ApiProducts, ApiQueue, ApiThread } from "./schemas";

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

/** An HTTP answer; status 0 is no answer at all (`why` says what failed). */
export type Answer = { status: number; body: unknown; why: string };

export function scrub(text: string, target: Target): string {
  return target.token === null || target.token === "" ? text : text.split(target.token).join("…");
}

/** A read that takes longer than this is a server that drops packets: say so, do not hang. */
export const READ_MS = 8_000;
/** The one write may wait on the server (a draft check); longer, so a slow answer is not a lost one. */
export const WRITE_MS = 30_000;

/** One request to `/api/v1/<path>`. Never throws. `timeoutMs` is for tests. */
export async function call(
  target: Target,
  method: "GET" | "POST",
  path: string,
  json?: unknown,
  timeoutMs: number = method === "GET" ? READ_MS : WRITE_MS,
): Promise<Answer> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (target.token !== null) headers["authorization"] = `Bearer ${target.token}`;
  const init: RequestInit = {
    method,
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  };
  if (json !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(json);
  }
  let res: Response;
  try {
    res = await fetch(`${target.baseUrl}/api/v1/${path}`, init);
  } catch (caught) {
    const why = caught instanceof Error ? caught.message : String(caught);
    return { status: 0, body: undefined, why: scrub(why, target) };
  }
  const body: unknown = await res.json().catch(() => undefined);
  return { status: res.status, body, why: "" };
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

function badAnswer(what: string, error: z.ZodError): string {
  const first = error.issues[0];
  const where = first === undefined ? "" : ` (${first.path.join(".") || "root"}: ${first.message})`;
  return `Threadhawk ${what}: unexpected answer${where}.`;
}

const ok = (status: number): boolean => status >= 200 && status <= 299;

export async function apiGet<T>(target: Target, path: string, schema: z.ZodType<T>): Promise<T> {
  const what = path.split("?")[0] ?? path;
  const answer = await call(target, "GET", path);
  if (answer.status === 0) {
    throw new Error(`Threadhawk ${what}: could not reach ${target.baseUrl} (${answer.why}).`);
  }
  if (!ok(answer.status)) throw new Error(refusal(target, what, answer.status, answer.body));
  if (answer.body === undefined) {
    throw new Error(`Threadhawk ${what}: the answer was not JSON (HTTP ${answer.status}).`);
  }
  const parsed = schema.safeParse(answer.body);
  if (!parsed.success) throw new Error(badAnswer(what, parsed.error));
  return parsed.data;
}

export type ProblemKind =
  | "unreachable"
  | "notSetUp"
  | "token"
  | "off"
  | "tooOld"
  | "notFound"
  | "refused"
  | "server";
export type Problem = { kind: ProblemKind; message: string; status: number };

export const OLD_SERVER =
  "This Threadhawk cannot save yet: the server only reads. The reading tools still work; saving, approving, skipping and marking posted need the next deploy of Threadhawk.";

const MISSING = /^no (match|product|thread) /;
const API_OFF = /^the API is off/;

/** A failed answer (not 2xx, or none) as a problem the callers can word. */
export function problemOf(target: Target, answer: Answer): Problem {
  const { status } = answer;
  const said = ApiProblem.safeParse(answer.body);
  const message = said.success ? said.data.message : `the server answered ${status}`;
  const make = (kind: ProblemKind, text = message): Problem => ({ kind, message: text, status });
  if (status === 0) return make("unreachable", `could not reach ${target.baseUrl} (${answer.why})`);
  // A proxy's page or a redirect to a sign-in is not Threadhawk's own sentence.
  if (!said.success && status < 500) return make("tooOld", OLD_SERVER);
  if (status === 401) return make("token");
  if (status === 503 && API_OFF.test(message)) return make("off");
  if (status === 404 || status === 405) {
    return MISSING.test(message) ? make("notFound") : make("tooOld", OLD_SERVER);
  }
  return status >= 500 ? make("server") : make("refused");
}

/** A problem as one sentence for a session. */
export function sayProblem(p: Problem): string {
  switch (p.kind) {
    case "unreachable":
      return `Threadhawk cannot be reached: ${p.message}.`;
    case "token":
      return `Threadhawk refused the API token (${p.message}): check it in Settings → Extensions → Threadhawk.`;
    case "off":
      return "Threadhawk's API is off: the server has no API token set.";
    default:
      return /[.!?]$/.test(p.message) ? p.message : `${p.message}.`;
  }
}

export type Read<T> = { ok: true; data: T } | { ok: false; problem: Problem };

/** A GET as data: the parsed answer or the problem. */
export async function read<T>(
  target: Target,
  path: string,
  schema: z.ZodType<T>,
): Promise<Read<T>> {
  const answer = await call(target, "GET", path);
  if (!ok(answer.status)) return { ok: false, problem: problemOf(target, answer) };
  const parsed = schema.safeParse(answer.body);
  if (parsed.success) return { ok: true, data: parsed.data };
  const message = badAnswer(path.split("?")[0] ?? path, parsed.error);
  return { ok: false, problem: { kind: "server", message, status: answer.status } };
}

/** What a session saves about a thread; `audience: null` clears it, a key left out keeps it. */
export type EvaluationIn = {
  relevance?: number;
  asks?: string;
  fit?: string;
  angle?: string;
  promoPolicy?: "allowed" | "disclosed" | "forbidden" | "unknown";
  audience?: string | null;
  model: string;
};

export type ActBody = {
  matchId: number;
  action: "save" | "approve" | "skip" | "posted" | "reopen";
  draft?: string;
  postedUrl?: string;
  postedElsewhere?: boolean;
  skipReason?: string;
  evaluation?: EvaluationIn;
};

/** A 400 to a request with the newer fields: an older Threadhawk that checks its input and does not know them. */
export const refusesNewFields = (r: ActResult): boolean =>
  !r.ok && r.problem.kind === "refused" && r.problem.status === 400;

export type ActResult =
  | { ok: true; acted: ApiActed }
  // `unknown`: no answer came, so the write may or may not have happened.
  | { ok: false; problem: Problem; unknown: boolean };

export async function postAct(target: Target, body: ActBody): Promise<ActResult> {
  const answer = await call(target, "POST", "act", body);
  if (ok(answer.status)) {
    const parsed = ApiActed.safeParse(answer.body);
    if (parsed.success) return { ok: true, acted: parsed.data };
    const message = "Threadhawk act: unexpected answer.";
    return {
      ok: false,
      problem: { kind: "server", message, status: answer.status },
      unknown: true,
    };
  }
  const problem = problemOf(target, answer);
  // No answer, or a gateway's 5xx that is not Threadhawk's own sentence: the write may have been done.
  const gateway = answer.status >= 500 && !ApiProblem.safeParse(answer.body).success;
  return { ok: false, problem, unknown: answer.status === 0 || gateway };
}

export const getProducts = (t: Target) => apiGet(t, "products", ApiProducts);
export const getQueue = (t: Target, q: QueueQuery) => apiGet(t, queuePath(q), ApiQueue);
export const getThread = (t: Target, id: number) => apiGet(t, `thread/${id}`, ApiThread);
