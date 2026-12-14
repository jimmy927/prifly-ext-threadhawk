import { describe, expect, test } from "bun:test";
import { makeCard } from "./fake-server";
import { cleanUp, show, world } from "./world";

cleanUp();

const S = "session-a";
const MODEL = "claude-opus-5-5";
const waiting = () =>
  makeCard({ status: "draft", relevance: null, asks: null, fit: null, angle: null, draft: null });

describe("reading what the tools write", () => {
  test("the waiting tab can be listed, and the tool says draft is the threads waiting to be read", async () => {
    const w = world([waiting()]);
    const text = await w.fake.callTool(
      "threadhawk_queue",
      { product: "liveconquest", status: "draft" },
      S,
    );
    expect(text).toContain("Looking for an RTS");
    expect(text).toContain("status draft");
    expect(w.srv.seen.at(-1)?.path).toContain("status=draft");
  });

  test("a card shows relevance, audience, who evaluated, skip reason, addresses; empty parts print nothing", async () => {
    const w = world([
      makeCard({
        status: "skipped",
        skipReason: "wants a mobile app",
        linkUrl: "https://blog.example/rts",
        postedUrl: "https://reddit.com/r/rts/abc/reply1",
        evaluatedBy: "session",
        evaluatedModel: MODEL,
      }),
      makeCard({
        matchId: 42,
        threadId: 8,
        status: "skipped",
        relevance: null,
        audience: null,
        asks: null,
        fit: null,
        angle: null,
        draft: null,
      }),
    ]);
    const text = await w.fake.callTool(
      "threadhawk_queue",
      { product: "liveconquest", status: "skipped" },
      S,
    );
    const [one, two] = text.split("## 2.");
    expect(one).toContain("relevance 8");
    expect(one).toContain("indie devs");
    expect(one).toContain(`**Evaluated by:** session (${MODEL})`);
    expect(one).toContain("**Skipped:** wants a mobile app");
    expect(one).toContain("https://reddit.com/r/rts/abc");
    expect(one).toContain("links to https://blog.example/rts");
    expect(one).toContain("**Posted:** https://reddit.com/r/rts/abc/reply1");
    expect(two).not.toContain("relevance");
    expect(two).not.toContain("Evaluated by");
    expect(two).not.toContain("Skipped:");
    expect(two).not.toContain("links to");
  });

  test("an evaluation by Threadhawk itself reads as its own reading", async () => {
    const w = world([makeCard({ evaluatedBy: null, evaluatedModel: null })]);
    const text = await w.fake.callTool("threadhawk_queue", { product: "liveconquest" }, S);
    expect(text).toContain("**Evaluated by:** Threadhawk's own reading");
  });

  test("the thread on screen shows the same facts through its card", async () => {
    const w = world([
      makeCard({
        linkUrl: "https://blog.example/rts",
        evaluatedBy: "session",
        evaluatedModel: MODEL,
      }),
    ]);
    await show(w, S, 41, 7);
    const text = await w.fake.callTool("threadhawk_thread", {}, S);
    expect(text).toContain("**Relevance:** 8");
    expect(text).toContain("**Audience:** indie devs");
    expect(text).toContain(`**Evaluated by:** session (${MODEL})`);
    expect(text).toContain("**Thread:** https://reddit.com/r/rts/abc");
    expect(text).toContain("**Links to:** https://blog.example/rts");
  });

  test("a thread read by id alone reads only the thread and says to pass match", async () => {
    const w = world([waiting()]);
    const text = await w.fake.callTool("threadhawk_thread", { threadId: 7 }, S);
    expect(text).toContain("pass `match`");
    expect(text).toContain("Body of thread 7");
    expect(text).not.toContain("Match 41");
    expect(w.srv.seen.map((x) => x.path)).toEqual(["thread/7"]);
  });

  test("match gives the card's own thread and facts, even when two products queue the same thread", async () => {
    const w = world([makeCard()]);
    w.srv.other = [makeCard({ matchId: 77, threadId: 7, title: "Other's card" })];
    const text = await w.fake.callTool("threadhawk_thread", { match: 77 }, S);
    expect(text).toContain('Match 77: "Other\'s card"');
    expect(text).toContain("Body of thread 7");
    expect(text).toContain("**Relevance:** 8");
    const same = await w.fake.callTool("threadhawk_thread", { match: 41, threadId: 7 }, S);
    expect(same).toContain("Match 41:");
  });

  test("match with a threadId that is not its thread is refused, and nothing is read", async () => {
    const w = world([makeCard()]);
    const text = await w.fake.callTool("threadhawk_thread", { match: 41, threadId: 9 }, S);
    expect(text).toBe("Not done: match 41 belongs to thread 7, not thread 9.");
    expect(w.srv.seen.some((x) => x.path.startsWith("thread/"))).toBe(false);
  });

  test("forReply with match marks that card as being written", async () => {
    const w = world([makeCard({ draft: null })]);
    await w.fake.callTool("threadhawk_thread", { match: 41, forReply: true }, S);
    const polled = (await w.fake.page(S, "orders")) as { orders: { order: object }[] };
    expect(polled.orders.map((o) => o.order)).toContainEqual({ kind: "writing", matchId: 41 });
  });

  test("the product shows the audience keys, with status where given", async () => {
    const w = world();
    const text = await w.fake.callTool("threadhawk_product", { product: "liveconquest" }, S);
    expect(text).toContain("`devs` (active) Indie devs: Make games");
    expect(text).toContain("`founders` Founders: Run studios");
  });
});

describe("threadhawk_prepare_post", () => {
  const REPLY =
    "First line `code`\n\nSecond [link](https://x.example/a?b=1&c=2)\n  indented * star";
  const approved = (over = {}) => makeCard({ status: "approved", draft: REPLY, ...over });

  test("returns the reply unchanged between marks, with the facts, and sends only GETs", async () => {
    const w = world([approved({ linkUrl: "https://blog.example/rts" })]);
    const text = await w.fake.callTool("threadhawk_prepare_post", { match: 41 }, S);
    const between = text
      .split("-----BEGIN REPLY (type it word for word)-----\n")[1]
      ?.split("\n-----END REPLY-----")[0];
    expect(between).toBe(REPLY);
    expect(text).toContain("Thread address: https://reddit.com/r/rts/abc");
    expect(text).toContain("Article link: https://blog.example/rts");
    expect(text).toContain("Venue: r/rts");
    expect(text).toContain("Promo policy: promo if disclosed");
    expect(text).toContain("Reply window: closes in");
    expect(text).not.toContain("FLAGGED");
    expect(w.srv.seen.every((s) => s.method === "GET")).toBe(true);
    expect(w.srv.seen.length).toBeGreaterThan(0);
    expect(w.fake.confirms).toEqual([]);
  });

  test("a stale reply says so before the text, and is still returned", async () => {
    const w = world([approved({ draftStaleAt: 5 })]);
    const text = await w.fake.callTool("threadhawk_prepare_post", { match: 41 }, S);
    expect(text.startsWith("STALE:")).toBe(true);
    expect(text.indexOf("STALE")).toBeLessThan(text.indexOf("BEGIN REPLY"));
    expect(text).toContain(REPLY);
    const fresh = await world([approved()]).fake.callTool(
      "threadhawk_prepare_post",
      { match: 41 },
      S,
    );
    expect(fresh).not.toContain("STALE");
  });

  test("a flagged reply starts with the flag", async () => {
    const w = world([approved({ draftFlag: "names Live Conquest without disclosure" })]);
    const text = await w.fake.callTool("threadhawk_prepare_post", { match: 41 }, S);
    expect(
      text.startsWith("FLAGGED: the check says the reply names Live Conquest without disclosure."),
    ).toBe(true);
  });

  test("uses the card on screen when no match is given", async () => {
    const w = world([approved()]);
    await show(w, S, 41, 7);
    expect(await w.fake.callTool("threadhawk_prepare_post", {}, S)).toContain("Ready to post");
  });

  const refusal =
    (card: Record<string, unknown>, session = false) =>
    async () => {
      const w = world([makeCard(card)]);
      if (session) await show(w, S, 41, 7, { dirty: true, unsaved: [41] });
      const text = await w.fake.callTool("threadhawk_prepare_post", { match: 41 }, S);
      expect(w.srv.seen.every((s) => s.method === "GET")).toBe(true);
      return text;
    };

  test("already posted gives the address, and is said before not approved", async () => {
    const text = await refusal({
      status: "skipped",
      postedUrl: "https://reddit.com/r/rts/abc/r1",
    })();
    expect(text).toBe(
      'Not done: "Looking for an RTS" (r/rts) is already posted at https://reddit.com/r/rts/abc/r1.',
    );
    expect(await refusal({ status: "posted", postedUrl: null })()).toContain("is already posted.");
  });

  test("not approved says what it is", async () => {
    expect(await refusal({ status: "review" })()).toContain("is to review, not approved");
  });

  test("no reply", async () => {
    expect(await refusal({ status: "approved", draft: null })()).toContain("has no reply to post");
  });

  test("a closed thread; a link post says the reply can go on the article", async () => {
    const closed = await refusal({ status: "approved", closedReason: "locked" })();
    expect(closed).toContain("is closed (locked)");
    expect(closed).not.toContain("article");
    const link = await refusal({
      status: "approved",
      closedReason: "locked",
      linkUrl: "https://blog.example/rts",
    })();
    expect(link).toContain("the reply can go on the article instead (https://blog.example/rts)");
    const over = await refusal({ status: "approved", replyableUntil: 1 })();
    expect(over).toContain("is closed (the reply window is over)");
  });

  test("unsaved text on the card", async () => {
    const text = await refusal({ status: "approved" }, true)();
    expect(text).toContain("unsaved text");
    expect(text).not.toContain("BEGIN REPLY");
  });
});
