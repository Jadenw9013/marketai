import { z } from 'zod';

/**
 * The only interface between the pipeline and a model. A request carries fixed
 * instructions and bounded evidence. There is deliberately no `tools` field:
 * the strict schema rejects any attempt to attach tools, so the analyst and
 * critic cannot fetch, run commands, send messages, or change approval state.
 */
export const ModelRequestSchema = z.strictObject({
  role: z.enum(['analyst', 'critic', 'reviser', 'planner']),
  attempt: z.number().int().min(1).max(6),
  system: z.string().max(20_000),
  input: z.unknown(),
  responseFormat: z.literal('json'),
  maxOutputTokens: z.number().int().min(1).max(32000),
});
export type ModelRequest = z.infer<typeof ModelRequestSchema>;
export type ModelRole = ModelRequest['role'];

export interface ModelResponse {
  text: string;
  modelId: string;
  usage: { inputTokens: number; outputTokens: number; estimated: boolean; cacheReadTokens?: number; cacheWriteTokens?: number };
  /** Provider stop reason (e.g. end_turn, max_tokens, refusal); null for stubs. */
  stopReason?: string | null;
  costUsd?: number;
  /** Served from the recorded call of an interrupted run; not billed again and not re-recorded. */
  replayed?: boolean;
}

export interface ModelClient {
  readonly id: string;
  readonly kind: 'stub' | 'live';
  /** Output schema (JSON Schema) for the role; a live client constrains decoding with it. */
  complete(request: ModelRequest, ctx?: { signal?: AbortSignal; outputSchema?: Record<string, unknown> }): Promise<ModelResponse>;
}
