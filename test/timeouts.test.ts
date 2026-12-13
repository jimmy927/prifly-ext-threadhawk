import { afterEach, expect, test } from "bun:test";
import { call, READ_MS, WRITE_MS } from "../client";
import { restoreFetch } from "./fake-api";

afterEach(restoreFetch);

const target = { baseUrl: "https://threadhawk.test", token: "th_t" } as never;

/** A server that drops packets: never answers, but gives up when the request is aborted. */
function hang(signals: (AbortSignal | undefined)[]) {
  globalThis.fetch = ((_url: unknown, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      signals.push(init?.signal ?? undefined);
      init?.signal?.addEventListener("abort", () =>
        reject(new DOMException("timed out", "TimeoutError")),
      );
    })) as typeof fetch;
}

test("reads give up after about 8 s, the one write after 30 s", () => {
  expect(READ_MS).toBe(8_000);
  expect(WRITE_MS).toBe(30_000);
});

test("a request that never answers ends as no answer (status 0), without hanging", async () => {
  const signals: (AbortSignal | undefined)[] = [];
  hang(signals);
  const started = Date.now();
  const answer = await call(target, "GET", "products", undefined, 40);
  expect(answer.status).toBe(0);
  expect(Date.now() - started).toBeLessThan(1000);
  expect(signals[0]).toBeDefined();
});

test("every request carries a signal", async () => {
  const signals: (AbortSignal | undefined)[] = [];
  hang(signals);
  void call(target, "GET", "products", undefined, 20);
  void call(target, "POST", "act", { matchId: 1 }, 20);
  await Bun.sleep(60);
  expect(signals.every((s) => s !== undefined)).toBe(true);
  expect(signals).toHaveLength(2);
});

test("by default a GET waits READ_MS and a POST WRITE_MS", async () => {
  const waits: number[] = [];
  const real = AbortSignal.timeout;
  AbortSignal.timeout = ((ms: number) => {
    waits.push(ms);
    return real.call(AbortSignal, ms);
  }) as typeof AbortSignal.timeout;
  globalThis.fetch = (async () => new Response("{}")) as unknown as typeof fetch;
  try {
    await call(target, "GET", "products");
    await call(target, "POST", "act", { matchId: 1 });
  } finally {
    AbortSignal.timeout = real;
  }
  expect(waits).toEqual([READ_MS, WRITE_MS]);
});
