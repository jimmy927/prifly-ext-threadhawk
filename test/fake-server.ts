/**
 * A fake Threadhawk: the routes of its `/api/v1` over a few cards in memory,
 * installed as `fetch`. Records every request (to assert what was sent, and
 * that the token is in no answer), and can play an older server, a dead one,
 * or fail a chosen request.
 */

import { json, restoreFetch } from "./fake-api";

export const TOKEN = "th_test_token_0123456789abcdef";
export const BASE = "https://threadhawk.test";
const NOW = Date.UTC(2026, 11, 11);
const DAY = 86_400_000;

export type Card = Record<string, unknown> & {
  matchId: number;
  threadId: number;
  status: string;
  draft: string | null;
  draftOrigin: string | null;
  draftFlag: string | null;
  postedUrl: string | null;
};

export function makeCard(over: Record<string, unknown> = {}): Card {
  return {
    matchId: 41,
    source: "pipeline",
    threadId: 7,
    status: "review",
    relevance: 8,
    audience: "indie devs",
    asks: "Which RTS has good multiplayer?",
    fit: "Live Conquest is a multiplayer RTS.",
    angle: "Share the ranked mode.",
    promoPolicy: null,
    venuePolicy: "disclosed",
    url: "https://reddit.com/r/rts/abc",
    linkUrl: null,
    title: "Looking for an RTS",
    venue: "r/rts",
    fetchStatus: "ok",
    threadPostedAt: NOW - 3 * DAY,
    lastActivityAt: NOW - DAY,
    replyCount: 12,
    replyableUntil: NOW + 4 * DAY,
    closedReason: null,
    skipReason: null,
    judgedAt: NOW,
    reviewedAt: null,
    postedAt: null,
    postedUrl: null,
    postedWhere: null,
    draft: "Try Live Conquest (I work on it).",
    draftOrigin: "llm",
    draftAt: NOW,
    draftStaleAt: null,
    draftRewritten: false,
    draftFlag: null,
    priority: { score: 7.25, fit: 1, fresh: 1, ageDays: 1, live: 1, policy: 1 },
    outcomes: [],
    ...over,
  } as Card;
}

export type Seen = { method: string; path: string; authorization: string | null; body: unknown };

export type Intercept = (seen: Seen) => Response | "drop" | undefined;

export type Fake = {
  cards: Map<number, Card>;
  /** Cards of a second active product, `otherthing`, listed only when there are some. */
  other: Card[];
  seen: Seen[];
  /** What was POSTed to /act. */
  acts: () => Seen[];
  /** Plays a Threadhawk that only reads (no /match, /product, /page, /act, no counts). */
  old: boolean;
  down: boolean;
  intercept: Intercept | null;
  /** The page bundle served at /page. */
  page: { version: string; js: string; css: string };
  /** The whole text of every request and answer, to search for the token. */
  everything: string[];
};

const VENUES = [{ id: "reddit-rts", name: "r/rts", source: "pipeline", n: 1 }];

export function fakeServer(cards: Card[] = [makeCard()]): Fake {
  const state: Fake = {
    cards: new Map(cards.map((c) => [c.matchId, c])),
    other: [],
    seen: [],
    acts: () => state.seen.filter((s) => s.method === "POST" && s.path === "act"),
    old: false,
    down: false,
    intercept: null,
    page: { version: "v1", js: "window.ThreadhawkPage={mount(){return{unmount(){}}}}", css: "" },
    everything: [],
  };
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const path = url.pathname.replace("/api/v1/", "") + url.search;
    let body: unknown;
    if (typeof init?.body === "string") body = JSON.parse(init.body);
    const seen: Seen = {
      method: init?.method ?? "GET",
      path,
      authorization: headers.get("authorization"),
      body,
    };
    state.seen.push(seen);
    state.everything.push(JSON.stringify(seen));
    if (state.down) throw new TypeError("fetch failed: connection refused");
    const hooked = state.intercept?.(seen);
    if (hooked === "drop") throw new TypeError("fetch failed: socket closed");
    const res = hooked ?? answer(state, seen);
    state.everything.push(await res.clone().text());
    return res;
  }) as typeof fetch;
  return state;
}

export { restoreFetch };

const problem = (message: string, status: number): Response => json({ ok: false, message }, status);

function counts(state: Fake): { status: string; n: number }[] {
  const by = new Map<string, number>();
  for (const c of state.cards.values()) by.set(c.status, (by.get(c.status) ?? 0) + 1);
  return [...by].map(([status, n]) => ({ status, n }));
}

function answer(state: Fake, seen: Seen): Response {
  if (seen.authorization !== `Bearer ${TOKEN}`) return problem("wrong token", 401);
  const [route = "", query = ""] = seen.path.split("?");
  const params = new URLSearchParams(query);
  if (seen.method === "POST") return act(state, seen.body, route);
  if (route === "products") {
    const row = { id: "liveconquest", name: "Live Conquest", url: "https://lc", status: "active" };
    const withCounts = params.get("counts") === "1" && !state.old;
    const second = { id: "otherthing", name: "Other Thing", url: "https://ot", status: "active" };
    const rows = [withCounts ? { ...row, counts: counts(state) } : row];
    if (state.other.length > 0) rows.push(second);
    return json({ products: rows });
  }
  if (route === "queue") {
    const status = params.get("status") ?? "review";
    const own = params.get("product") === "otherthing" ? state.other : [...state.cards.values()];
    const cs = own.filter((c) => c.status === status);
    return json({
      product: params.get("product"),
      status,
      sort: "priority",
      venue: null,
      cards: cs,
      venues: VENUES,
      truncated: false,
    });
  }
  const thread = /^thread\/(\d+)$/.exec(route);
  if (thread !== null) {
    const id = Number(thread[1]);
    return json({
      threadId: id,
      fetchStatus: "ok",
      fetchReason: null,
      bodyMd: `Body of thread ${id}`,
    });
  }
  if (state.old) return problem("not found", 404);
  return newRoutes(state, route);
}

function newRoutes(state: Fake, route: string): Response {
  const match = /^match\/(\d+)$/.exec(route);
  if (match !== null) {
    const card =
      state.cards.get(Number(match[1])) ?? state.other.find((c) => c.matchId === Number(match[1]));
    return card === undefined ? problem(`no match ${match[1]}`, 404) : json({ card });
  }
  if (route === "page") return json(state.page);
  if (route === "product/liveconquest") {
    return json({
      id: "liveconquest",
      name: "Live Conquest",
      url: "https://lc",
      description: "A browser RTS.",
      does: [{ id: 1, title: "Ranked mode", body: "Ladder with seasons." }],
      doesNot: [{ id: 2, title: "Mobile app", body: "No native app." }],
      disclosure: "I work on it.",
      audiences: [{ key: "devs", name: "Indie devs", description: "Make games" }],
    });
  }
  return problem("not found", 404);
}

type ActIn = { matchId: number; action: string; draft?: string; postedUrl?: string };

const FLAG = "names Live Conquest without saying the author made it";

/** Applies one action to a card; a Response only for a refusal. */
function apply(card: Card, b: ActIn): Response | null {
  switch (b.action) {
    case "save":
      card.draft = b.draft ?? null;
      card.draftOrigin = "edited";
      card.draftFlag = (b.draft ?? "").includes("FLAG") ? FLAG : null;
      return null;
    case "approve":
      card.status = "approved";
      card.draft ??= "Written by Gemini";
      return null;
    case "skip":
      card.status = "skipped";
      return null;
    case "posted":
      if ((b.postedUrl ?? "").includes("bad")) {
        return problem(
          "That address is not on this thread's site: paste the reply's own link.",
          422,
        );
      }
      card.status = "posted";
      card.postedUrl = b.postedUrl ?? null;
      return null;
    default:
      card.status = "review";
      return null;
  }
}

function act(state: Fake, body: unknown, route: string): Response {
  if (route !== "act") return problem("not found", 404);
  if (state.old) return problem("this route only reads: use GET", 405);
  const b = body as ActIn;
  const card = state.cards.get(b.matchId);
  if (card === undefined) return problem(`no match ${b.matchId}`, 404);
  const refused = apply(card, b);
  if (refused !== null) return refused;
  const draft =
    card.draft === null
      ? null
      : { body: card.draft, flag: card.draftFlag, origin: "edited", at: NOW };
  return json({ matchId: b.matchId, status: card.status, draft });
}
