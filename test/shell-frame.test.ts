import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Channel } from "../panel/src/channel";
import { makeHost } from "../panel/src/host";
import type { UnsavedSync } from "../panel/src/unsaved";
import { barsHtml, Painter } from "../panel/src/words";

describe("the host after an extension restart", () => {
  test("resend gives the last on-screen report again", () => {
    const posted: unknown[] = [];
    const channel = new Channel(
      async () => new Response("{}"),
      () => undefined,
    );
    const sync = { load: async () => [], save: async () => undefined } as unknown as UnsavedSync;
    const host = makeHost(channel, sync, {
      post: () => undefined,
      seen: (o) => void posted.push(o),
    });
    host.resend();
    const screen = {
      product: "p",
      tab: "review",
      venue: null,
      matchId: 4,
      threadId: 5,
      dirty: false,
      unsaved: [],
    };
    host.onScreen(screen as never);
    host.resend();
    expect(posted.filter((o) => JSON.stringify(o).includes('"matchId":4')).length).toBeGreaterThan(
      0,
    );
  });
});

describe("the bars", () => {
  test("a repaint with the same html does not write, so the Reload button survives", () => {
    const painter = new Painter();
    const writes: string[] = [];
    const write = (html: string) => void writes.push(html);
    expect(painter.paint(barsHtml({ stopped: false, newer: true }, true), write)).toBe(true);
    expect(painter.paint(barsHtml({ stopped: false, newer: true }, true), write)).toBe(false);
    expect(painter.paint(barsHtml({ stopped: false, newer: false }, true), write)).toBe(true);
    expect(writes).toHaveLength(2);
  });
});

describe("style.css", () => {
  const css = readFileSync(join(import.meta.dir, "..", "panel", "style.css"), "utf8");
  test("declares no custom property without the --th-shell- prefix", () => {
    const declared = [...css.matchAll(/(^|[;{\s])(--[a-z0-9-]+)\s*:/g)].map((m) => m[2] ?? "");
    expect(declared.length).toBeGreaterThan(0);
    expect(declared.filter((n) => !n.startsWith("--th-shell-"))).toEqual([]);
  });
  test("sets no page-wide font, background or colour on html or body beyond the layout", () => {
    const bodyRules = [...css.matchAll(/(?:^|\})\s*(html[^{]*|body[^{]*)\{([^}]*)\}/g)];
    for (const [, , decls] of bodyRules) {
      expect(decls).not.toMatch(/(^|;)\s*(font|font-family|background|background-color|color)\s*:/);
    }
  });
  test("the height chain fills the frame and hidden still hides the page", () => {
    expect(css).toMatch(/html\s*,\s*body\s*\{[^}]*height:\s*100%/);
    expect(css).toMatch(/body\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column/s);
    expect(css).toMatch(/#page\s*\{[^}]*flex:\s*1[^}]*min-height:\s*0/s);
    expect(css).toMatch(/#page\[hidden\]/);
    expect(css).toMatch(/overflow:\s*hidden/);
  });
});
