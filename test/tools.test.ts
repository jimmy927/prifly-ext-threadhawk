import { afterEach, describe, expect, test } from "bun:test";
import { NOT_SET_UP } from "../credentials";
import { formatCard } from "../format";
import { QueueCard } from "../schemas";
import { fakeApi, json, restoreFetch, stubFetch } from "./fake-api";

afterEach(restoreFetch);

const TOKEN = "th_test_token_0123456789";
const NOW = Date.UTC(2026, 11, 11);
const DAY = 86_400_000;

function card(over: Record<string, unknown> = {}): Record<string, unknown> {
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
  };
}

const queue = (cards: Record<string, unknown>[]) => ({
  product: "liveconquest",
  status: "review",
  sort: "priority",
  venue: null,
  cards,
  venues: [{ id: "reddit-rts", name: "r/rts", source: "pipeline", n: cards.length }],
  truncated: false,
});

describe("requests", () => {
  test("the queue URL carries product, status, sort and venue, and the bearer token", async () => {
    const seen = stubFetch(() => json(queue([card()])));
    const { callTool } = fakeApi({ secrets: { apiToken: TOKEN } });
    const text = await callTool("threadhawk_queue", { product: "liveconquest", venue: "r1" });
    expect(seen).toEqual([
      {
        url: "https://threadhawk.artemisrec.com/api/v1/queue?product=liveconquest&status=review&sort=priority&venue=r1",
        authorization: `Bearer ${TOKEN}`,
      },
    ]);
    expect(text).toContain("## 1. Looking for an RTS");
    expect(text).not.toContain(TOKEN);
  });

  test("the base URL setting is used; a local dashboard needs no token", async () => {
    const seen = stubFetch(() =>
      json({
        products: [
          { id: "liveconquest", name: "Live Conquest", url: "https://lc", status: "active" },
        ],
      }),
    );
    const { callTool } = fakeApi({ settings: { baseUrl: "http://127.0.0.1:8768/" } });
    const text = await callTool("threadhawk_products", {});
    expect(seen).toEqual([{ url: "http://127.0.0.1:8768/api/v1/products", authorization: null }]);
    expect(text).toBe("- liveconquest: Live Conquest (active) https://lc");
  });

  test("thread by id", async () => {
    const seen = stubFetch(() =>
      json({ threadId: 7, fetchStatus: "ok", fetchReason: null, bodyMd: "Hello **there**" }),
    );
    const { callTool } = fakeApi({ secrets: { apiToken: TOKEN } });
    expect(await callTool("threadhawk_thread", { threadId: 7 })).toContain(
      "# Thread 7 (fetch ok)\n\nHello **there**",
    );
    expect(seen[0]?.url).toBe("https://threadhawk.artemisrec.com/api/v1/thread/7");
  });
});

describe("the token", () => {
  test("missing everywhere: one line saying where to enter it, no request", async () => {
    const seen = stubFetch(() => json({}));
    const { callTool } = fakeApi();
    expect(await callTool("threadhawk_products", {})).toBe(NOT_SET_UP);
    expect(seen).toEqual([]);
  });

  test("from the vault entry, copied into the secret once", async () => {
    const seen = stubFetch(() => json({ products: [] }));
    const fake = fakeApi({ vault: TOKEN });
    expect(await fake.callTool("threadhawk_products", {})).toBe("No products.");
    expect(seen[0]?.authorization).toBe(`Bearer ${TOKEN}`);
    expect(fake.secrets.get("apiToken")).toBe(TOKEN);
    await fake.callTool("threadhawk_products", {});
    expect(fake.vaultReads).toEqual(["threadhawk-api"]);
  });
});

describe("errors", () => {
  test("a 401 is a clear tool error", async () => {
    stubFetch(() => json({ ok: false, message: "unauthorised" }, 401));
    const { callTool } = fakeApi({ secrets: { apiToken: TOKEN } });
    const call = callTool("threadhawk_products", {});
    await expect(call).rejects.toThrow(
      "Threadhawk products: not authorised (HTTP 401: unauthorised); check the API token",
    );
  });

  test("an answer that does not parse is an error naming the field", async () => {
    stubFetch(() => json({ products: [{ id: "x" }] }));
    const { callTool } = fakeApi({ secrets: { apiToken: TOKEN } });
    await expect(callTool("threadhawk_products", {})).rejects.toThrow(
      /^Threadhawk products: unexpected answer \(products\.0\.name/,
    );
  });

  test("an HTML page instead of JSON is an error", async () => {
    stubFetch(() => new Response("<html>", { status: 200 }));
    const { callTool } = fakeApi({ secrets: { apiToken: TOKEN } });
    await expect(callTool("threadhawk_thread", { threadId: 3 })).rejects.toThrow(
      "Threadhawk thread/3: the answer was not JSON (HTTP 200).",
    );
  });

  test("a limit over 100 is refused before any request", async () => {
    const seen = stubFetch(() => json({}));
    const { callTool } = fakeApi({ secrets: { apiToken: TOKEN } });
    await expect(callTool("threadhawk_queue", { product: "p", limit: 500 })).rejects.toThrow(
      /bad arguments \(limit/,
    );
    expect(seen).toEqual([]);
  });
});

describe("cards", () => {
  const parse = (over: Record<string, unknown> = {}) => QueueCard.parse(card(over));

  test("the whole card", () => {
    expect(formatCard(parse(), 1, NOW)).toBe(
      [
        "## 1. Looking for an RTS",
        "match 41 · thread 7 · status review · relevance 8 · priority 7.3",
        "r/rts · indie devs · posted 2026-12-08 · active 2026-12-10 · 12 replies · closes in 4 days · promo if disclosed · found by Threadhawk",
        "https://reddit.com/r/rts/abc",
        "**Asks:** Which RTS has good multiplayer?",
        "**Fit:** Live Conquest is a multiplayer RTS.",
        "**Angle:** Share the ranked mode.",
        "**Evaluated by:** Threadhawk's own reading",
        "**Draft** (llm):",
        "",
        "Try Live Conquest (I work on it).",
      ].join("\n"),
    );
  });

  test("promo words, closed window and no draft", () => {
    const words = (p: string) => formatCard(parse({ promoPolicy: p }), 1, NOW);
    expect(words("allowed")).toContain("promo allowed");
    expect(words("forbidden")).toContain("promo forbidden");
    expect(words("something-new")).toContain("promo policy unknown");
    const closed = formatCard(parse({ draft: null, closedReason: "locked" }), 2, NOW);
    expect(closed).toContain("closed (locked)");
    expect(closed.endsWith("No reply written yet.")).toBe(true);
  });

  test("paging: offset and limit pick the cards, numbered from the offset", async () => {
    const cards = [1, 2, 3].map((n) => card({ matchId: n, title: `T${n}` }));
    stubFetch(() => json(queue(cards)));
    const { callTool } = fakeApi({ secrets: { apiToken: TOKEN } });
    const text = await callTool("threadhawk_queue", {
      product: "liveconquest",
      offset: 1,
      limit: 1,
    });
    expect(text).toContain("# liveconquest: review (3 cards, every venue, sorted by priority)");
    expect(text).toContain("Cards 2–2 of 3.");
    expect(text).toContain("## 2. T2");
    expect(text).not.toContain("T1");
    expect(text).not.toContain("T3");
  });
});
