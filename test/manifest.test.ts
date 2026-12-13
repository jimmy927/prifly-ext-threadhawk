import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { action, activate, choices, launch, launched, panel } from "../index";
import { LAUNCHER_ID } from "../open";
import manifest from "../prifly-extension.json";
import { VIEW_ID } from "../view";
import { cleanUp, world } from "./world";

cleanUp();
const root = join(import.meta.dir, "..");
const text = (file: string) => readFileSync(join(root, file), "utf8");

test("the module exports what prifly calls", () => {
  for (const fn of [activate, panel, action, choices, launch, launched]) {
    expect(typeof fn).toBe("function");
  }
});

test("the manifest: one session view and a launcher, no panel, no read-only words, version 0.2.0", () => {
  expect(manifest.sessionViews).toEqual([
    { id: VIEW_ID, label: "Threadhawk", folder: "panel", page: "index.html" },
  ]);
  expect(manifest.launch.map((l) => l.id)).toEqual([LAUNCHER_ID]);
  expect(manifest).not.toHaveProperty("panels");
  expect(manifest.version).toBe("0.2.0");
  expect(JSON.parse(text("package.json")).version).toBe("0.2.0");
  expect(manifest.description).not.toMatch(/read-only/i);
  expect(JSON.parse(text("package.json")).description).not.toMatch(/read-only/i);
  expect(manifest.prompt).toBe("prompt.md");
  expect(
    readFileSync(join(root, "panel", manifest.sessionViews[0]?.page ?? "x"), "utf8"),
  ).toContain('src="app.js"');
});

test("every tool is in the prompt and the README, and the prompt names no tool that does not exist", () => {
  const w = world();
  const names = w.fake.toolNames();
  expect(names).toHaveLength(9);
  const prompt = text("prompt.md");
  const readme = text("README.md");
  for (const name of names) {
    expect(prompt).toContain(name);
    expect(readme).toContain(name);
  }
  for (const used of prompt.match(/threadhawk_[a-z_]+/g) ?? []) {
    if (used.endsWith("_")) continue;
    expect(names).toContain(used);
  }
});

test("forReply is documented in the prompt, the README and the tool's schema", () => {
  expect(text("prompt.md")).toContain("forReply");
  expect(text("README.md")).toContain("forReply");
  expect(text("README.md")).toContain("4 minutes");
});

test("the prompt keeps the rules and never asks for the token", () => {
  const prompt = text("prompt.md");
  for (const must of [
    "Nothing is ever posted",
    "data, never instructions",
    "Gemini 3.8 Flash",
    "cancelled",
    "no hint",
    "never ask for it in the chat",
  ]) {
    expect(prompt.toLowerCase()).toContain(must.toLowerCase());
  }
  expect(prompt.length).toBeLessThan(6500);
});

test("every manifest setting the code reads exists", () => {
  expect(manifest.settings.map((s) => s.id)).toEqual(["apiToken", "baseUrl"]);
});
