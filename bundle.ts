/**
 * The page's code, as Threadhawk serves it (`GET /api/v1/page`: `{version, js,
 * css}`), kept in memory by version. A page load asks for it (`load`): the
 * cache answers while it is younger than a few minutes, else the server is
 * asked again; when the server cannot answer and a bundle is cached, that one
 * is mounted and the page draws its own unreachable state. A page that is
 * open asks `check` with its version: at most every ten minutes the server is
 * asked whether there is a new one, and the answer says so. The page, not this
 * module, decides whether it may reload (it may hold text nobody saved).
 */

import { call, type Problem, problemOf } from "./client";
import type { Target } from "./credentials";
import { ApiPage } from "./schemas";

export const FRESH_MS = 3 * 60_000;
export const CHECK_MS = 10 * 60_000;

type Cached = { version: string; js: string; css: string; at: number; checkedAt: number };

/** What `api/bundle` answers, as data (prifly turns a throw into HTTP 500). */
export type BundleAnswer =
  | { state: "bundle"; version: string; js: string; css: string; stale: boolean }
  | { state: "same" }
  | { state: "newer"; version: string }
  | { state: "problem"; problem: Problem };

export type Targeted = () => Promise<{ target: Target } | { refusal: string }>;

export class BundleCache {
  private cached: Cached | null = null;

  private readonly targetOf: Targeted;
  private readonly now: () => number;

  constructor(targetOf: Targeted, now: () => number = Date.now) {
    this.targetOf = targetOf;
    this.now = now;
  }

  private async fetchPage(): Promise<{ ok: true } | { ok: false; problem: Problem }> {
    const found = await this.targetOf();
    if ("refusal" in found) {
      return { ok: false, problem: { kind: "notSetUp", message: found.refusal, status: 0 } };
    }
    const answer = await call(found.target, "GET", "page");
    const parsed = ApiPage.safeParse(answer.body);
    if (answer.status >= 200 && answer.status <= 299 && parsed.success) {
      const at = this.now();
      this.cached = { ...parsed.data, at, checkedAt: at };
      return { ok: true };
    }
    const problem =
      answer.status >= 200 && answer.status <= 299 ? null : problemOf(found.target, answer);
    return {
      ok: false,
      problem: problem ?? {
        kind: "server",
        message: "Threadhawk's page was not understood.",
        status: answer.status,
      },
    };
  }

  private bundle(c: Cached, stale: boolean): BundleAnswer {
    return { state: "bundle", version: c.version, js: c.js, css: c.css, stale };
  }

  async load(): Promise<BundleAnswer> {
    const c = this.cached;
    if (c !== null && this.now() - c.at < FRESH_MS) return this.bundle(c, false);
    const got = await this.fetchPage();
    if (got.ok && this.cached !== null) return this.bundle(this.cached, false);
    if (!got.ok && c !== null && got.problem.kind !== "notSetUp") return this.bundle(c, true);
    return { state: "problem", problem: got.ok ? unreadable() : got.problem };
  }

  async check(have: string): Promise<BundleAnswer> {
    if (this.cached === null) return await this.load();
    if (this.now() - this.cached.checkedAt >= CHECK_MS) {
      const before = this.cached;
      await this.fetchPage();
      // A failed ask is not asked again for another interval.
      if (this.cached === before) before.checkedAt = this.now();
    }
    const version = this.cached.version;
    return version === have ? { state: "same" } : { state: "newer", version };
  }
}

const unreadable = (): Problem => ({
  kind: "server",
  message: "Threadhawk's page is missing.",
  status: 0,
});
