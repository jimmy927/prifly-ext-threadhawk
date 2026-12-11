/**
 * Threadhawk's read-only API answers (its web-server api-routes.ts, GET
 * /api/v1/…), copied from the threadhawk repo's `packages/wire`
 * (protocol-api.ts, protocol-shapes.ts, priority.ts) so this extension does
 * not depend on it. Tolerant on read: unknown fields are ignored and an
 * unknown status or policy word still parses, so a newer Threadhawk never
 * blanks a tool; only the fields the cards show are checked.
 */

import { z } from "zod";

export const MATCH_STATUSES = [
  "judge",
  "rejected",
  "draft",
  "parked",
  "review",
  "approved",
  "posted",
  "skipped",
] as const;
export const QUEUE_SORTS = ["priority", "relevance", "recent"] as const;

const PROMO_POLICIES = ["allowed", "disclosed", "forbidden", "unknown"] as const;
export type PromoPolicy = (typeof PROMO_POLICIES)[number];

/** A policy word, any word this build does not know read as "unknown". */
const PromoPolicyRead = z
  .string()
  .transform(
    (v): PromoPolicy =>
      (PROMO_POLICIES as readonly string[]).includes(v) ? (v as PromoPolicy) : "unknown",
  );

const Instant = z.number().nonnegative();
const OpenValue = z.string().min(1);

export const ProductRow = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  url: z.string(),
  status: OpenValue,
});

export const ApiProducts = z.object({ products: z.array(ProductRow) });
export type ApiProducts = z.infer<typeof ApiProducts>;

export const QueueCard = z.object({
  matchId: z.number().int().positive(),
  source: z.string(),
  threadId: z.number().int().positive(),
  status: OpenValue,
  relevance: z.number().nullable(),
  audience: z.string().nullable(),
  asks: z.string().nullable(),
  fit: z.string().nullable(),
  angle: z.string().nullable(),
  promoPolicy: PromoPolicyRead.nullable(),
  venuePolicy: PromoPolicyRead,
  url: z.string(),
  linkUrl: z.string().nullable(),
  title: z.string(),
  venue: z.string(),
  threadPostedAt: Instant.nullable(),
  lastActivityAt: Instant.nullable(),
  replyCount: z.number().nullable(),
  replyableUntil: Instant.nullable(),
  closedReason: OpenValue.nullable(),
  skipReason: z.string().nullable(),
  postedUrl: z.string().nullable(),
  draft: z.string().nullable(),
  draftOrigin: OpenValue.nullable(),
  draftStaleAt: Instant.nullable(),
  draftFlag: z.string().nullable(),
  priority: z.object({ score: z.number() }),
});
export type QueueCard = z.infer<typeof QueueCard>;

export const ApiQueue = z.object({
  product: z.string().min(1),
  status: OpenValue,
  sort: OpenValue,
  venue: z.string().min(1).nullable(),
  cards: z.array(QueueCard),
  venues: z.array(
    z.object({ id: z.string().min(1), name: z.string(), source: z.string(), n: z.number() }),
  ),
  truncated: z.boolean(),
});
export type ApiQueue = z.infer<typeof ApiQueue>;

export const ApiThread = z.object({
  threadId: z.number().int().positive(),
  fetchStatus: OpenValue.nullable(),
  fetchReason: z.string().nullable(),
  bodyMd: z.string().nullable(),
});
export type ApiThread = z.infer<typeof ApiThread>;

/** Any refusal: 4xx/5xx with a sentence. */
export const ApiProblem = z.object({ ok: z.literal(false), message: z.string() });
