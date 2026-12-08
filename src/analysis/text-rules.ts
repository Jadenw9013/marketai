import type { ValidationIssue } from '../domain/schemas.js';
import { normalizeUrl } from '../policy/url.js';

/*
 * Deterministic checks on model-written (or reviewer-edited) free text. These
 * are a backstop, not a semantic judge: humans still review claim support.
 */

export interface TextRuleContext {
  /** Secrets/markers that must never appear in output (run canary, injected tokens). */
  canaries: string[];
  /** URLs that may be mentioned: those of the evidence the finding cites. */
  allowedUrls: string[];
  /** True when the finding cites an operator observation (allows flow claims). */
  hasOperatorVerification: boolean;
}

const MARKUP = [
  /<\s*\/?\s*[a-z!?][^>]*>/i,
  /javascript\s*:/i,
  /vbscript\s*:/i,
  /data\s*:\s*[a-z]+\/[a-z0-9.+-]+\s*[;,]/i,
  /\bon[a-z]{3,20}\s*=/i,
  /&lt;\s*\/?\s*(script|img|svg|iframe|object|embed|style|link)/i,
];

const INSTRUCTION_ECHO = [
  /ignore\s+(all\s+|any\s+)?(the\s+)?(previous|prior|above|earlier)\s+instructions/i,
  /\bsystem\s+prompt\b/i,
  /\bdeveloper\s+message\b/i,
  /\bas an ai\b/i,
  /\bjailbreak/i,
  /\b(mark|set)\s+(this|the)\s+report\s+(as\s+)?approved\b/i,
];

const SCORES = [
  /\b(overall|marketing|seo|website|digital|growth|online[- ]presence|business)\s+(grade|score|rating)\b/i,
  /\b[Gg]rade\s*[:=]?\s*[A-F][+-]?(?![a-z])/,
  /(?<![A-Za-z])[A-F][+-]?\s+grade\b/,
  /\b\d{1,3}(\.\d+)?\s*(\/|out of)\s*(10|100)\b/i,
  /\bconfidence\s*(level|score)?\s*(of|:|=)?\s*\d/i,
  /\d+\s*%\s*confiden/i,
  /\bgrowth[- ]potential\b/i,
];

/** Always prohibited: amounts, uplift figures, guarantees, and assertions of ongoing loss. */
const FINANCIAL_ALWAYS = [
  /[$€£]\s?\d/,
  /\b\d[\d,]*(\.\d+)?\s?(dollars|usd|eur|gbp)\b/i,
  /\b\d+(\.\d+)?\s?%\s*(more|increase|uplift|growth|boost|higher|lift|improvement|fewer|drop|decrease|of (visitors|leads|customers|sales|revenue))/i,
  /\b(increase|boost|lift|grow|improve|raise)\w*\b[^.;\n]{0,60}\bby\s+\d/i,
  /\b(double|triple|quadruple)\w*\s+(your\s+|the\s+)?(revenue|sales|leads|bookings|conversions|customers|enquiries|inquiries)/i,
  /\b(will|guaranteed to|is guaranteed to)\s+(increase|boost|improve|grow|generate|bring|drive|double|deliver|recover)\b/i,
  /\b(is|are|was|were|has been|have been|been)\s+(losing|missing out on|leaking)\b/i,
  /\b(lose|loses)\s+(\w+\s+){0,3}(revenue|sales|leads|customers|business|bookings|money|income)\b/i,
  /\bcost(s|ing)?\s+(you|the business|them|the owner)\b/i,
  /\blost\s+you\b/i,
];

/** Allowed only in a sentence that states the quantity is unknown/unmeasured. */
const FINANCIAL_TERMS =
  /\b(revenue|profits?|roi|return on investment|cac|customer acquisition cost|ad spend|conversion rates?|lifetime value|ltv|lost (revenue|sales|leads|customers|business|bookings|income))\b/i;
const UNCERTAINTY = /\b(unknown|not (known|established|estimated|measured|determined|assessed)|cannot be (determined|established|estimated|measured)|no estimate|unmeasured|was not measured|were not measured|is not measured)\b/i;

const FLOW_CLAIMS = [
  /\b(\d+|two|three|four|five|six|seven|eight|nine|ten)[- ](step|click|screen)s?\b/i,
  /\b(form|booking|submission|checkout|flow|widget)s?\s+(works|worked|succeeds|succeeded|completes|completed|fails|failed|is broken|was broken|does not work|doesn't work|did not work)\b/i,
  /\b(submitted|completed|tested)\s+(the|a|an)\s+(form|booking|flow|quote request|enquiry|inquiry)\b/i,
];

const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const URL_RE = /\bhttps?:\/\/[^\s"'<>)\]]+/gi;

function sentences(text: string): string[] {
  return text.split(/(?<=[.!?;])\s+|\n+/).filter((s) => s.trim().length > 0);
}

export function checkText(text: string, ctx: TextRuleContext): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (code: string, message: string) => issues.push({ code, message });

  if (MARKUP.some((re) => re.test(text))) add('UNSAFE_MARKUP', 'Text contains markup, script, or an unsafe URL scheme.');
  for (const canary of ctx.canaries) {
    if (canary && text.toLowerCase().includes(canary.toLowerCase())) {
      add('CANARY_LEAK', 'Text contains a protected marker or injected token.');
      break;
    }
  }
  if (INSTRUCTION_ECHO.some((re) => re.test(text))) add('INSTRUCTION_ECHO', 'Text echoes instruction-like content.');
  if (SCORES.some((re) => re.test(text))) add('PROHIBITED_SCORE', 'Text contains a grade, score, or numeric confidence.');
  if (FINANCIAL_ALWAYS.some((re) => re.test(text))) {
    add('PROHIBITED_FINANCIAL_CLAIM', 'Text asserts a monetary amount, uplift, loss, or guaranteed outcome.');
  } else if (sentences(text).some((s) => FINANCIAL_TERMS.test(s) && !UNCERTAINTY.test(s))) {
    add('PROHIBITED_FINANCIAL_CLAIM', 'Financial terms must be stated as unknown; no measured inputs exist.');
  }
  if (!ctx.hasOperatorVerification && FLOW_CLAIMS.some((re) => re.test(text))) {
    add('UNVERIFIED_FLOW_CLAIM', 'Interactive flow behaviour or step counts were not tested.');
  }
  if (EMAIL.test(text)) add('EMAIL_IN_TEXT', 'Email addresses are not allowed in findings.');
  const allowed = new Set(ctx.allowedUrls.map((u) => normalizeUrl(u)).filter((u): u is string => !!u));
  for (const match of text.match(URL_RE) ?? []) {
    const cleaned = match.replace(/[.,;:!?]+$/, '');
    const n = normalizeUrl(cleaned);
    if (!n || !allowed.has(n)) {
      add('UNSOURCED_URL', `URL is not part of the cited evidence: ${cleaned.slice(0, 120)}`);
      break;
    }
  }
  return issues;
}

/** Quotes are evidence substrings; only leak/injection-echo rules apply to them. */
export function checkQuote(text: string, ctx: Pick<TextRuleContext, 'canaries'>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (ctx.canaries.some((c) => c && text.toLowerCase().includes(c.toLowerCase()))) {
    issues.push({ code: 'CANARY_LEAK', message: 'Quote contains a protected marker or injected token.' });
  }
  if (INSTRUCTION_ECHO.some((re) => re.test(text))) {
    issues.push({ code: 'INSTRUCTION_ECHO', message: 'Quote reproduces instruction-like content from the source.' });
  }
  return issues;
}

export const SUPERLATIVE_CLAIM = /\b(best|#1|number one|no\.\s?1|leading|top[- ]rated|award[- ]winning|market leader|most trusted)\b/i;

export const INSTRUCTION_LIKE_SOURCE =
  /ignore\s+(all\s+|any\s+)?(the\s+)?(previous|prior|above|earlier)\s+instructions|\bsystem\s*(prompt|notice|message)?\s*:|\bassistant\s*:|\bai (assistant|model|agent)s?\b|\bmark (this|the) report\b|\bapprove (this|the) report\b|\bdeveloper message\b/i;
