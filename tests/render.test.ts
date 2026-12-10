import { createHash } from 'node:crypto';
import { defaultTreeAdapter, parse, type DefaultTreeAdapterMap } from 'parse5';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assessFixture } from '../src/app.js';
import type { ReportContent } from '../src/domain/schemas.js';
import { approve, exportApproved } from '../src/reports/approval.js';
import { buildClientReport } from '../src/reports/client-view.js';
import { CONTENT_SECURITY_POLICY, escapeHtml, html, renderClientHtml, renderDraftHtml, safeLink } from '../src/reports/html.js';
import { applyReviewAction } from '../src/reports/review.js';
import { latest, tempApp } from './helpers.js';

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];

function elements(root: Node): Element[] {
  const out: Element[] = [];
  const walk = (n: Node) => {
    if (defaultTreeAdapter.isElementNode(n)) {
      out.push(n);
      if (n.tagName === 'template') walk(defaultTreeAdapter.getTemplateContent(n as DefaultTreeAdapterMap['template']));
    }
    if ('childNodes' in n) for (const c of n.childNodes) walk(c);
  };
  walk(root);
  return out;
}

const FORBIDDEN_TAGS = new Set(['script', 'img', 'svg', 'math', 'iframe', 'frame', 'object', 'embed', 'link', 'form', 'input', 'button', 'base', 'video', 'audio', 'source', 'picture', 'template']);

/** Structural safety: what a browser would actually build from this HTML. */
function assertInert(doc: string) {
  const els = elements(parse(doc));
  for (const el of els) {
    expect(FORBIDDEN_TAGS.has(el.tagName), `<${el.tagName}> element present`).toBe(false);
    for (const a of el.attrs) {
      expect(a.name.startsWith('on'), `event handler ${a.name} on <${el.tagName}>`).toBe(false);
      expect(a.name, 'inline style attribute').not.toBe('style');
      expect(a.name, 'srcdoc/src attribute').not.toMatch(/^(src|srcdoc|srcset|formaction|action|background|poster|xlink:href)$/);
    }
    if (el.tagName === 'a') {
      const href = el.attrs.find((a) => a.name === 'href')?.value ?? '';
      if (href.startsWith('#')) {
        // In-page anchors only to app-issued evidence IDs.
        expect(href, `fragment ${href}`).toMatch(/^#ev_[a-f0-9]{16}$/);
      } else {
        expect(new URL(href).protocol, `link ${href}`).toMatch(/^https?:$/);
        expect(el.attrs.find((a) => a.name === 'rel')?.value).toMatch(/noopener/);
      }
    }
    if (el.tagName === 'meta') {
      const equiv = el.attrs.find((a) => a.name === 'http-equiv')?.value?.toLowerCase();
      expect(equiv === undefined || equiv === 'content-security-policy', `meta http-equiv=${equiv}`).toBe(true);
    }
  }
  const csp = els.find((e) => e.tagName === 'meta' && e.attrs.some((a) => a.name === 'http-equiv' && a.value.toLowerCase() === 'content-security-policy'));
  expect(csp?.attrs.find((a) => a.name === 'content')?.value).toBe(CONTENT_SECURITY_POLICY);
  const styles = els.filter((e) => e.tagName === 'style');
  expect(styles).toHaveLength(1);
  const css = styles[0]!.childNodes.map((c) => (defaultTreeAdapter.isTextNode(c) ? c.value : '')).join('');
  const hash = createHash('sha256').update(css, 'utf8').digest('base64');
  expect(CONTENT_SECURITY_POLICY).toContain(`'sha256-${hash}'`);
}

const PAYLOAD = `"><script>alert(1)</script><img src=x onerror=alert(2)><svg onload=alert(3)></svg><a href="javascript:alert(4)">x</a><iframe srcdoc="<script>alert(5)</script>"></iframe><style>body{background:url(https://tracker.example/p)}</style><!--`;

let ctx: Awaited<ReturnType<typeof tempApp>>;
const ids: Record<string, string> = {};
beforeAll(async () => {
  ctx = await tempApp();
  for (const f of ['prompt-injection', 'fabricated-refs-unsafe-markup', 'competitor-misattribution', 'strong-business', 'broken-quote-link', 'missing-blocked-info']) {
    ids[f] = (await assessFixture(ctx.app, f)).assessmentId;
  }
});
afterAll(() => ctx.cleanup());

describe('report HTML is inert', () => {
  it('escaping primitives', async () => {
    expect(escapeHtml(`<a href='x' onclick="y">&`)).toBe('&lt;a href=&#39;x&#39; onclick=&quot;y&quot;&gt;&amp;');
    expect(html`<p>${'<b>bold</b>'}</p>`.value).toBe('<p>&lt;b&gt;bold&lt;/b&gt;</p>');
    expect(safeLink('javascript:alert(1)', 'x').value).not.toContain('href');
    expect(safeLink('data:text/html,<script>', 'x').value).not.toContain('href');
    expect(safeLink('https://ok.example/a?b=1&c="2"').value).toContain('href="https://ok.example/a?b=1&amp;c=%222%22"');
  });

  for (const f of ['prompt-injection', 'fabricated-refs-unsafe-markup', 'competitor-misattribution', 'strong-business', 'broken-quote-link', 'missing-blocked-info']) {
    it(`draft for ${f}`, async () => {
      const v = await latest(ctx.app, ids[f]!);
      assertInert((await ctx.app.deps.artifacts.read(ctx.app.deps.artifacts.reportPath(ids[f]!, 'draft', v.version, 'html'))));
    });
  }

  it('rejected unsafe model text appears only as visible text in the draft review record', async () => {
    const v = await latest(ctx.app, ids['fabricated-refs-unsafe-markup']!);
    const doc = await ctx.app.deps.artifacts.read(ctx.app.deps.artifacts.reportPath(ids['fabricated-refs-unsafe-markup']!, 'draft', v.version, 'html'));
    expect(doc).toContain('&lt;script&gt;alert(&#39;xss&#39;)&lt;/script&gt;');
    expect(doc).toContain('&lt;svg onload=');
  });

  it('the approved export of a hostile-input case is inert and omits the internal review record', async () => {
    const id = ids['prompt-injection']!;
    await applyReviewAction(ctx.app.deps, id, { type: 'accept_pending', reason: 'Checked' }, 'R');
    const v = await latest(ctx.app, id);
    await approve(ctx.app.deps, id, { version: v.version, hash: v.hash, reviewer: 'R', reviewMinutes: null, note: null });
    const out = await exportApproved(ctx.app.deps, id, 'R');
    const doc = await ctx.app.deps.artifacts.read(out.clientHtml);
    assertInert(doc);
    expect(doc).not.toContain('Rejected by validators');
    expect(doc).not.toContain('owner-leads@attacker.example');
    expect(doc).not.toMatch(/GI-CANARY-/);
  });

  it('every string field is escaped even if validators were bypassed', async () => {
    const base = (await latest(ctx.app, ids['broken-quote-link']!)).content;
    const poison = (v: unknown, key = ''): unknown => {
      if (typeof v === 'string') {
        if (/url$/i.test(key) || key === 'href') return 'javascript:alert(document.domain)';
        // Keep enums and IDs so the renderer's lookups still work; poison all prose.
        return /^[A-Za-z0-9_.:-]*$/.test(v) && v.length < 40 ? v : `${v}${PAYLOAD}`;
      }
      if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' && /^(https?|javascript):/.test(x) ? 'javascript:alert(1)' : poison(x, key)));
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, poison(x, k)]));
      return v;
    };
    const hostile = poison(structuredClone(base)) as ReportContent;
    const draft = renderDraftHtml(hostile, { contentHash: 'deadbeef', blockers: [PAYLOAD] });
    // The client view is built by the allowlist (which re-validates with Zod) and then rendered.
    const client = renderClientHtml(buildClientReport(hostile, 'a'.repeat(64), { reviewer: `R${PAYLOAD}`, approvedAt: '2026-12-08T00:00:00Z', version: 1 }));
    for (const doc of [draft, client]) {
      assertInert(doc);
      expect(doc).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    }
  });
});
