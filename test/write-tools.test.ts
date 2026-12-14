import { describe, expect, test } from "bun:test";
import { makeCard, TOKEN } from "./fake-server";
import { cleanUp, onScreen, pager, show, world } from "./world";

cleanUp();

const S = "session-a";

describe("threadhawk_save_draft", () => {
  test("saves with no card, names the thread, and tells the page", async () => {
    const w = world();
    await show(w, S, 41, 7);
    const text = await w.fake.callTool("threadhawk_save_draft", { text: "New reply" }, S);
    expect(text).toContain("Draft saved. The check found nothing.");
    expect(text).toContain('"Looking for an RTS" (r/rts), match 41');
    expect(w.fake.confirms).toEqual([]);
    expect(w.srv.acts()[0]?.body).toEqual({ matchId: 41, action: "save", draft: "New reply" });
    const polled = (await w.fake.page(S, "orders")) as { orders: { order: { kind: string } }[] };
    expect(polled.orders.map((o) => o.order.kind)).toContain("changed");
  });

  test("a flag from the check is said", async () => {
    const w = world();
    const text = await w.fake.callTool("threadhawk_save_draft", { text: "FLAG me", match: 41 }, S);
    expect(text).toContain(
      "Draft saved. The check says: it names Live Conquest without saying the author made it.",
    );
  });

  test("with no match and nothing on screen in this session it says how to choose, and never uses another session's card", async () => {
    const w = world();
    await show(w, "other-session", 41, 7);
    const text = await w.fake.callTool("threadhawk_save_draft", { text: "x" }, S);
    expect(text).toContain("Not done: no thread is on screen in this session");
    expect(text).toContain("give its match id");
    expect(w.srv.acts()).toEqual([]);
  });

  test("a card with unsaved text is saved anyway and the person is said to be asked", async () => {
    const w = world();
    await show(w, S, 41, 7, { dirty: true, unsaved: [41] });
    const text = await w.fake.callTool("threadhawk_save_draft", { text: "Session text" }, S);
    expect(w.srv.acts()).toHaveLength(1);
    expect(text).toContain("asks them which to keep");
  });

  test("a reply over the limit is refused, never cut", async () => {
    const w = world();
    await expect(
      w.fake.callTool("threadhawk_save_draft", { text: "x".repeat(40_001), match: 41 }, S),
    ).rejects.toThrow(/bad arguments/);
    expect(w.srv.acts()).toEqual([]);
  });

  test("an unknown match is said, nothing is sent", async () => {
    const w = world();
    const text = await w.fake.callTool("threadhawk_save_draft", { text: "x", match: 999 }, S);
    expect(text).toBe("Not done: Threadhawk has no thread with match id 999.");
  });

  test("a connection lost mid-write says it may have gone through", async () => {
    const w = world();
    w.srv.intercept = (seen) => (seen.method === "POST" ? "drop" : undefined);
    const text = await w.fake.callTool("threadhawk_save_draft", { text: "x", match: 41 }, S);
    expect(text).toContain("Not done:");
    expect(text).toContain("may have gone through");
  });
});

describe("a gateway answer that is not Threadhawk's", () => {
  test("a non-JSON 504 on a write says it may have gone through", async () => {
    const w = world();
    w.srv.intercept = (seen) =>
      seen.method === "POST"
        ? new Response("<html>Gateway Time-out</html>", { status: 504 })
        : undefined;
    const text = await w.fake.callTool("threadhawk_save_draft", { text: "x", match: 41 }, S);
    expect(text).toContain("Not done:");
    expect(text).toContain("may have gone through");
  });
});

describe("approve and skip", () => {
  const three = () => [
    makeCard({ matchId: 1, threadId: 11, title: "One" }),
    makeCard({ matchId: 2, threadId: 12, title: "Two", draft: null }),
    makeCard({
      matchId: 3,
      threadId: 13,
      title: "Three",
      draftFlag: "names it without disclosure",
    }),
  ];

  test("approve: one card naming every thread, no reply and check flags said, Always allow offered", async () => {
    const w = world(three());
    const text = await w.fake.callTool("threadhawk_approve", { matches: [1, 2, 3, 2] }, S);
    expect(text).toBe("3 approved");
    const [spec] = w.fake.confirms;
    expect(w.fake.confirms).toHaveLength(1);
    expect(spec?.title).toBe("Approve 3 replies");
    expect(spec?.content).toContain("• One · r/rts");
    expect(spec?.content).toContain(
      "Two · r/rts (no reply yet: Threadhawk's server writes one with Gemini 3.8 Flash)",
    );
    expect(spec?.content).toContain("Three · r/rts (check: it names it without disclosure)");
    expect(spec?.details).toContain("You still press Post yourself on each.");
    expect((spec as { allow?: unknown }).allow).toEqual({
      scope: "approve",
      label: "approving replies",
    });
    expect(w.srv.acts().map((a) => (a.body as { matchId: number }).matchId)).toEqual([1, 2, 3]);
  });

  test("skip defaults to the card on screen and says the reason on the card", async () => {
    const w = world(three());
    await show(w, S, 2, 12);
    const text = await w.fake.callTool("threadhawk_skip", { reason: "needs an offline game" }, S);
    expect(text).toBe('Skipped\nNext on screen: "One" (r/rts), match 1.');
    const [spec] = w.fake.confirms;
    expect(spec?.title).toBe("Skip a thread");
    expect(spec?.summary).toBe("Two");
    expect(spec?.content).toBe("needs an offline game");
    expect((spec as { allow?: unknown }).allow).toEqual({
      scope: "skip",
      label: "skipping threads",
    });
  });

  test("cancel sends nothing and answers exactly", async () => {
    const w = world(three(), { confirm: false });
    expect(await w.fake.callTool("threadhawk_skip", { matches: [1, 2] }, S)).toBe(
      "Not done: you cancelled",
    );
    expect(w.srv.acts()).toEqual([]);
  });

  test("no confirm in this prifly: nothing is sent", async () => {
    const w = world(three(), { features: ["secrets", "settings", "state"] });
    const text = await w.fake.callTool("threadhawk_skip", { matches: [1] }, S);
    expect(text).toContain("Not done:");
    expect(text).toContain("Update prifly");
    expect(w.srv.acts()).toEqual([]);
  });

  test("no Always allow without the feature", async () => {
    const w = world(three(), { features: ["secrets", "settings", "state", "confirm"] });
    await w.fake.callTool("threadhawk_skip", { matches: [1] }, S);
    expect((w.fake.confirms[0] as { allow?: unknown }).allow).toBeUndefined();
  });

  test("a partly failed skip of 4 names the ones that were done and the ones that were not, and why", async () => {
    const cards = [1, 2, 3, 4].map((n) =>
      makeCard({ matchId: n, threadId: 10 + n, title: `T${n}` }),
    );
    const w = world(cards);
    w.srv.intercept = (seen) =>
      seen.method === "POST" && (seen.body as { matchId: number }).matchId === 3
        ? new Response(JSON.stringify({ ok: false, message: "ledger busy" }), {
            status: 422,
            headers: { "content-type": "application/json" },
          })
        : undefined;
    const text = await w.fake.callTool("threadhawk_skip", { matches: [1, 2, 3, 4] }, S);
    expect(text).toContain("Partly done: 3 of 4 skipped.");
    expect(text).toContain('Done: "T1" (r/rts), "T2" (r/rts), "T4" (r/rts)');
    expect(text).toContain('Not skipped: "T3" (r/rts), match 3: ledger busy');
    expect(text).not.toContain("Not tried");
    expect(w.srv.acts()).toHaveLength(4);
  });

  test("an unreachable server stops the run and names what was not tried", async () => {
    const cards = [1, 2, 3].map((n) => makeCard({ matchId: n, threadId: 10 + n, title: `T${n}` }));
    const w = world(cards);
    w.srv.intercept = (seen) =>
      seen.method === "POST" && (seen.body as { matchId: number }).matchId === 2
        ? "drop"
        : undefined;
    const text = await w.fake.callTool("threadhawk_skip", { matches: [1, 2, 3] }, S);
    expect(text).toContain("Partly done: 1 of 3 skipped.");
    expect(text).toContain("may have gone through");
    expect(text).toContain('Not tried (stopped early): "T3" (r/rts)');
    expect(w.srv.acts()).toHaveLength(2);
  });

  test("cards already in the target state are said and not sent", async () => {
    const w = world([
      makeCard({ matchId: 1, status: "skipped", title: "Gone" }),
      makeCard({ matchId: 2, threadId: 12, title: "Two" }),
    ]);
    const text = await w.fake.callTool("threadhawk_skip", { matches: [1, 2] }, S);
    expect(text).toContain("Skipped");
    expect(text).toContain('"Gone" (r/rts) is already skipped');
    expect(w.srv.acts()).toHaveLength(1);
    const only = await w.fake.callTool("threadhawk_skip", { matches: [1] }, S);
    expect(only).toContain("Nothing to do");
  });

  test("more than 50 or none are refused", async () => {
    const w = world();
    await expect(
      w.fake.callTool(
        "threadhawk_skip",
        { matches: Array.from({ length: 51 }, (_, i) => i + 1) },
        S,
      ),
    ).rejects.toThrow(/bad arguments/);
    await expect(w.fake.callTool("threadhawk_skip", { matches: [] }, S)).rejects.toThrow(
      /bad arguments/,
    );
  });

  test("with nothing on screen in this session and no matches it says how to choose", async () => {
    const w = world();
    await show(w, "other", 41, 7);
    expect(await w.fake.callTool("threadhawk_approve", {}, S)).toContain(
      "no thread is on screen in this session",
    );
  });
});

describe("threadhawk_posted", () => {
  const url = "https://www.reddit.com/r/rts/comments/abc/x/k2x9p1/";

  test("always a card with the thread and the address, never Always allow", async () => {
    const w = world();
    const text = await w.fake.callTool("threadhawk_posted", { url, match: 41 }, S);
    expect(text).toContain("Marked posted");
    const [spec] = w.fake.confirms;
    expect(spec?.title).toBe("Mark as posted");
    expect(spec?.summary).toBe("Looking for an RTS");
    expect(spec?.content).toBe(url);
    expect(spec?.details).toBe("Threadhawk checks this address after 1 and 7 days.");
    expect((spec as { allow?: unknown }).allow).toBeUndefined();
    expect(w.srv.acts()[0]?.body).toEqual({ matchId: 41, action: "posted", postedUrl: url });
  });

  test("elsewhere is passed on", async () => {
    const w = world();
    await w.fake.callTool("threadhawk_posted", { url, match: 41, elsewhere: true }, S);
    expect(w.srv.acts()[0]?.body).toMatchObject({ postedElsewhere: true });
  });

  test("a 422 returns the server's own words", async () => {
    const w = world();
    const text = await w.fake.callTool(
      "threadhawk_posted",
      { url: "https://bad.example/x", match: 41 },
      S,
    );
    expect(text).toBe(
      "Not done: That address is not on this thread's site: paste the reply's own link.",
    );
  });

  test("cancel sends nothing", async () => {
    const w = world([makeCard()], { confirm: false });
    expect(await w.fake.callTool("threadhawk_posted", { url, match: 41 }, S)).toBe(
      "Not done: you cancelled",
    );
    expect(w.srv.acts()).toEqual([]);
  });

  test("a bad address is refused before anything", async () => {
    const w = world();
    await expect(
      w.fake.callTool("threadhawk_posted", { url: "ftp://x", match: 41 }, S),
    ).rejects.toThrow(/bad arguments/);
  });
});

describe("an older server", () => {
  test("every write says it cannot save yet, the reading tools work", async () => {
    const w = world();
    w.srv.old = true;
    const save = await w.fake.callTool("threadhawk_save_draft", { text: "x", match: 41 }, S);
    expect(save).toContain("Not done:");
    const skip = await w.fake.callTool("threadhawk_skip", { matches: [41] }, S);
    expect(skip).toContain("This Threadhawk cannot save yet");
    expect(w.srv.acts()).toEqual([]);
    expect(await w.fake.callTool("threadhawk_products", {}, S)).toContain("liveconquest");
    expect(await w.fake.callTool("threadhawk_queue", { product: "liveconquest" }, S)).toContain(
      "Looking for an RTS",
    );
    expect(await w.fake.callTool("threadhawk_thread", { threadId: 7 }, S)).toContain(
      "Body of thread 7",
    );
  });

  test("a proxy's sign-in page on act is read as an older server too", async () => {
    const w = world();
    w.srv.intercept = (seen) =>
      seen.method === "POST" ? new Response("<html>sign in</html>", { status: 403 }) : undefined;
    const text = await w.fake.callTool("threadhawk_save_draft", { text: "x", match: 41 }, S);
    expect(text).toContain("This Threadhawk cannot save yet");
  });
});

test("the token is in no answer, no log and no confirm card", async () => {
  const w = world();
  await show(w, S, 41, 7);
  const answers = [
    await w.fake.callTool("threadhawk_save_draft", { text: "x" }, S),
    await w.fake.callTool("threadhawk_approve", {}, S),
    await w.fake.callTool("threadhawk_posted", { url: "https://x.example/p", match: 41 }, S),
  ];
  w.srv.down = true;
  answers.push(
    await w.fake.callTool("threadhawk_skip", { matches: [41] }, S).catch((e: Error) => e.message),
  );
  const everything = JSON.stringify([answers, w.fake.logs, w.fake.confirms, w.fake.shown]);
  expect(everything).not.toContain(TOKEN);
});

describe("moving the page on after posted or skipped", () => {
  const cards = () => [
    makeCard({ matchId: 1, threadId: 11, title: "One" }),
    makeCard({ matchId: 2, threadId: 12, title: "Two" }),
  ];
  const POSTED = { url: "https://reddit.com/r/rts/abc/xyz", match: 1 };

  test("posted: an open order for the next review card, in the same product and venue, and a line saying so", async () => {
    const w = world(cards());
    await show(w, S, 1, 11, { venue: "r/rts" });
    const text = await w.fake.callTool("threadhawk_posted", POSTED, S);
    expect(text).toContain('Next on screen: "Two" (r/rts), match 2.');
    const queue = w.srv.seen.filter((x) => x.path.startsWith("queue?")).at(-1)?.path ?? "";
    expect(queue).toContain("status=review");
    expect(queue).toContain("sort=priority");
    expect(queue).toContain("venue=r%2Frts");
    const next = pager(w, S);
    const got = await next();
    expect(got.orders.map((o) => o.order)).toContainEqual({
      kind: "open",
      product: "liveconquest",
      tab: "review",
      venue: "r/rts",
      matchId: 2,
    });
  });

  test("posted of the last card says nothing is left", async () => {
    const w = world([makeCard()]);
    await show(w, S, 41, 7);
    const text = await w.fake.callTool("threadhawk_posted", { ...POSTED, match: 41 }, S);
    expect(text).toContain("Nothing is left to review.");
  });

  test("skip that includes the card on screen moves on, skipping others does not", async () => {
    const three = [...cards(), makeCard({ matchId: 3, threadId: 13, title: "Three" })];
    const w = world(three);
    await show(w, S, 3, 13);
    const first = await w.fake.callTool("threadhawk_skip", { matches: [1] }, S);
    expect(first).toBe("Skipped");
    const second = await w.fake.callTool("threadhawk_skip", { matches: [2, 3] }, S);
    expect(second).toContain("Nothing is left to review.");
  });

  test("it does not move when the page shows another card, is not alive, or holds unsaved text", async () => {
    const other = world(cards());
    await show(other, S, 2, 12);
    expect(await other.fake.callTool("threadhawk_posted", POSTED, S)).not.toContain(
      "Next on screen",
    );
    expect(other.srv.seen.some((x) => x.path.startsWith("queue?"))).toBe(false);

    // The page reported card 1 and then went away: only the liveness check stops the move.
    const away = world(cards());
    await away.fake.page(S, "screen", { body: onScreen(1, 11) });
    expect(await away.fake.callTool("threadhawk_posted", POSTED, S)).not.toContain(
      "Next on screen",
    );
    expect(away.srv.seen.some((x) => x.path.startsWith("queue?"))).toBe(false);

    const typing = world(cards());
    await show(typing, S, 1, 11, { dirty: true, unsaved: [1] });
    const text = await typing.fake.callTool("threadhawk_posted", POSTED, S);
    expect(text).not.toContain("Next on screen");
    expect(text).not.toContain("Nothing is left");
  });

  test("the approve card is read by the person: one thread says You still press Post yourself", async () => {
    const w = world(cards());
    await w.fake.callTool("threadhawk_approve", { matches: [1] }, S);
    expect(w.fake.confirms[0]?.details).toContain(
      "It moves to Approved. You still press Post yourself.",
    );
  });

  test("approve never moves on", async () => {
    const w = world(cards());
    await show(w, S, 1, 11);
    const text = await w.fake.callTool("threadhawk_approve", { matches: [1] }, S);
    expect(text).toBe("Approved");
    expect(w.srv.seen.some((x) => x.path.startsWith("queue?"))).toBe(false);
  });

  test("when reading the next card fails the write's answer stands, with no error", async () => {
    const w = world(cards());
    await show(w, S, 1, 11);
    w.srv.intercept = (seen) =>
      seen.path.startsWith("queue?") ? new Response("{}", { status: 500 }) : undefined;
    expect(await w.fake.callTool("threadhawk_skip", { matches: [1] }, S)).toBe("Skipped");
  });
});

describe("the approve and skip card says when a thread is not in review", () => {
  test("a skipped or posted thread is named on the card", async () => {
    const w = world([
      makeCard({ matchId: 1, title: "One", status: "skipped" }),
      makeCard({ matchId: 2, threadId: 12, title: "Two", status: "posted" }),
    ]);
    await w.fake.callTool("threadhawk_approve", { matches: [1, 2] }, S);
    const content = w.fake.confirms[0]?.content ?? "";
    expect(content).toContain("One · r/rts (not in review: now skipped");
    expect(content).toContain("Two · r/rts (not in review: now posted");
    const single = world([makeCard({ status: "skipped" })]);
    await single.fake.callTool("threadhawk_approve", { matches: [41] }, S);
    expect(single.fake.confirms[0]?.content).toContain("not in review: now skipped");
  });

  test("a thread in review has no such note", async () => {
    const w = world([makeCard()]);
    await w.fake.callTool("threadhawk_skip", { matches: [41] }, S);
    expect(w.fake.confirms[0]?.content).not.toContain("not in review");
  });
});

describe("a gateway failure stops a multi-card run", () => {
  test("the first 504 stops the rest and says it may have gone through", async () => {
    const w = world([
      makeCard({ matchId: 1, title: "One" }),
      makeCard({ matchId: 2, threadId: 12, title: "Two" }),
    ]);
    w.srv.intercept = (seen) =>
      seen.method === "POST" ? new Response("<html>504</html>", { status: 504 }) : undefined;
    const text = await w.fake.callTool("threadhawk_skip", { matches: [1, 2] }, S);
    expect(text).toContain("may have gone through");
    expect(text).toContain("Not tried (stopped early)");
    expect(w.srv.acts()).toHaveLength(1);
  });
});
