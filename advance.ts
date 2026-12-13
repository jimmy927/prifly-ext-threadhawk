/**
 * After "posted" or "skipped" is done from the chat, the page moves on to the
 * next review card, as the person would do by hand. Only when a page of this
 * session is alive and still shows the card that was finished, and that card
 * holds no unsaved text. Approve never moves on: the person copies the reply
 * from that card. Reading the next card failing is not an error of the write.
 */

import { queuePath, read } from "./client";
import { type Env, holdsUnsaved, screenOf } from "./env";
import { ApiQueue } from "./schemas";

/** The sentence to add to the answer, or null when nothing was moved. */
export async function moveOn(
  env: Env,
  handled: number[],
  unsure: number[] = [],
): Promise<string | null> {
  const screen = screenOf(env);
  if (!env.hawk.orders.alive(env.session) || screen === null) return null;
  const shown = screen.matchId;
  if (shown === null || screen.product === null || !handled.includes(shown)) return null;
  if (await holdsUnsaved(env, shown)) return null;
  const path = queuePath({
    product: screen.product,
    status: "review",
    sort: "priority",
    venue: screen.venue,
  });
  const queue = await read(env.target, path, ApiQueue);
  if (!queue.ok) return null;
  const left = queue.data.cards.filter((card) => !handled.includes(card.matchId));
  // A thread whose write got no answer may or may not have moved: it is never named as next.
  const next = left.find((card) => !unsure.includes(card.matchId));
  if (next === undefined) {
    if (left.length > 0) return null;
    const name = queue.data.venues.find((v) => v.id === screen.venue)?.name ?? screen.venue;
    return name === null ? "Nothing is left to review." : `Nothing is left to review in ${name}.`;
  }
  env.hawk.orders.push(env.session, {
    kind: "open",
    product: screen.product,
    tab: "review",
    ...(screen.venue === null ? {} : { venue: screen.venue }),
    matchId: next.matchId,
  });
  return `Next on screen: "${next.title || "(untitled)"}" (${next.venue}), match ${next.matchId}.`;
}
