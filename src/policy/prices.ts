import { readFileSync } from 'node:fs';
import { z } from 'zod';

/**
 * Reviewed provider prices used for worst-case reservations and settlement.
 * Changing a price requires a new version string; usage rows record the
 * version they were computed with.
 */
export const PriceConfigSchema = z.strictObject({
  version: z.string().min(1),
  reviewedAt: z.string(),
  currency: z.literal('USD'),
  models: z.record(
    z.string(),
    z.strictObject({
      inputPerMTok: z.number().nonnegative(),
      outputPerMTok: z.number().nonnegative(),
      cacheReadPerMTok: z.number().nonnegative(),
      cacheWritePerMTok: z.number().nonnegative(),
      source: z.string(),
    }),
  ),
  providers: z.strictObject({
    firecrawl: z.strictObject({ usdPerCredit: z.number().nonnegative(), maxCreditsPerScrape: z.number().int().positive(), maxCreditsPerMap: z.number().int().positive(), note: z.string() }),
    pagespeed_insights: z.strictObject({ usdPerCall: z.number().nonnegative(), note: z.string() }),
    dataforseo: z.strictObject({ worstCaseUsdPerTask: z.number().nonnegative(), note: z.string() }),
  }),
});
export type PriceConfig = z.infer<typeof PriceConfigSchema>;

export function loadPrices(path: string): PriceConfig {
  return PriceConfigSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}

export function modelPrice(prices: PriceConfig, modelId: string) {
  const p = prices.models[modelId];
  if (!p) return null;
  return p;
}

/** Cost of a model call from reported usage. */
export function modelCostUsd(
  prices: PriceConfig,
  modelId: string,
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number },
): number | null {
  const p = modelPrice(prices, modelId);
  if (!p) return null;
  return (
    (usage.inputTokens * p.inputPerMTok +
      usage.outputTokens * p.outputPerMTok +
      (usage.cacheReadTokens ?? 0) * p.cacheReadPerMTok +
      (usage.cacheWriteTokens ?? 0) * p.cacheWritePerMTok) /
    1_000_000
  );
}
