/** A fake prifly and a fake Threadhawk, set up and torn down together. */

import { afterEach } from "bun:test";
import { type FakeApi, type FakeOptions, fakeApi, restoreFetch } from "./fake-api";
import { type Card, type Fake, fakeServer, makeCard, TOKEN } from "./fake-server";

export type World = { srv: Fake; fake: FakeApi };

const made: FakeApi[] = [];

/** Call once at the top of a test file: stops every extension a test started. */
export function cleanUp(): void {
  afterEach(() => {
    for (const each of made.splice(0)) each.stop();
    restoreFetch();
  });
}

export function world(cards: Card[] = [makeCard()], options: FakeOptions = {}): World {
  const srv = fakeServer(cards);
  const fake = fakeApi({ secrets: { apiToken: TOKEN }, ...options });
  made.push(fake);
  return { srv, fake };
}

/** What the page would report as on screen for a card. */
export const onScreen = (
  matchId: number,
  threadId: number,
  over: Record<string, unknown> = {},
) => ({
  product: "liveconquest",
  tab: "review",
  venue: null,
  matchId,
  threadId,
  dirty: false,
  unsaved: [],
  ...over,
});

/** The page of `session` reporting what is on screen. */
export async function show(
  w: World,
  session: string,
  matchId: number,
  threadId: number,
  over = {},
) {
  await w.fake.page(session, "orders");
  return await w.fake.page(session, "screen", { body: onScreen(matchId, threadId, over) });
}

export type Polled = {
  epoch: string;
  seq: number;
  orders: { seq: number; order: Record<string, unknown> }[];
};

/** One open page of a session polling for orders with its own cursor, as the shell does. */
export function pager(w: World, session: string): () => Promise<Polled> {
  let query: Record<string, string> = {};
  return async () => {
    const got = (await w.fake.page(session, "orders", { query })) as Polled;
    query = { epoch: got.epoch, after: String(got.seq) };
    return got;
  };
}
