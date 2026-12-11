/**
 * The MCP tools every session sees as `mcp__prifly__threadhawk_*`. All three
 * only read: nothing here approves, skips or posts; the review queue changes
 * only in Threadhawk's dashboard.
 */

import type { ExtensionApi, ExtensionTool } from "@prifly/extension-api";
import { z } from "zod";
import { getProducts, getQueue, getThread } from "./client";
import { readTarget, type Target } from "./credentials";
import { formatProducts, formatQueue, formatThread } from "./format";
import { MATCH_STATUSES, QUEUE_SORTS } from "./schemas";

type Spec<A> = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  args: z.ZodType<A>;
  run: (target: Target, args: A) => Promise<string>;
};

const QueueArgs = z.object({
  product: z.string().trim().min(1),
  status: z.enum(MATCH_STATUSES).default("review"),
  sort: z.enum(QUEUE_SORTS).default("priority"),
  venue: z.string().trim().min(1).optional(),
  offset: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const ThreadArgs = z.object({ threadId: z.coerce.number().int().positive() });

const productsSpec: Spec<object> = {
  name: "threadhawk_products",
  description:
    "List the products Threadhawk finds threads for (id, name, status, url). Use an id as `product` in threadhawk_queue. Read-only.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  args: z.object({}),
  run: async (target) => formatProducts(await getProducts(target)),
};

const queueSpec: Spec<z.infer<typeof QueueArgs>> = {
  name: "threadhawk_queue",
  description:
    "Read one tab of a product's review queue, the cards the dashboard's Review tab shows: thread title, match and thread ids, venue, dates, reply window, promo policy, priority, what the poster asks, the fit, the suggested angle and the draft reply. Read-only.",
  inputSchema: {
    type: "object",
    properties: {
      product: {
        type: "string",
        description: "Product id, from threadhawk_products (e.g. live-conquest).",
      },
      status: {
        type: "string",
        enum: [...MATCH_STATUSES],
        description: "Which tab; review (the default) is 'To review'.",
      },
      sort: {
        type: "string",
        enum: [...QUEUE_SORTS],
        description: "priority (the default) = most worth answering first.",
      },
      venue: { type: "string", description: "One venue's id only (the queue lists them)." },
      offset: { type: "number", description: "Skip this many cards (default 0)." },
      limit: { type: "number", description: "At most this many cards, 1–100 (default 20)." },
    },
    required: ["product"],
    additionalProperties: false,
  },
  args: QueueArgs,
  run: async (target, a) => {
    const q = await getQueue(target, {
      product: a.product,
      status: a.status,
      sort: a.sort,
      venue: a.venue ?? null,
    });
    return formatQueue(q, { offset: a.offset, limit: a.limit });
  },
};

const threadSpec: Spec<z.infer<typeof ThreadArgs>> = {
  name: "threadhawk_thread",
  description:
    "Read a thread's whole stored body as Markdown (the post and its replies), by the thread id a queue card names. Read-only.",
  inputSchema: {
    type: "object",
    properties: { threadId: { type: "number", description: "The card's thread id." } },
    required: ["threadId"],
    additionalProperties: false,
  },
  args: ThreadArgs,
  run: async (target, a) => formatThread(await getThread(target, a.threadId)),
};

function makeTool<A>(apiOf: () => ExtensionApi | null, spec: Spec<A>): ExtensionTool {
  return {
    name: spec.name,
    description: spec.description,
    inputSchema: spec.inputSchema,
    async call(args) {
      const api = apiOf();
      if (api === null) return "The Threadhawk extension is not ready yet; try again shortly.";
      const parsed = spec.args.safeParse(args);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const where = issue === undefined ? "" : `${issue.path.join(".")}: ${issue.message}`;
        throw new Error(`${spec.name}: bad arguments (${where}).`);
      }
      const found = await readTarget(api);
      if ("refusal" in found) return found.refusal;
      return await spec.run(found.target, parsed.data);
    },
  };
}

export function threadhawkTools(api: () => ExtensionApi | null): ExtensionTool[] {
  return [makeTool(api, productsSpec), makeTool(api, queueSpec), makeTool(api, threadSpec)];
}
