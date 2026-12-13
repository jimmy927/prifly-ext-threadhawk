import { describe, expect, test } from "bun:test";
import { makeCard } from "./fake-server";
import { cleanUp, show, world } from "./world";

cleanUp();

const S = "session-a";
const MODEL = "claude-opus-5-5";
const EVAL = { relevance: 80, asks: "An RTS", fit: "Fits", angle: "Ranked", model: MODEL };

const waiting = () =>
  makeCard({ status: "draft", relevance: null, asks: null, fit: null, angle: null, draft: null });

describe("threadhawk_evaluate", () => {
  test("saves with no card, sends exactly what was given, repeats the server's answer, refreshes the page", async () => {
    const w = world();
    await show(w, S, 41, 7);
    const text = await w.fake.callTool("threadhawk_evaluate", { ...EVAL, audience: "devs" }, S);
    expect(w.fake.confirms).toEqual([]);
    expect(w.srv.acts()[0]?.body).toEqual({
      matchId: 41,
      action: "save",
      evaluation: { ...EVAL, audience: "devs" },
    });
    expect(text).toContain("Evaluation saved.");
    expect(text).toContain('Thread: "Looking for an RTS" (r/rts), match 41.');
    expect(text).toContain("relevance 80 · promo policy disclosed · audience devs");
    expect(text).toContain("Asks: An RTS");
    expect(text).toContain("Angle: Ranked");
    expect(text).toContain(`Evaluated by: session (${MODEL})`);
    expect(text).not.toContain("moved from");
    const polled = (await w.fake.page(S, "orders")) as { orders: { order: { kind: string } }[] };
    expect(polled.orders.map((o) => o.order.kind)).toContain("changed");
  });

  test("audience null is sent as null, a left-out audience is not sent at all", async () => {
    const w = world();
    await w.fake.callTool("threadhawk_evaluate", { match: 41, audience: null, model: MODEL }, S);
    await w.fake.callTool("threadhawk_evaluate", { match: 41, relevance: 5, model: MODEL }, S);
    const [first, second] = w.srv.acts().map((a) => (a.body as { evaluation: object }).evaluation);
    expect(first).toEqual({ audience: null, model: MODEL });
    expect("audience" in (second ?? {})).toBe(false);
  });

  test("a waiting thread that gets asks, fit and angle moves to review, and the answer says so", async () => {
    const w = world([waiting()]);
    const text = await w.fake.callTool("threadhawk_evaluate", { match: 41, ...EVAL }, S);
    expect(text).toContain("It moved from waiting to be read to review.");
    expect(w.srv.cards.get(41)?.status).toBe("review");
  });

  test("the server's own sentences are passed on and nothing is half done", async () => {
    const w = world([waiting()]);
    const missing = await w.fake.callTool(
      "threadhawk_evaluate",
      { match: 41, relevance: 3, model: MODEL },
      S,
    );
    expect(missing).toBe("Not done: a thread that goes to review needs asks, fit, angle.");
    const audience = await w.fake.callTool(
      "threadhawk_evaluate",
      { match: 41, ...EVAL, audience: "nope" },
      S,
    );
    expect(audience).toBe('Not done: no audience "nope": the keys are devs, founders.');
    expect(w.srv.cards.get(41)?.status).toBe("draft");
    const forbidding = world([makeCard({ venuePolicy: "forbidden" })]);
    const loosened = await forbidding.fake.callTool(
      "threadhawk_evaluate",
      { match: 41, promoPolicy: "allowed", model: MODEL },
      S,
    );
    expect(loosened).toBe("Not done: this venue forbids promotion: its policy cannot be loosened.");
  });

  test("a reply goes in the same call; unsaved text in the page is kept and said", async () => {
    const w = world();
    await show(w, S, 41, 7, { dirty: true, unsaved: [41] });
    const text = await w.fake.callTool(
      "threadhawk_evaluate",
      { ...EVAL, reply: "FLAG a reply" },
      S,
    );
    expect(w.srv.acts()).toHaveLength(1);
    expect(w.srv.acts()[0]?.body).toMatchObject({ action: "save", draft: "FLAG a reply" });
    expect(text).toContain("Reply saved. The check says: it names Live Conquest");
    expect(text).toContain("asks them which to keep");
    const plain = await w.fake.callTool(
      "threadhawk_evaluate",
      { match: 41, relevance: 1, model: MODEL },
      S,
    );
    expect(plain).not.toContain("Reply saved");
    expect(plain).not.toContain("asks them which to keep");
  });

  test("an older server that refuses the new fields: nothing saved, the reply included, save_draft still works", async () => {
    const w = world();
    w.srv.refusesNew = true;
    const text = await w.fake.callTool(
      "threadhawk_evaluate",
      { match: 41, ...EVAL, reply: "x" },
      S,
    );
    expect(text).toContain("Not done:");
    expect(text).toContain("nothing was saved, the reply included");
    expect(text).toContain("threadhawk_save_draft still works");
    expect(w.srv.acts()).toHaveLength(1);
    const saved = await w.fake.callTool("threadhawk_save_draft", { text: "ok", match: 41 }, S);
    expect(saved).toContain("Draft saved");
  });

  test("a 200 without an evaluation is not claimed as saved", async () => {
    const w = world();
    w.srv.ignoresNew = true;
    const text = await w.fake.callTool("threadhawk_evaluate", { match: 41, ...EVAL }, S);
    expect(text.startsWith("Not done:")).toBe(true);
    expect(text).toContain("the evaluation was not saved");
    expect(text).not.toContain("Evaluation saved");
  });

  test("limits are checked before anything is sent", async () => {
    const w = world();
    const bad = [
      { model: MODEL },
      { ...EVAL, relevance: 101 },
      { ...EVAL, asks: "x".repeat(2001) },
      { ...EVAL, fit: "" },
      { ...EVAL, promoPolicy: "sure" },
      { match: 41, relevance: 3 },
      { ...EVAL, model: "m".repeat(101) },
    ];
    for (const args of bad) {
      await expect(
        w.fake.callTool("threadhawk_evaluate", { match: 41, ...args }, S),
      ).rejects.toThrow(/bad arguments/);
    }
    expect(w.srv.acts()).toEqual([]);
  });

  test("nothing on screen and no match says how to choose", async () => {
    const w = world();
    expect(await w.fake.callTool("threadhawk_evaluate", EVAL, S)).toContain(
      "no thread is on screen in this session",
    );
  });
});

describe("threadhawk_skip reasons", () => {
  const three = () =>
    [1, 2, 3].map((n) => makeCard({ matchId: n, threadId: 10 + n, title: `T${n}` }));

  test("a shared reason is sent as skipReason with each skip", async () => {
    const w = world(three());
    await w.fake.callTool("threadhawk_skip", { matches: [1, 2], reason: "off topic" }, S);
    expect(w.srv.acts().map((a) => a.body)).toEqual([
      { matchId: 1, action: "skip", skipReason: "off topic" },
      { matchId: 2, action: "skip", skipReason: "off topic" },
    ]);
    expect(w.fake.confirms[0]?.summary).toBe("off topic");
    expect(w.srv.cards.get(1)?.skipReason).toBe("off topic");
  });

  test("a reason per match: each thread shows its own on the card and sends its own", async () => {
    const w = world(three());
    const reasons = [
      { match: 1, reason: "asks for a mobile app" },
      { match: 3, reason: "venue forbids promotion" },
    ];
    const text = await w.fake.callTool("threadhawk_skip", { reasons }, S);
    expect(text).toBe("2 skipped");
    const content = w.fake.confirms[0]?.content ?? "";
    expect(content).toContain("• T1 · r/rts — asks for a mobile app");
    expect(content).toContain("• T3 · r/rts — venue forbids promotion");
    expect(content).not.toContain("T2");
    expect(w.srv.acts().map((a) => a.body)).toEqual([
      { matchId: 1, action: "skip", skipReason: "asks for a mobile app" },
      { matchId: 3, action: "skip", skipReason: "venue forbids promotion" },
    ]);
  });

  test("one thread with its own reason shows it as the card's content", async () => {
    const w = world(three());
    await w.fake.callTool("threadhawk_skip", { reasons: [{ match: 2, reason: "too old" }] }, S);
    expect(w.fake.confirms[0]?.content).toBe("too old");
  });

  test("contradictory input is refused in one sentence, nothing is sent", async () => {
    const w = world(three());
    const both = [
      { matches: [1], reasons: [{ match: 1, reason: "a" }] },
      { reason: "x", reasons: [{ match: 1, reason: "a" }] },
      {
        reasons: [
          { match: 1, reason: "a" },
          { match: 1, reason: "b" },
        ],
      },
      { reasons: [{ match: 1, reason: "r".repeat(301) }] },
      { matches: [1], reason: "r".repeat(301) },
    ];
    for (const args of both) {
      await expect(w.fake.callTool("threadhawk_skip", args, S)).rejects.toThrow(/bad arguments/);
    }
    expect(w.srv.acts()).toEqual([]);
    expect(w.fake.confirms).toEqual([]);
  });

  test("without a reason it works as before, and approve's reason is only on the card", async () => {
    const w = world(three());
    await w.fake.callTool("threadhawk_skip", { matches: [1] }, S);
    await w.fake.callTool("threadhawk_approve", { matches: [2], reason: "good ones" }, S);
    expect(w.srv.acts().map((a) => a.body)).toEqual([
      { matchId: 1, action: "skip" },
      { matchId: 2, action: "approve" },
    ]);
    expect(w.fake.confirms[1]?.content).toContain("good ones");
  });

  test("a cancelled skip with reasons sends nothing", async () => {
    const w = world(three(), { confirm: false });
    const text = await w.fake.callTool(
      "threadhawk_skip",
      { reasons: [{ match: 1, reason: "a" }] },
      S,
    );
    expect(text).toBe("Not done: you cancelled");
    expect(w.srv.acts()).toEqual([]);
  });

  test("an older server's 400: each skip is sent again once without the reason, and the answer says they were not stored", async () => {
    const w = world(three());
    w.srv.refusesNew = true;
    const text = await w.fake.callTool(
      "threadhawk_skip",
      { matches: [1, 2], reason: "off topic" },
      S,
    );
    expect(text).toContain("2 skipped");
    expect(text).toContain("The reasons were not stored: this Threadhawk cannot store them yet");
    // The first skip is tried with, then without; the rest go without straight away.
    expect(w.srv.acts().map((a) => a.body)).toEqual([
      { matchId: 1, action: "skip", skipReason: "off topic" },
      { matchId: 1, action: "skip" },
      { matchId: 2, action: "skip" },
    ]);
  });

  test("a skip without a reason on an older server says nothing of reasons", async () => {
    const w = world(three());
    w.srv.refusesNew = true;
    const text = await w.fake.callTool("threadhawk_skip", { matches: [1] }, S);
    expect(text).toBe("Skipped");
  });

  test("only a 400 is retried: another refusal is passed on and not sent again", async () => {
    const w = world(three());
    w.srv.intercept = (seen) =>
      seen.method === "POST"
        ? new Response(JSON.stringify({ ok: false, message: "reason too vague" }), {
            status: 422,
            headers: { "content-type": "application/json" },
          })
        : undefined;
    const text = await w.fake.callTool("threadhawk_skip", { matches: [1], reason: "meh" }, S);
    expect(text).toContain("reason too vague");
    expect(text).not.toContain("not stored");
    expect(w.srv.acts()).toHaveLength(1);
  });
});

describe("moving on after a skip", () => {
  test("a thread whose skip got no answer is never named as the next one", async () => {
    const cards = [1, 2, 3].map((n) => makeCard({ matchId: n, threadId: 10 + n, title: `T${n}` }));
    const w = world(cards);
    await show(w, S, 1, 11);
    w.srv.intercept = (seen) =>
      seen.method === "POST" && (seen.body as { matchId: number }).matchId === 2
        ? "drop"
        : undefined;
    const text = await w.fake.callTool("threadhawk_skip", { matches: [1, 2] }, S);
    expect(text).toContain("may have gone through");
    expect(text).toContain('Next on screen: "T3"');
    expect(text).not.toContain('Next on screen: "T2"');
  });

  test("when only the unsure thread is left nothing is named and nothing is claimed", async () => {
    const cards = [1, 2].map((n) => makeCard({ matchId: n, threadId: 10 + n, title: `T${n}` }));
    const w = world(cards);
    await show(w, S, 1, 11);
    w.srv.intercept = (seen) =>
      seen.method === "POST" && (seen.body as { matchId: number }).matchId === 2
        ? "drop"
        : undefined;
    const text = await w.fake.callTool("threadhawk_skip", { matches: [1, 2] }, S);
    expect(text).not.toContain("Next on screen");
    expect(text).not.toContain("Nothing is left");
  });

  test("nothing left in a venue names the venue, not its id", async () => {
    const w = world([makeCard()]);
    await show(w, S, 41, 7, { venue: "reddit-rts" });
    const text = await w.fake.callTool("threadhawk_skip", { matches: [41] }, S);
    expect(text).toContain("Nothing is left to review in r/rts.");
    expect(text).not.toContain("reddit-rts");
  });
});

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

  test("a thread read by id alone names its match so it can be evaluated", async () => {
    const w = world([waiting()]);
    const text = await w.fake.callTool("threadhawk_thread", { threadId: 7 }, S);
    expect(text).toContain('Match 41: "Looking for an RTS" (r/rts).');
    const none = await w.fake.callTool("threadhawk_thread", { threadId: 99 }, S);
    expect(none).toContain("Match id: not found in the queues");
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
