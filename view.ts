/**
 * The Threadhawk page in a session's App tab, beside the chat (`sessionViews`
 * in the manifest, prifly's `api.showSessionView`, feature "session-views").
 * Showing it remakes the frame, which destroys text nobody saved, so it is
 * shown only when no page of the session is alive; an open that reaches a live
 * page goes as an order (orders.ts).
 */

import type { ExtensionApi } from "@prifly/extension-api";

/** The manifest's id for the view; no panel of the extension has it. */
export const VIEW_ID = "queue";

export const OLD_PRIFLY =
  "This prifly cannot show Threadhawk beside the chat. Update prifly to see it; the threadhawk_* tools still work.";

export type ViewApi = { show(sessionId: string): void };

/** The session view call of prifly's `api`, or null when this prifly has none. */
export function viewApi(api: ExtensionApi): ViewApi | null {
  if (!(api.features ?? []).includes("session-views")) return null;
  const show = api.showSessionView;
  if (typeof show !== "function") return null;
  return { show: (sessionId) => show.call(api, sessionId, VIEW_ID, {}) };
}

/** Shows the view in `session`; a failure is logged and answered false, never thrown. */
export function showView(api: ExtensionApi, session: string): boolean {
  const views = viewApi(api);
  if (views === null) return false;
  try {
    views.show(session);
    return true;
  } catch (caught) {
    api.log("session-view-failed", { error: caught instanceof Error ? caught.message : "failed" });
    return false;
  }
}
