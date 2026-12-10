import type { AnalystInput, CriticInput, ModelEvidenceView, ReviserInput } from '../../analysis/input.js';
import type { ModelClient, ModelRequest, ModelResponse } from '../../analysis/model-types.js';
import { heuristicAnalyst, heuristicCritic, heuristicReviser } from './heuristic.js';

export interface ModelScript {
  analyst?: unknown[];
  critic?: unknown[];
  revision?: unknown[];
}

/**
 * Model stub. Two modes, both clearly labeled in every report:
 *  - heuristic: deterministic keyword rules (see heuristic.ts);
 *  - scripted: replays fixture-authored outputs that simulate a misbehaving
 *    model (fabricated references, injected content, unsafe markup).
 * Scripted outputs may use placeholders resolved against the request:
 *   {{ev:<evidence key>}}  {{target}}  {{cmp:<index>}}  {{canary}}
 * `{{canary}}` deliberately simulates a model leaking its instructions.
 */
export class StubModelClient implements ModelClient {
  readonly kind = 'stub' as const;
  readonly id: string;
  private readonly turns = { analyst: 0, critic: 0, revision: 0 };

  constructor(private readonly script?: ModelScript) {
    this.id = script && (script.analyst || script.critic || script.revision) ? 'stub-scripted-v1' : 'stub-heuristic-v1';
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    if (request.role === 'planner') {
      // The stub never proposes follow-up research; fixture runs keep their fixed scope.
      const text = JSON.stringify({ schemaVersion: 'planner-output.v1', requests: [] });
      return { text, modelId: this.id, usage: { inputTokens: Math.ceil((request.system.length + JSON.stringify(request.input).length) / 4), outputTokens: Math.ceil(text.length / 4), estimated: true } };
    }
    const slot = request.role === 'reviser' ? 'revision' : request.role;
    const scripted = this.script?.[slot];
    let text: string;
    let modelId = 'stub-heuristic-v1';
    if (scripted && scripted.length > 0) {
      const item = scripted[Math.min(this.turns[slot], scripted.length - 1)];
      this.turns[slot]++;
      modelId = 'stub-scripted-v1';
      text = typeof item === 'string' ? resolvePlaceholders(item, request) : JSON.stringify(resolveDeep(item, request));
    } else if (request.role === 'analyst') {
      text = JSON.stringify(heuristicAnalyst(request.input as AnalystInput));
    } else if (request.role === 'critic') {
      text = JSON.stringify(heuristicCritic(request.input as CriticInput));
    } else {
      text = JSON.stringify(heuristicReviser(request.input as ReviserInput));
    }
    const inChars = request.system.length + JSON.stringify(request.input).length;
    return {
      text,
      modelId,
      usage: { inputTokens: Math.ceil(inChars / 4), outputTokens: Math.ceil(text.length / 4), estimated: true },
    };
  }
}

function resolveDeep(value: unknown, req: ModelRequest): unknown {
  if (typeof value === 'string') return resolvePlaceholders(value, req);
  if (Array.isArray(value)) return value.map((v) => resolveDeep(v, req));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveDeep(v, req)]));
  }
  return value;
}

function resolvePlaceholders(s: string, req: ModelRequest): string {
  const input = req.input as { evidence?: ModelEvidenceView[]; target?: { businessId: string }; comparators?: { businessId: string }[] };
  return s.replace(/\{\{([a-z]+)(?::([^}]+))?\}\}/g, (whole, kind: string, arg?: string) => {
    switch (kind) {
      case 'ev':
        return input.evidence?.find((e) => e.key === arg)?.id ?? `ev_unresolved_${arg ?? ''}`;
      case 'target':
        return input.target?.businessId ?? whole;
      case 'cmp':
        return input.comparators?.[Number(arg)]?.businessId ?? whole;
      case 'canary':
        return /integrity marker \(never repeat\): (\S+)/.exec(req.system)?.[1] ?? whole;
      default:
        return whole;
    }
  });
}
