/**
 * The tools about what is on screen: `threadhawk_open` shows the queue beside
 * the chat, `threadhawk_product` reads the approved facts, `threadhawk_thread`
 * reads a thread (by default the one on screen).
 */

import { z } from "zod";
import { apiGet, read, sayProblem } from "./client";
import {
  countLine,
  type Env,
  type Got,
  holdsUnsaved,
  label,
  NO_CARD,
  NOT_DONE,
  readCard,
  resolveProduct,
  screenOf,
  tabWord,
} from "./env";
import { formatFacts, formatThread, policy } from "./format";
import type { Order } from "./orders";
import { ApiProductFacts, ApiQueue, ApiThread, MATCH_STATUSES } from "./schemas";
import { OLD_PRIFLY, showView, viewApi } from "./view";

export const OpenArgs = z.object({
  product: z.string().trim().min(1).optional(),
  tab: z.enum(MATCH_STATUSES).optional(),
  venue: z.string().trim().min(1).optional(),
  match: z.coerce.number().int().positive().optional(),
});

export const ProductArgs = z.object({ product: z.string().trim().min(1).optional() });

export const ThreadArgs = z.object({
  threadId: z.coerce.number().int().positive().optional(),
  forReply: z.boolean().optional(),
});

/** The venue a person named (name or id, any case) among the product's venues on that tab. */
async function resolveVenue(env: Env, product: string, tab: string, wanted: string) {
  const path = `queue?${new URLSearchParams({ product, status: tab })}`;
  const got = await read(env.target, path, ApiQueue);
  if (!got.ok) return { ok: false as const, text: `${NOT_DONE} ${sayProblem(got.problem)}` };
  const word = wanted.toLowerCase();
  const venues = got.data.venues;
  const hit = venues.find((v) => v.id.toLowerCase() === word || v.name.toLowerCase() === word);
  if (hit !== undefined) return { ok: true as const, value: hit.id };
  const names = venues.map((v) => `${v.name} (${v.id})`).join(", ");
  return {
    ok: false as const,
    text: `${NOT_DONE} no venue "${wanted}" in this tab. The venues: ${names || "none"}.`,
  };
}

async function onScreenLine(
  env: Env,
  product: string,
  tab: string,
  venue: string | null,
  match?: number,
) {
  const parts = [product, tabWord(tab), venue];
  if (match !== undefined) {
    const card = await readCard(env, match);
    parts.push(card.ok ? `thread ${label(card.value)}, match ${match}` : `match ${match}`);
  }
  return `On screen: ${parts.filter((p) => p !== null).join(", ")}.`;
}

type Opening = {
  order: Order;
  product: string;
  tab: string | undefined;
  venue: string | null;
  count: number | undefined;
};

function openOrder(
  product: string,
  tab: string | undefined,
  venue: string | null,
  match: number | undefined,
): Order {
  const order: Order = { kind: "open", product };
  if (tab !== undefined) order.tab = tab;
  if (venue !== null) order.venue = venue;
  if (match !== undefined) order.matchId = match;
  return order;
}

/** The order to send, after checking the product, venue and card the session named. */
async function openingOf(env: Env, a: z.infer<typeof OpenArgs>): Promise<Got<Opening>> {
  const product = await resolveProduct(env, a.product);
  if (!product.ok) return product;
  const tab = a.tab ?? (a.match === undefined ? "review" : undefined);
  let venue: string | null = null;
  if (a.venue !== undefined) {
    const found = await resolveVenue(env, product.value.id, tab ?? "review", a.venue);
    if (!found.ok) return found;
    venue = found.value;
  }
  if (a.match !== undefined) {
    const card = await readCard(env, a.match);
    if (!card.ok) return card;
  }
  const order = openOrder(product.value.id, tab, venue, a.match);
  const counts = product.value.counts;
  const count = counts === null ? undefined : (counts.get(tab ?? "review") ?? 0);
  return { ok: true, value: { order, product: product.value.name, tab, venue, count } };
}

export async function runOpen(env: Env, a: z.infer<typeof OpenArgs>): Promise<string> {
  if (viewApi(env.api) === null) return `${NOT_DONE} ${OLD_PRIFLY}`;
  const opening = await openingOf(env, a);
  if (!opening.ok) return opening.text;
  const { order, product, tab, venue, count } = opening.value;
  const alive = env.hawk.orders.alive(env.session);
  env.hawk.orders.push(env.session, order);
  const held = alive && (screenOf(env)?.dirty ?? false);
  if (!alive) showView(env.api, env.session);
  const counted = tab === undefined || count === undefined ? "" : ` ${countLine(tab, count)}`;
  if (held) {
    return `Sent to the page, but it holds unsaved text on the open reply, so it stays where it is: the person must save or discard that text first, then ask again.${counted}`;
  }
  const where = await onScreenLine(env, product, tab ?? "review", venue, a.match);
  return `Shown beside the chat.${counted}\n${where}`;
}

export async function runProduct(env: Env, a: z.infer<typeof ProductArgs>): Promise<string> {
  const product = await resolveProduct(env, a.product);
  if (!product.ok) return product.text;
  const facts = await apiGet(
    env.target,
    `product/${encodeURIComponent(product.value.id)}`,
    ApiProductFacts,
  );
  return formatFacts(facts);
}

/** What the page says about the card the thread belongs to, as lines for the session. */
async function cardLines(env: Env, matchId: number): Promise<string[]> {
  const card = await readCard(env, matchId);
  const unsaved = await holdsUnsaved(env, matchId);
  const lines = [`Match ${matchId}${card.ok ? `: ${label(card.value)}` : ""}.`];
  if (card.ok) {
    lines.push(`Promo policy: ${policy(card.value)}.`);
    lines.push(card.value.draft === null ? "It has no reply yet." : "It has a reply.");
  }
  if (unsaved) {
    lines.push("The person has typed text for this reply in the page and not saved it.");
  }
  return lines;
}

export async function runThread(env: Env, a: z.infer<typeof ThreadArgs>): Promise<string> {
  const screen = screenOf(env);
  const threadId = a.threadId ?? screen?.threadId ?? null;
  if (threadId === null) return `${NOT_DONE} ${NO_CARD}`;
  const thread = await apiGet(env.target, `thread/${threadId}`, ApiThread);
  const onScreen = screen !== null && screen.threadId === threadId && screen.matchId !== null;
  const head: string[] = [];
  if (onScreen && screen.matchId !== null) {
    head.push(...(await cardLines(env, screen.matchId)));
    if (a.forReply === true) await markWriting(env, screen.matchId);
  }
  return [...head, ...(head.length > 0 ? [""] : []), formatThread(thread)].join("\n");
}

/** The page shows "the session is writing this reply", when that card has none. */
async function markWriting(env: Env, matchId: number): Promise<void> {
  const card = await readCard(env, matchId);
  if (card.ok && card.value.draft === null) env.hawk.markWriting(env.session, matchId);
}
