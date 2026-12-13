/**
 * The host the Threadhawk page is mounted with (its `PluginHost`, from
 * Threadhawk's apps/web/src/plugin/host.ts): its reads and its one write go to
 * the extension, which adds the token; quotes go to prifly's message box; what
 * is on screen goes to the extension so the session's tools know "this thread".
 */

import type { Channel } from "./channel";
import type { UnsavedSync } from "./unsaved";

export type HostAnswer = { status: number; body: unknown };

export type PluginHost = {
  get(path: string): Promise<HostAnswer>;
  act(body: unknown): Promise<HostAnswer>;
  quote(text: string): void;
  onScreen(screen: unknown): void;
  onOrder(listener: (order: unknown) => void): () => void;
  loadUnsaved(): Promise<unknown>;
  saveUnsaved(matchId: number, kept: { text: string; seen: string | null } | null): Promise<void>;
};

export const QUOTE_LIMIT = 500;

/** What prifly's message box is told: one trimmed line of at most 500 characters, or nothing. */
export function quoteMessage(text: unknown): { type: "prifly-quote"; text: string } | null {
  if (typeof text !== "string") return null;
  const trimmed = text.trim().slice(0, QUOTE_LIMIT).trim();
  return trimmed === "" ? null : { type: "prifly-quote", text: trimmed };
}

function answerOf(data: unknown): HostAnswer {
  const r = typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {};
  return { status: typeof r["status"] === "number" ? r["status"] : 0, body: r["body"] ?? null };
}

type Hooks = {
  post: (message: unknown) => void;
  seen: (screen: unknown) => void;
};

export function makeHost(
  channel: Channel,
  sync: UnsavedSync,
  hooks: Hooks,
): PluginHost & {
  /** An order arrived: given to every listener, or kept until there is one. */
  deliver(order: unknown): void;
  /** Tells the extension again what is on screen (after it restarted and forgot). */
  resend(): void;
} {
  const listeners = new Set<(order: unknown) => void>();
  const early: unknown[] = [];
  // What is on screen is sent one call after another, so an older report never lands last.
  let sending: Promise<unknown> = Promise.resolve();
  let latest: unknown = null;
  const report = (screen: unknown) => {
    sending = sending.then(() => channel.post("screen", screen)).catch(() => undefined);
  };
  return {
    async get(path) {
      const reply = await channel.post("get", { path });
      return reply.ok ? answerOf(reply.data) : { status: 0, body: null };
    },
    async act(body) {
      const reply = await channel.post("act", { body });
      return reply.ok ? answerOf(reply.data) : { status: 0, body: null };
    },
    quote(text) {
      const message = quoteMessage(text);
      if (message !== null) hooks.post(message);
    },
    onScreen(screen) {
      hooks.seen(screen);
      latest = screen;
      report(screen);
    },
    onOrder(listener) {
      listeners.add(listener);
      for (const order of early.splice(0)) listener(order);
      return () => void listeners.delete(listener);
    },
    resend() {
      if (latest !== null) report(latest);
    },
    loadUnsaved: () => sync.load(),
    saveUnsaved: (matchId, kept) => sync.save(matchId, kept),
    deliver(order) {
      if (listeners.size === 0) early.push(order);
      for (const listener of listeners) listener(order);
    },
  };
}
