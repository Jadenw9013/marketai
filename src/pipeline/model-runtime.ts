import { GiError } from '../domain/errors.js';
import { hashCanonical, sha256Hex } from '../domain/hash.js';
import type { ModelClient, ModelRequest, ModelResponse } from '../analysis/model-types.js';
import { modelCostUsd, modelPrice } from '../policy/prices.js';
import type { PipelineDeps, RunControl } from './context.js';
import type { SpendGuard } from './spend.js';

/** Thrown when a worker tick should stop before starting another model call. */
export class YieldRequested extends Error {
  constructor() {
    super('yield');
  }
}

/** Stored in place of the run's integrity marker (the marker itself is never persisted). */
export const MARKER_REDACTION = '[REDACTED-RUN-MARKER]';

/** Same formula run-analysis uses for its records. */
export function requestHashOf(request: ModelRequest): string {
  return hashCanonical({ role: request.role, attempt: request.attempt, system: sha256Hex(request.system), input: request.input });
}

const CHARS_PER_TOKEN_LOWER_BOUND = 3;

/**
 * Wraps the model client for one assessment run:
 *  - resume: a request identical to one already recorded for this assessment
 *    is answered from the record (not billed or re-recorded);
 *  - spend: worst-case cost (input estimate + max output tokens) is reserved
 *    before a live call and settled from reported usage afterwards;
 *  - control: no new call starts after cancellation or when the tick must yield.
 */
export function runtimeModelClient(params: {
  deps: PipelineDeps;
  assessmentId: string;
  client: ModelClient;
  canary: string;
  spend: SpendGuard;
  control: RunControl;
  /** Serve recorded calls of an interrupted run (default). Evaluations turn this off to get fresh answers. */
  replay?: boolean;
}): ModelClient {
  const { deps, assessmentId, client, canary, spend, control } = params;
  const replay = params.replay ?? true;
  return {
    id: client.id,
    kind: client.kind,
    async complete(request, ctx): Promise<ModelResponse> {
      const hash = requestHashOf(request);
      const recorded = replay ? await deps.store.findModelCall(assessmentId, hash) : null;
      if (recorded) {
        return {
          text: recorded.response_text.split(MARKER_REDACTION).join(canary),
          modelId: recorded.model_id,
          stopReason: recorded.stop_reason,
          usage: { inputTokens: recorded.input_tokens, outputTokens: recorded.output_tokens, estimated: recorded.tokens_estimated },
          costUsd: 0,
          replayed: true,
        };
      }
      if (control.signal.aborted) throw new GiError('CANCELLED', 'The assessment was cancelled.');
      if (control.shouldYield()) throw new YieldRequested();
      if (client.kind === 'stub') return client.complete(request, { ...ctx, signal: control.signal });

      const price = modelPrice(deps.prices, client.id);
      if (!price) throw new GiError('PRICE_UNKNOWN', `No reviewed price for model ${client.id}; refusing to call it.`);
      const inChars = request.system.length + JSON.stringify(request.input).length + 400;
      const worstInputTokens = Math.ceil(inChars / CHARS_PER_TOKEN_LOWER_BOUND);
      const worstUsd = (worstInputTokens * price.inputPerMTok + request.maxOutputTokens * price.outputPerMTok) / 1_000_000;
      const reservation = await spend.reserveRetrying('anthropic', `messages:${request.role}`, `${assessmentId}|model|${hash}`, worstUsd);
      let response: ModelResponse;
      try {
        response = await client.complete(request, { ...ctx, signal: control.signal });
      } catch (err) {
        // The request may have been processed (and billed) before the failure or cancellation:
        // count it at worst case rather than guess.
        await spend.settle(reservation, worstUsd, { error: true, assumed: 'worst_case_after_error_or_cancel' });
        throw err;
      }
      const actual =
        modelCostUsd(deps.prices, response.modelId, {
          inputTokens: response.usage.inputTokens,
          outputTokens: response.usage.outputTokens,
          cacheReadTokens: response.usage.cacheReadTokens,
          cacheWriteTokens: response.usage.cacheWriteTokens,
        }) ?? worstUsd;
      await spend.settle(reservation, actual, {
        model: response.modelId,
        inputTokens: response.usage.inputTokens,
        outputTokens: response.usage.outputTokens,
        cacheReadTokens: response.usage.cacheReadTokens ?? 0,
        stopReason: response.stopReason ?? null,
      });
      return { ...response, costUsd: actual };
    },
  };
}
