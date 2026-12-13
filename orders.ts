/**
 * What the session tells the page, and what the page tells the session.
 *
 * Orders: per prifly session a queue with a rising `seq`, under an `epoch`
 * that lasts as long as this module instance (after an extension restart the
 * page starts over and still gets every new order). The page polls with its
 * own cursor; every open page keeps one, so two windows both get an order. A
 * freshly loaded page (no cursor) gets the orders no page has had yet, once,
 * and, when none of them is an `open`, one `open` built from the session's
 * last on-screen state, so it returns where it was. Polling reads memory only:
 * it never causes a request to Threadhawk.
 *
 * On screen: what the page reports (product, tab, venue, card, unsaved text),
 * kept per session after the frame is gone, never mixed between sessions.
 */

export type Order =
  | { kind: "open"; product: string; tab?: string; venue?: string | null; matchId?: number }
  | { kind: "changed" }
  | { kind: "writing"; matchId: number | null };

export type Sequenced = { seq: number; order: Order };
export type PollAnswer = { epoch: string; seq: number; orders: Sequenced[] };

/** How many orders a session's queue keeps, and how many sessions are kept. */
export const QUEUE_LIMIT = 40;
export const SESSION_LIMIT = 60;
/** A page that polled this recently is on screen (it polls every second). */
export const ALIVE_MS = 2500;

export type OnScreen = {
  product: string | null;
  tab: string;
  venue: string | null;
  matchId: number | null;
  threadId: number | null;
  /** The open reply has text that is not saved. */
  dirty: boolean;
  /** Every card with unsaved text; null from a page that does not send it. */
  unsaved: number[] | null;
};

type Queue = { seq: number; acked: number; items: Sequenced[]; polledAt: number };

/** Keeps `map` to `limit` entries, dropping the longest untouched (the first inserted). */
export function touch<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  map.delete(key);
  map.set(key, value);
  for (const old of [...map.keys()].slice(0, Math.max(0, map.size - limit))) map.delete(old);
}

function newEpoch(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export class Orders {
  readonly epoch = newEpoch();
  private readonly queues = new Map<string, Queue>();
  private readonly screens = new Map<string, OnScreen>();

  private queue(session: string): Queue {
    let q = this.queues.get(session);
    if (q === undefined) q = { seq: 0, acked: 0, items: [], polledAt: 0 };
    touch(this.queues, session, q, SESSION_LIMIT);
    return q;
  }

  /** Queues an order; its number, for `drop`. */
  push(session: string, order: Order): number {
    const q = this.queue(session);
    q.seq += 1;
    q.items.push({ seq: q.seq, order });
    if (q.items.length > QUEUE_LIMIT) q.items.splice(0, q.items.length - QUEUE_LIMIT);
    return q.seq;
  }

  /** Takes an order back out (the open could not be shown after all). */
  drop(session: string, seq: number): void {
    const q = this.queues.get(session);
    if (q !== undefined) q.items = q.items.filter((each) => each.seq !== seq);
  }

  /** Whether a page of this session polled in the last few seconds. */
  alive(session: string, now = Date.now()): boolean {
    const q = this.queues.get(session);
    return q !== undefined && now - q.polledAt <= ALIVE_MS;
  }

  /** The page's poll: `cursor` is what it last saw, null for a fresh page. */
  poll(
    session: string,
    cursor: { epoch: string; seq: number } | null,
    now = Date.now(),
  ): PollAnswer {
    const q = this.queue(session);
    q.polledAt = now;
    if (cursor !== null) {
      // Another epoch: the module restarted and its numbers began again, so the page missed none of these.
      const after = cursor.epoch === this.epoch ? cursor.seq : 0;
      const orders = q.items.filter((each) => each.seq > after);
      // The cursor is what the page says it has received: only that is acknowledged, never what is merely answered.
      if (cursor.epoch === this.epoch) q.acked = Math.max(q.acked, after);
      return { epoch: this.epoch, seq: q.seq, orders };
    }
    const pending = q.items.filter((each) => each.seq > q.acked);
    const orders = [...pending];
    if (!pending.some((each) => each.order.kind === "open")) {
      const back = this.returnOrder(session);
      if (back !== null) orders.unshift({ seq: q.seq, order: back });
    }
    // Not acknowledged yet: the page's next poll, with its cursor, does that. A frame that dies first loses nothing.
    return { epoch: this.epoch, seq: q.seq, orders };
  }

  /** An `open` that puts a fresh page back where the session's last one was. */
  private returnOrder(session: string): Order | null {
    const s = this.screens.get(session);
    if (s === undefined || s.product === null) return null;
    const order: Order = { kind: "open", product: s.product, tab: s.tab, venue: s.venue };
    if (s.matchId !== null) order.matchId = s.matchId;
    return order;
  }

  setScreen(session: string, screen: OnScreen): void {
    touch(this.screens, session, screen, SESSION_LIMIT);
  }

  screen(session: string): OnScreen | null {
    return this.screens.get(session) ?? null;
  }
}

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const id = (v: unknown): number | null =>
  typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;

/** What the page reported, read tolerantly: a field of the wrong type is its empty value. */
export function parseScreen(raw: unknown): OnScreen | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const list = Array.isArray(r["unsaved"])
    ? [...new Set((r["unsaved"] as unknown[]).map(id).filter((n): n is number => n !== null))]
        .sort((a, b) => a - b)
        .slice(0, 500)
    : null;
  return {
    product: str(r["product"]),
    tab: str(r["tab"]) ?? "review",
    venue: str(r["venue"]),
    matchId: id(r["matchId"]),
    threadId: id(r["threadId"]),
    dirty: r["dirty"] === true,
    unsaved: list,
  };
}

/** Whether `matchId` has unsaved text on a page's own report. */
export function hasUnsaved(screen: OnScreen, matchId: number): boolean {
  if (screen.unsaved !== null) return screen.unsaved.includes(matchId);
  return screen.dirty && screen.matchId === matchId;
}

/** A page's poll cursor from a request's query, null for a fresh page. */
export function cursorOf(query: Record<string, string>): { epoch: string; seq: number } | null {
  const epoch = query["epoch"];
  const seq = Number(query["after"]);
  if (epoch === undefined || epoch === "" || !Number.isInteger(seq) || seq < 0) return null;
  return { epoch, seq };
}
