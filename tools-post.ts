/**
 * `threadhawk_prepare_post`: everything a session needs to type an approved
 * reply into the thread's own reply box in prifly's Browser tab. It only
 * reads (GET), opens nothing and posts nothing: the person presses Post, and
 * `threadhawk_posted` then records the address.
 */

import { z } from "zod";
import {
  type Env,
  holdsUnsaved,
  label,
  matchesOf,
  NO_CARD,
  NOT_DONE,
  readCard,
  tabWord,
} from "./env";
import { policy, windowNote } from "./format";
import type { QueueCard } from "./schemas";

export const PrepareArgs = z.object({ match: z.coerce.number().int().positive().optional() });

export const REPLY_START = "-----BEGIN REPLY (type it word for word)-----";
export const REPLY_END = "-----END REPLY-----";

/** The sentence for a card that cannot be posted now, else null; the order is what the person hears first. */
export function refusalOf(card: QueueCard, now: number, unsaved: boolean): string | null {
  const who = label(card);
  if (card.status === "posted" || card.postedUrl !== null) {
    const where = card.postedUrl === null ? "" : ` at ${card.postedUrl}`;
    return `${NOT_DONE} ${who} is already posted${where}.`;
  }
  if (card.status !== "approved") {
    return `${NOT_DONE} ${who} is ${tabWord(card.status)}, not approved: the person approves its reply first.`;
  }
  if (card.draft === null) return `${NOT_DONE} ${who} has no reply to post.`;
  const closed =
    card.closedReason !== null || (card.replyableUntil !== null && card.replyableUntil <= now);
  if (closed) {
    const why = card.closedReason ?? "the reply window is over";
    const article =
      card.linkUrl === null
        ? ""
        : ` This thread links to an article: the reply can go on the article instead (${card.linkUrl}).`;
    return `${NOT_DONE} the thread ${who} is closed (${why}).${article}`;
  }
  if (unsaved) {
    return `${NOT_DONE} the person has unsaved text for ${who} in the page: they save or discard it first, then ask again.`;
  }
  return null;
}

export function preparedText(card: QueueCard, now: number): string {
  const flag =
    card.draftFlag === null
      ? []
      : [
          `FLAGGED: the check says the reply ${card.draftFlag}. Tell the person this before anything is typed.`,
          "",
        ];
  const stale =
    card.draftStaleAt === null
      ? []
      : [
          "STALE: Threadhawk marks this reply stale, so it may no longer fit the thread. Tell the person before anything is typed.",
          "",
        ];
  const window = windowNote(card, now) ?? "no reply window stated";
  return [
    ...flag,
    ...stale,
    `Ready to post: ${label(card)}, match ${card.matchId}.`,
    `Thread address: ${card.url}`,
    ...(card.linkUrl === null ? [] : [`Article link: ${card.linkUrl}`]),
    `Venue: ${card.venue}`,
    `Promo policy: ${policy(card)}`,
    `Reply window: ${window}`,
    "Nothing was opened or posted. The person presses Post.",
    REPLY_START,
    card.draft ?? "",
    REPLY_END,
  ].join("\n");
}

export async function runPrepare(env: Env, a: z.infer<typeof PrepareArgs>): Promise<string> {
  const [id] = matchesOf(env, a.match) ?? [];
  if (id === undefined) return `${NOT_DONE} ${NO_CARD}`;
  const card = await readCard(env, id);
  if (!card.ok) return card.text;
  const unsaved = await holdsUnsaved(env, id);
  const now = Date.now();
  return refusalOf(card.value, now, unsaved) ?? preparedText(card.value, now);
}
