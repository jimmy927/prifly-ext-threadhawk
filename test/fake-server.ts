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
  venuePolicy: string;
  skipReason: string | null;
  relevance: number | null;
  asks: string | null;
  fit: string | null;
  angle: string | null;
  promoPolicy: string | null;
  audience: string | null;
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
  /** Plays a Threadhawk with /act but from before evaluations: 400 to a request with the new fields. */
  refusesNew: boolean;
  /** Plays one that takes the request, ignores the new fields and answers without `evaluation`. */
  ignoresNew: boolean;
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
    refusesNew: false,
    ignoresNew: false,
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
      audiences: [
        { key: "devs", name: "Indie devs", description: "Make games", status: "active" },
        { key: "founders", name: "Founders", description: "Run studios" },
      ],
    });
  }
  return problem("not found", 404);
}

type EvalIn = {
  relevance?: number;
  asks?: string;
  fit?: string;
  angle?: string;
  promoPolicy?: string;
  audience?: string | null;
  model?: string;
};
type ActIn = {
  matchId: number;
  action: string;
  draft?: string;
  postedUrl?: string;
  skipReason?: string;
  evaluation?: EvalIn;
};

const FLAG = "names Live Conquest without saying the author made it";
const AUDIENCES = ["devs", "founders"];
const WAITING = ["draft", "judge"];

/** The refusal the contract names for an evaluation, before anything is changed. */
function refuseEvaluation(card: Card, e: EvalIn, action: string): Response | null {
  if (e.audience !== undefined && e.audience !== null && !AUDIENCES.includes(e.audience)) {
    return problem(`no audience "${e.audience}": the keys are ${AUDIENCES.join(", ")}.`, 422);
  }
  if (
    card.venuePolicy === "forbidden" &&
    e.promoPolicy !== undefined &&
    e.promoPolicy !== "forbidden"
  ) {
    return problem("this venue forbids promotion: its policy cannot be loosened.", 422);
  }
  const need = ["asks", "fit", "angle"].filter(
    (k) => (e[k as "asks"] ?? card[k]) === undefined || (e[k as "asks"] ?? card[k]) === null,
  );
  if (action === "save" && WAITING.includes(card.status) && need.length > 0) {
    return problem(`a thread that goes to review needs ${need.join(", ")}.`, 422);
  }
  return null;
}

function applyEvaluation(card: Card, e: EvalIn, action: string): void {
  const set = card as Record<string, unknown>;
  for (const k of ["relevance", "asks", "fit", "angle", "promoPolicy", "audience"] as const) {
    if (e[k] !== undefined) set[k] = e[k];
  }
  card["evaluatedBy"] = "session";
  card["evaluatedModel"] = e.model ?? null;
  if (action === "save" && WAITING.includes(card.status)) card.status = "review";
}

/** Applies one action to a card, all or nothing; a Response only for a refusal. */
function apply(card: Card, b: ActIn, state: Fake): Response | null {
  const e = state.ignoresNew ? undefined : b.evaluation;
  if (e !== undefined) {
    const refused = refuseEvaluation(card, e, b.action);
    if (refused !== null) return refused;
  }
  const done = applyAction(card, b);
  if (done !== null) return done;
  if (e !== undefined) applyEvaluation(card, e, b.action);
  if (b.action === "skip" && !state.ignoresNew) card.skipReason = b.skipReason ?? null;
  return null;
}

function applyAction(card: Card, b: ActIn): Response | null {
  switch (b.action) {
    case "save":
      if (b.draft !== undefined) {
        // The server trims the text it stores.
        card.draft = b.draft.trim();
        card.draftOrigin = "edited";
        card.draftFlag = b.draft.includes("FLAG") ? FLAG : null;
      }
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
  if (state.refusesNew && (b.evaluation !== undefined || b.skipReason !== undefined)) {
    return problem("unknown field in the request", 400);
  }
  const card = state.cards.get(b.matchId);
  if (card === undefined) return problem(`no match ${b.matchId}`, 404);
  const refused = apply(card, b, state);
  if (refused !== null) return refused;
  const draft =
    card.draft === null
      ? null
      : { body: card.draft, flag: card.draftFlag, origin: "edited", at: NOW };
  const out: Record<string, unknown> = { matchId: b.matchId, status: card.status, draft };
  if (!state.ignoresNew && !state.refusesNew) {
    out["evaluation"] = {
      relevance: card.relevance,
      asks: card.asks,
      fit: card.fit,
      angle: card.angle,
      promoPolicy: card.promoPolicy ?? card.venuePolicy,
      audience: card.audience,
      by: card["evaluatedBy"] ?? "threadhawk",
      model: card["evaluatedModel"] ?? null,
      at: NOW,
    };
  }
  return json(out);
}
