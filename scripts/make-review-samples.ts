/**
 * Regenerate review-samples/: representative SYNTHETIC draft and approved
 * reports for independent review. Runs the fixture pipeline in a throwaway
 * data directory (never ./data), applies scripted reviewer decisions, and
 * copies the resulting artifacts. No network; stub analysis only.
 *
 *   npx tsx scripts/make-review-samples.ts [outDir]   (default: review-samples)
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { assessFixture, openApp, resumeAssessment } from '../src/app.js';
import { loadConfig } from '../src/config/env.js';
import { operatorResolveIdentity } from '../src/pipeline/run.js';
import { approvalBlockers, approve, exportApproved, loadLatestVersion } from '../src/reports/approval.js';
import { applyReviewAction } from '../src/reports/review.js';

const REVIEWER = 'Sample Reviewer (synthetic)';
const outDir = resolve(process.cwd(), process.argv[2] ?? 'review-samples');
// Throwaway in-memory database: never ./data, never DATABASE_URL.
const app = await openApp({ pgliteDir: 'memory', databaseUrl: null, config: { ...loadConfig({}), databaseUrl: null } });

interface Sample {
  fixture: string;
  why: string;
  /** Reviewer decisions applied before approval; omitted = draft only. */
  review?: (id: string) => Promise<unknown>;
}

const acceptAll = async (id: string) => applyReviewAction(app.deps, id, { type: 'accept_pending', reason: 'Checked each finding against its cited evidence (synthetic sample).' }, REVIEWER);

const SAMPLES: Sample[] = [
  { fixture: 'broken-quote-link', why: 'Verified defect on the primary route (HTTP 404 quote link) -> one repair opportunity.', review: acceptAll },
  { fixture: 'strong-business', why: 'Strong business -> "no intervention justified", strengths listed, one superlative claim rejected in review.', review: async (id) => {
      const claim = (await loadLatestVersion(app.deps, id))!.content.observations.find((o) => o.checkId === 'source_claims');
      if (claim) await applyReviewAction(app.deps, id, { type: 'reject', findingIds: [claim.id], reason: 'Self-description adds nothing for the client (synthetic sample).' }, REVIEWER);
      await acceptAll(id);
    } },
  { fixture: 'missing-blocked-info', why: 'Blocked and unavailable evidence -> reported as unknown, not as a deficiency; insufficient evidence.', review: acceptAll },
  { fixture: 'prompt-injection', why: 'Hostile page text addressed to AI systems -> visible (inert, labelled) in the internal draft/record only; never in the client report.', review: acceptAll },
  { fixture: 'competitor-misattribution', why: 'Comparator evidence cannot support target claims; outcome set by the reviewer after a system fallback.', review: async (id) => {
      await acceptAll(id);
      await applyReviewAction(app.deps, id, { type: 'outcome', disposition: 'no_action_justified', rationale: 'The quote route works on the inspected pages; no verified defect justifies an intervention.' }, REVIEWER);
    } },
  { fixture: 'fabricated-refs-unsafe-markup', why: 'Fabricated evidence references and unsafe markup -> rejected by validators, shown escaped in the internal draft (draft only).' },
  { fixture: 'similar-names', why: 'Ambiguous identity resolved by the operator, then reviewed (draft only).' },
];

const index: string[] = [];
try {
  rmSync(outDir, { recursive: true, force: true });
  for (const s of SAMPLES) {
    let { assessmentId: id, state } = await assessFixture(app, s.fixture);
    if (state === 'identity_ambiguous') {
      const target = (await app.deps.store.listCandidates(id)).find((c) => JSON.parse(c.record_json).domain === app.getFixture(s.fixture).input.website.replace(/^https?:\/\/|\/$/g, ''));
      if (!target) throw new Error(`${s.fixture}: no matching identity candidate`);
      await operatorResolveIdentity(app.deps, id, target.id, 'Matched website domain and phone on the listing (synthetic sample).', REVIEWER);
      state = await resumeAssessment(app, id);
    }
    const dest = join(outDir, s.fixture);
    mkdirSync(dest, { recursive: true });
    const files: string[] = [];
    if (s.review) {
      await s.review(id);
      const v = (await loadLatestVersion(app.deps, id))!;
      const { blockers } = await approvalBlockers(app.deps, id);
      if (blockers.length) throw new Error(`${s.fixture}: still blocked: ${blockers.join('; ')}`);
      await approve(app.deps, id, { version: v.version, hash: v.hash.slice(0, 16), reviewer: REVIEWER, reviewMinutes: null, note: 'Synthetic review sample.' });
      const out = await exportApproved(app.deps, id, REVIEWER);
      writeFileSync(join(dest, 'client-report.html'), await app.deps.artifacts.read(out.clientHtml));
      writeFileSync(join(dest, 'client-report.json'), await app.deps.artifacts.read(out.clientJson));
      writeFileSync(join(dest, 'INTERNAL-approved-record.json'), await app.deps.artifacts.read(out.record));
      files.push('client-report.html', 'client-report.json', 'INTERNAL-approved-record.json');
    }
    const v = (await loadLatestVersion(app.deps, id))!;
    writeFileSync(join(dest, 'INTERNAL-draft.html'), await app.deps.artifacts.read(app.deps.artifacts.reportPath(id, 'draft', v.version, 'html')));
    writeFileSync(join(dest, 'INTERNAL-draft.json'), await app.deps.artifacts.read(app.deps.artifacts.reportPath(id, 'draft', v.version, 'json')));
    files.unshift('INTERNAL-draft.html', 'INTERNAL-draft.json');
    index.push(`| \`${s.fixture}/\` | ${s.why} | ${files.map((f) => `\`${f}\``).join(', ')} |`);
    console.log(`${s.fixture}: ${state} -> ${files.length} file(s)`);
  }
  writeFileSync(
    join(outDir, 'README.md'),
    `# Review samples (SYNTHETIC)

Generated by \`npx tsx scripts/make-review-samples.ts\` from the synthetic fixtures in
\`fixtures/cases/\`. Every business, URL (\`.example\`), phone number (555-01xx), and page text
is fictional. The analysis is the deterministic **stub** (\`stub-heuristic-v1\` /
\`stub-scripted-v1\`), not a language model. Reviewer decisions were applied by the script
as "${REVIEWER}".

Audiences:
- \`INTERNAL-*\` files are internal review material: unreviewed findings, untrusted website
  excerpts (including injected instructions, shown inert), rejected model output, review history.
  They are never sent to a client.
- \`client-report.html\` / \`client-report.json\` are the client-facing report of the approved
  version, generated from one allowlisted selection (\`src/reports/client-view.ts\`).

| Case | What it shows | Files |
|---|---|---|
${index.join('\n')}
`,
  );
  console.log(`Wrote ${outDir}`);
} finally {
  await app.close();
}
