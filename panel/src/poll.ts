/**
 * Orders from the session: asked of the module about once a second while the
 * page is visible, with this page's own cursor (so two windows both get an
 * order). The module answers from memory only; a freshly loaded page, with no
 * cursor, gets what no page had yet and a way back to where it was.
 */

import type { Channel } from "./channel";

export type Timers = {
  set: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
  visible: () => boolean;
};

export const POLL_MS = 1000;

type Cursor = { epoch: string; after: number };

export class Poller {
  private cursor: Cursor | null = null;
  private handle: unknown = null;
  private running = false;
  private active = false;
  private readonly channel: Channel;
  private readonly deliver: (order: unknown) => void;
  private readonly timers: Timers;
  private readonly onRestart: () => void;

  constructor(
    channel: Channel,
    deliver: (order: unknown) => void,
    timers: Timers,
    onRestart: () => void = () => undefined,
  ) {
    this.onRestart = onRestart;
    this.channel = channel;
    this.deliver = deliver;
    this.timers = timers;
  }

  /** One poll, never two at once. */
  async once(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const query =
        this.cursor === null
          ? ""
          : `?epoch=${encodeURIComponent(this.cursor.epoch)}&after=${this.cursor.after}`;
      const reply = await this.channel.get(`orders${query}`);
      if (reply.ok) this.take(reply.data);
    } finally {
      this.running = false;
    }
  }

  private take(data: unknown): void {
    if (typeof data !== "object" || data === null) return;
    const r = data as { epoch?: unknown; seq?: unknown; orders?: unknown };
    if (typeof r.epoch !== "string" || typeof r.seq !== "number") return;
    const restarted = this.cursor !== null && this.cursor.epoch !== r.epoch;
    this.cursor = { epoch: r.epoch, after: r.seq };
    if (restarted) this.onRestart();
    for (const each of Array.isArray(r.orders) ? r.orders : []) {
      const order = (each as { order?: unknown } | null)?.order;
      if (order !== undefined) this.deliver(order);
    }
  }

  start(): void {
    this.stop();
    const tick = () => {
      this.handle = null;
      if (this.timers.visible()) void this.once().finally(next);
      else next();
    };
    const next = () => {
      if (this.handle === null && this.active) this.handle = this.timers.set(tick, POLL_MS);
    };
    this.active = true;
    tick();
  }

  stop(): void {
    this.active = false;
    if (this.handle !== null) this.timers.clear(this.handle);
    this.handle = null;
  }
}
