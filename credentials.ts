/**
 * Where Threadhawk is and the token it takes. The dashboard URL is the
 * `baseUrl` setting (default the deployed dashboard). The token is the
 * `apiToken` secret the reader enters in Settings → Extensions → Threadhawk;
 * when that is empty, prifly's vault entry `threadhawk-api` (an api-token
 * entry at level 1) is read once and copied into it. A local dashboard
 * (localhost, 127.0.0.1) runs with auth off and needs no token. The token is
 * never logged, shown or returned.
 */

import type { ExtensionApi } from "@prifly/extension-api";

export const DEFAULT_URL = "https://threadhawk.artemisrec.com";
export const TOKEN_ID = "apiToken";
export const VAULT_ENTRY = "threadhawk-api";

export const NOT_SET_UP =
  "Threadhawk is not set up: enter the API token (THREADHAWK_API_TOKEN) in Settings → Extensions → Threadhawk, or keep it in prifly's vault as the api-token entry `threadhawk-api` at level 1.";

export type Target = { baseUrl: string; token: string | null };

type CredApi = Pick<ExtensionApi, "settings" | "secrets" | "vault" | "log">;

export function baseUrlOf(api: Pick<ExtensionApi, "settings">): string {
  const set = api.settings?.["baseUrl"];
  const given = typeof set === "string" ? set.trim() : "";
  return (given === "" ? DEFAULT_URL : given).replace(/\/+$/, "");
}

/** True for a dashboard on this machine, which runs without auth. */
export function isLocal(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  } catch {
    return false;
  }
}

async function secretToken(api: CredApi): Promise<string> {
  try {
    return ((await api.secrets?.get(TOKEN_ID)) ?? "").trim();
  } catch {
    return "";
  }
}

/** The vault entry's token, copied into the secret; "" when there is none. */
async function vaultToken(api: CredApi): Promise<string> {
  let token: string | null | undefined;
  try {
    token = await api.vault?.read(VAULT_ENTRY);
  } catch (caught) {
    api.log("vault_read_failed", { message: caught instanceof Error ? caught.message : "failed" });
    return "";
  }
  const found = (token ?? "").trim();
  if (found === "" || api.secrets === undefined) return found;
  try {
    await api.secrets.set(TOKEN_ID, found);
    api.log("copied threadhawk-api from the vault into this extension's secrets");
  } catch (caught) {
    api.log("secrets_copy_failed", {
      message: caught instanceof Error ? caught.message : "failed",
    });
  }
  return found;
}

/** Where to call and with what token, or the one sentence that says what to set up. */
export async function readTarget(api: CredApi): Promise<{ target: Target } | { refusal: string }> {
  const baseUrl = baseUrlOf(api);
  const token = (await secretToken(api)) || (await vaultToken(api));
  if (token !== "") return { target: { baseUrl, token } };
  if (isLocal(baseUrl)) return { target: { baseUrl, token: null } };
  return { refusal: NOT_SET_UP };
}
