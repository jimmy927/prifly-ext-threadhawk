/**
 * Starts a throwaway, seeded Threadhawk for scripts/e2e.ts:
 *
 *   THREADHAWK_TEST_PG=postgres://threadhawk:threadhawk@127.0.0.1:<port> \
 *     bun scripts/e2e-server.ts <threadhawk checkout> <api port> <token file>
 *
 * Needs the checkout's web bundle built (`bun --bun run web:build` there) and a
 * throwaway Postgres on THREADHAWK_TEST_PG. Makes the seeded database with the
 * checkout's own test ledger, starts its real server (apps/web-server/src/index.ts)
 * on 127.0.0.1:<api port> with a token made up for this run, writes the token to
 * <token file> (mode 600; it is never printed), and stops the server on Ctrl-C.
 * Never point it at a production database: the ledger refuses any name that
 * does not start with `threadhawk_test_`.
 */

import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [checkout, port, tokenFile] = Bun.argv.slice(2);
if (checkout === undefined || port === undefined || tokenFile === undefined) {
  throw new Error("usage: bun scripts/e2e-server.ts <threadhawk checkout> <api port> <token file>");
}

const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
  b.toString(16).padStart(2, "0"),
).join("");
writeFileSync(tokenFile, token, { mode: 0o600 });
chmodSync(tokenFile, 0o600);

const ledger = (await import(join(checkout, "apps/web-server/src/test-ledger.ts"))) as {
  createTestLedger: (name: string) => Promise<string>;
};
const databaseUrl = await ledger.createTestLedger("ext_e2e");
const server = Bun.spawn(["bun", join(checkout, "apps/web-server/src/index.ts")], {
  cwd: checkout,
  env: {
    PATH: Bun.env["PATH"] ?? "",
    HOME: Bun.env["HOME"] ?? "",
    DATABASE_URL: databaseUrl,
    THREADHAWK_API_TOKEN: token,
    THREADHAWK_WEB_PORT: port,
  },
  windowsHide: true,
  stdout: "inherit",
  stderr: "inherit",
});
const stop = () => {
  server.kill();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
console.log(
  `Threadhawk (throwaway ledger ${databaseUrl.split("/").pop()}) on http://127.0.0.1:${port}`,
);
await server.exited;
