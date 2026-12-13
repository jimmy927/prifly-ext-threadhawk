/**
 * The status bar's `Threadhawk <n>`: how many threads wait for review over the
 * products that are active (`products?counts=1`). A plain chip, not one that
 * names a manifest panel (that would be drawn as a button without its label):
 * a left click runs the module's `action` where prifly has "status-click",
 * and its menu offers "Open the queue". Refreshed when the extension starts,
 * when its settings change, every five minutes and, debounced, after a write;
 * one request at a time. On a failure, or with no token, the label is plain
 * "Threadhawk", in the warning tone, and says why.
 */

import type { Decoration, ExtensionApi } from "@prifly/extension-api";
import type { Targeted } from "./bundle";
import { call, problemOf, sayProblem } from "./client";
import { ApiProducts } from "./schemas";

export const STATUS_KEY = "queue";
export const CLICK_ACTION = "open";
export const REFRESH_MS = 5 * 60_000;
export const AFTER_WRITE_MS = 2000;

type Counted = { name: string; review: number };

function plural(n: number): string {
  return `${n} ${n === 1 ? "thread" : "threads"} to review`;
}

/** The chip for the counts, or without a number when the server sent none. */
export function okItem(counts: Counted[] | null, click: boolean): Decoration {
  const base = {
    key: STATUS_KEY,
    icon: "message-circle" as const,
    tone: "muted" as const,
    actions: [{ id: CLICK_ACTION, label: "Open the queue" }],
    ...(click ? { click: CLICK_ACTION } : {}),
  };
  if (counts === null) {
    return {
      ...base,
      label: "Threadhawk",
      details: ["Threadhawk is reachable (this server sends no counts)"],
    };
  }
  const total = counts.reduce((sum, each) => sum + each.review, 0);
  const lines = counts
    .filter((each) => each.review > 0)
    .map((each) => `${each.name} ${each.review}`);
  return { ...base, label: `Threadhawk ${total}`, details: [plural(total), ...lines] };
}

export function failedItem(reason: string, click: boolean): Decoration {
  return {
    key: STATUS_KEY,
    icon: "message-circle",
    label: "Threadhawk",
    tone: "warning",
    details: ["Threadhawk cannot be read", reason],
    actions: [{ id: CLICK_ACTION, label: "Open the queue" }],
    ...(click ? { click: CLICK_ACTION } : {}),
  };
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export class Chip {
  private running: Promise<void> | null = null;
  private again = false;
  private interval: ReturnType<typeof setInterval> | null = null;
  private first: ReturnType<typeof setTimeout> | null = null;
  private debounce: ReturnType<typeof setTimeout> | null = null;

  private readonly apiOf: () => ExtensionApi | null;
  private readonly targetOf: Targeted;
  private readonly afterWriteMs: number;

  constructor(apiOf: () => ExtensionApi | null, targetOf: Targeted, afterWriteMs = AFTER_WRITE_MS) {
    this.apiOf = apiOf;
    this.targetOf = targetOf;
    this.afterWriteMs = afterWriteMs;
  }

  /** Refreshes the chip; a call while one is running waits for it and then runs once more. */
  refresh(): Promise<void> {
    if (this.running !== null) {
      this.again = true;
      return this.running;
    }
    this.running = this.once().finally(() => {
      this.running = null;
      if (this.again) {
        this.again = false;
        void this.refresh();
      }
    });
    return this.running;
  }

  private async once(): Promise<void> {
    const api = this.apiOf();
    if (api === null) return;
    const click = (api.features ?? []).includes("status-click");
    let item: Decoration;
    try {
      item = await this.read(click);
    } catch (caught) {
      item = failedItem(oneLine(caught instanceof Error ? caught.message : "failed"), click);
    }
    if (this.apiOf() === api) api.show({}, [item]);
  }

  private async read(click: boolean): Promise<Decoration> {
    const found = await this.targetOf();
    if ("refusal" in found) return failedItem(oneLine(found.refusal), click);
    const answer = await call(found.target, "GET", "products?counts=1");
    const parsed = ApiProducts.safeParse(answer.body);
    const answered = answer.status >= 200 && answer.status <= 299;
    if (answered && !parsed.success)
      return failedItem("Threadhawk's answer was not understood", click);
    if (!answered || !parsed.success) {
      const problem = problemOf(found.target, answer);
      return failedItem(oneLine(sayProblem(problem)), click);
    }
    const active = parsed.data.products.filter((each) => each.status === "active");
    if (active.some((each) => each.counts === undefined)) return okItem(null, click);
    const counts = active.map((each) => ({
      name: each.name,
      review: each.counts?.find((c) => c.status === "review")?.n ?? 0,
    }));
    return okItem(counts, click);
  }

  /** Refreshes after `firstMs` (a negative one: not at all), then every five minutes. */
  start(firstMs: number): void {
    this.stop();
    if (firstMs >= 0) this.first = setTimeout(() => void this.refresh(), firstMs);
    this.interval = setInterval(() => void this.refresh(), REFRESH_MS);
  }

  /** After a write: one refresh once things have been quiet for a moment. */
  soon(): void {
    if (this.debounce !== null) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      this.debounce = null;
      void this.refresh();
    }, this.afterWriteMs);
  }

  stop(): void {
    if (this.interval !== null) clearInterval(this.interval);
    if (this.debounce !== null) clearTimeout(this.debounce);
    if (this.first !== null) clearTimeout(this.first);
    this.first = null;
    this.interval = null;
    this.debounce = null;
  }
}
