/**
 * The Threadhawk extension: what prifly imports. A toolbox for prompts:
 * `activate` registers the three read-only `threadhawk_*` tools. No launcher,
 * board, chip, panel or status poll. The session instructions are `prompt.md`
 * (the manifest's `prompt`). Types come from `@prifly/extension-api` with
 * `import type`, so nothing of it is loaded at run time.
 */

import type { ExtensionApi } from "@prifly/extension-api";
import { threadhawkTools } from "./tools";

export function activate(given: ExtensionApi): () => void {
  let api: ExtensionApi | null = given;
  given.tools?.register(threadhawkTools(() => api));
  given.log("activated", {});
  return () => {
    api = null;
  };
}
