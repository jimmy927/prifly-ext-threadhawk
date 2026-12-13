/**
 * What the page's `api/<path>` calls reach (the module's `panel` export). prifly
 * passes only JSON through and turns a thrown error into HTTP 500 `{error}`, so
 * outcomes are returned as data and only a module that is not running throws.
 *
 *   bundle[?have=<version>]  the page's code, or whether a newer one is ready
 *   orders?epoch=&after=     the session's orders for this page (memory only)
 *   screen (POST)            what the page shows now
 *   get (POST {path})        a GET of Threadhawk's API, on the allowlist
 *   act (POST {body})        the one write
 *   unsaved/load (GET), unsaved/save (POST)   text the person typed and has not saved
 *
 * The token is added here and goes nowhere else: not to the page, not into a log.
 */

import type { PanelRequest } from "@prifly/extension-api";
import { type ActBody, call } from "./client";
import type { Hawk } from "./hawk";
import { cursorOf, parseScreen } from "./orders";
import { allowedGet } from "./paths";
import { REPLY_LIMIT, REVIEW_ACTIONS } from "./schemas";

export type Bridged = { status: number; body: unknown };

const refused = (message: string, status = 400): Bridged => ({
  status,
  body: { ok: false, message },
});

/** A body that is the dashboard's act, with nothing else in it. */
export function actBodyOf(raw: unknown): ActBody | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const allowed = new Set(["matchId", "action", "draft", "postedUrl", "postedElsewhere"]);
  if (Object.keys(r).some((key) => !allowed.has(key))) return null;
  const action = REVIEW_ACTIONS.find((each) => each === r["action"]);
  const id = r["matchId"];
  if (action === undefined || typeof id !== "number" || !Number.isInteger(id) || id <= 0)
    return null;
  const body: ActBody = { matchId: id, action };
  if (r["draft"] !== undefined) {
    if (typeof r["draft"] !== "string" || r["draft"].length > REPLY_LIMIT) return null;
    body.draft = r["draft"];
  }
  if (r["postedUrl"] !== undefined) {
    if (typeof r["postedUrl"] !== "string") return null;
    body.postedUrl = r["postedUrl"];
  }
  if (r["postedElsewhere"] !== undefined) {
    if (typeof r["postedElsewhere"] !== "boolean") return null;
    body.postedElsewhere = r["postedElsewhere"];
  }
  return body;
}

async function bridge(
  hawk: Hawk,
  method: "GET" | "POST",
  path: string,
  json?: unknown,
): Promise<Bridged> {
  const found = await hawk.target();
  if ("refusal" in found)
    return refused("no API token is set (Settings → Extensions → Threadhawk)", 401);
  const answer = await call(found.target, method, path, json);
  return { status: answer.status, body: answer.body ?? null };
}

const bodyOf = (request: PanelRequest): Record<string, unknown> =>
  typeof request.body === "object" && request.body !== null
    ? (request.body as Record<string, unknown>)
    : {};

type Unsaved = { matchId?: unknown; text?: unknown; seen?: unknown; n?: unknown };

async function unsavedRoute(hawk: Hawk, session: string, step: string, body: Unsaved) {
  try {
    if (session === "") throw new Error("the page was not given a session");
    if (step === "load") return { ok: true, entries: await hawk.unsaved.load(session) };
    const { matchId, text, seen, n } = body;
    const kept =
      text === null ? null : { text: String(text), seen: typeof seen === "string" ? seen : null };
    if (typeof matchId !== "number" || !Number.isInteger(matchId) || matchId <= 0)
      throw new Error("no card");
    if (typeof n !== "number" || !Number.isFinite(n)) throw new Error("no order number");
    if (kept !== null && typeof text !== "string") throw new Error("the text is not text");
    await hawk.unsaved.save(session, matchId, kept, n);
    return { ok: true };
  } catch (caught) {
    // Never the text: only why it was not kept.
    return { ok: false, reason: caught instanceof Error ? caught.message : "not kept" };
  }
}

export async function route(hawk: Hawk, request: PanelRequest): Promise<unknown> {
  if (hawk.api === null) throw new Error("The Threadhawk extension is not running.");
  const session = request.sessionId ?? request.query["session"] ?? "";
  const body = bodyOf(request);
  switch (request.path) {
    case "bundle": {
      const have = request.query["have"];
      return have === undefined ? await hawk.bundle.load() : await hawk.bundle.check(have);
    }
    case "orders":
      return hawk.orders.poll(session, cursorOf(request.query));
    case "screen": {
      const screen = parseScreen(body);
      if (screen === null || session === "") return { ok: false };
      hawk.orders.setScreen(session, screen);
      hawk.screenMoved(session, screen.matchId);
      return { ok: true };
    }
    case "get": {
      const path = allowedGet(body["path"]);
      if (path === null) return refused("the page may not read that path");
      return await bridge(hawk, "GET", path);
    }
    case "act": {
      const act = actBodyOf(body["body"]);
      if (act === null) return refused("that is not an action Threadhawk takes");
      const answer = await bridge(hawk, "POST", "act", act);
      if (act.action === "save" && answer.status === 200) hawk.savedInPage(session, act.matchId);
      hawk.chip.soon();
      return answer;
    }
    case "unsaved/load":
    case "unsaved/save":
      return await unsavedRoute(hawk, session, request.path.slice("unsaved/".length), body);
    default:
      throw new Error(`Threadhawk has no route ${request.path}`);
  }
}
