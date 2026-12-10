import type { App } from '../app.js';
import { join } from 'node:path';
import { LocalCopyDir } from '../storage/artifacts.js';
import { approvalBlockers, approvalStatus, loadLatestVersion, refreshCurrentDesignation } from '../reports/approval.js';
import type { ReportContent } from '../domain/schemas.js';

// CLI output is plain ASCII so it renders in any Windows console code page.

/** How to invoke this CLI from the current platform's shell (see gi.cmd / gi). */
export const CLI = process.platform === 'win32' ? '.\\gi' : './gi';

export function wrap(text: string, indent: number, width = 100): string {
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    if ((line + ' ' + w).trim().length > width - indent) {
      lines.push(line);
      line = w;
    } else line = line ? `${line} ${w}` : w;
  }
  if (line) lines.push(line);
  return lines.map((l) => ' '.repeat(indent) + l).join('\n');
}

function ascii(s: string): string {
  return s.replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...').replace(/[^\x20-\x7e\n]/g, '?');
}

/** Artifacts live in the database; the CLI copies one to <data>/files/<logical path> so it can be opened locally. */
export async function localCopy(app: App, logicalPath: string): Promise<string> {
  const dir = new LocalCopyDir(join(app.config.dataDir ?? join(app.rootDir, 'data'), 'files'));
  return dir.write(logicalPath, await app.deps.artifacts.read(logicalPath));
}

export async function printStatus(app: App, id: string): Promise<void> {
  const { store } = app.deps;
  const a = await store.getAssessment(id);
  const b = await store.getBusiness(a.business_id);
  const latest = await loadLatestVersion(app.deps, id);
  console.log(`Assessment ${a.id} - ${ascii(b.name)} (${b.canonical_domain}, ${ascii(b.location)})${a.synthetic ? ' [SYNTHETIC FIXTURE]' : ''}`);
  console.log(`  State: ${a.state}   Identity: ${b.entity_status}   Fixture: ${a.fixture_case_id ?? '-'}`);
  if (a.failure_reason) console.log(wrap(`Reason: ${ascii(a.failure_reason)}`, 2));
  if (a.state === 'identity_ambiguous') {
    console.log('  Identity candidates (choose one with "identity resolve"):');
    for (const c of await store.listCandidates(id)) {
      const r = JSON.parse(c.record_json) as { name: string; domain: string; location: string; phone: string | null };
      console.log(`    ${c.id}  ${ascii(r.name)} | ${r.domain} | ${ascii(r.location)} | phone ${r.phone ?? '-'}  (${c.reason})`);
    }
  }
  if (latest) {
    console.log(`  Report: version ${latest.version}, hash ${latest.hash.slice(0, 16)}...  outcome: ${latest.content.outcome.disposition} (set by ${latest.content.outcome.setBy})`);
    const st = await approvalStatus(app.deps, id);
    console.log(`  Approval: ${st.valid ? `VALID for version ${st.approval!.report_version} by ${st.approval!.reviewer}` : st.approval ? 'INVALID (see review show)' : 'none'}`);
  }
  const exports = await store.listExports(id);
  const lastDraft = [...exports].reverse().find((e) => e.kind === 'draft');
  if (lastDraft) console.log(`  Internal draft HTML: ${await localCopy(app, lastDraft.html_path)}\n  Internal draft JSON: ${await localCopy(app, lastDraft.json_path)}`);
  // Recomputed now; also deletes client/CURRENT.json if the approval stopped being valid (e.g. evidence expired).
  const designation = await refreshCurrentDesignation(app.deps, id);
  if (designation.current) {
    const c = designation.current;
    console.log(`  CURRENT approved report: version ${c.version} -> ${await localCopy(app, c.export.html_path)} (valid until ${c.validUntil ?? '-'}; ${await localCopy(app, designation.path)})`);
  } else {
    console.log(`  CURRENT approved report: none${designation.removed ? ' (designation removed just now)' : ''}`);
  }
  const historical = [...new Set(exports.filter((e) => e.kind === 'approved' && e.report_version !== designation.current?.version).map((e) => e.report_version))];
  if (historical.length) console.log(`  Historical approved exports (immutable, NOT current): version ${historical.join(', ')}`);
  const usage = await store.getUsage(id);
  if (usage) {
    console.log(
      `  Usage: ${usage.provider_calls} provider call(s), ${usage.model_requests} model call(s)${a.source_mode === 'fixture' ? ' (stub; tokens estimated)' : ''}, est. cost $${Number(usage.estimated_cost_usd).toFixed(2)}, review ${usage.review_minutes ?? '-'} min`,
    );
  }
}

function findingLine(f: { id: string; review: { decision: string } }, rest: string): string {
  return `  ${f.id.padEnd(4)} ${f.review.decision.padEnd(9)} ${rest}`;
}

export async function printReview(app: App, id: string): Promise<void> {
  await printStatus(app, id);
  const latest = await loadLatestVersion(app.deps, id);
  if (!latest) {
    console.log('\nNo report version yet.');
    return;
  }
  const c: ReportContent = latest.content;
  console.log(`\nOutcome: ${c.outcome.disposition} (set by ${c.outcome.setBy})`);
  console.log(wrap(ascii(c.outcome.rationale), 2));

  console.log(`\nObservations (${c.observations.length})`);
  for (const o of c.observations) {
    const subj = o.subjects.map((s) => (s.role === 'target' ? 'target' : `comparator:${ascii(s.name)}`)).join('+');
    console.log(findingLine(o, `${subj} | ${o.checkId} | ${o.state} | ${o.support}${o.isStrength ? ' | strength' : ''}`));
    console.log(wrap(ascii(o.statement), 7));
    console.log(wrap(`evidence: ${o.evidenceRefs.map((r) => r.evidenceId + (r.field ? `(${r.field})` : '')).join(', ')}`, 7));
  }
  console.log(`\nOpportunities (${c.opportunities.length} of max 3)`);
  if (c.opportunities.length === 0) console.log('  (none)');
  for (const p of c.opportunities) {
    console.log(findingLine(p, `${p.intervention.status} | effort ${p.effort} | impact ${p.hypothesis.businessImpactStatus}`));
    console.log(wrap(ascii(p.title), 7));
    console.log(wrap(`based on ${p.observationIds.join(', ')}; supporting evidence ${p.supportingEvidenceIds.join(', ') || '-'}`, 7));
  }
  const unknown = c.checks.filter((k) => !['observed_present', 'not_observed_within_scope', 'not_applicable'].includes(k.result));
  console.log(`\nChecks: ${c.coverage.checksTotal} total, ${c.coverage.determinate} determinate; not determinate: ${unknown.map((k) => `${k.checkId}=${k.result}`).join(', ') || 'none'}`);
  const rej = c.reviewNotes.validationRejections;
  console.log(`\nRejected by validators before the draft (${rej.length}):`);
  for (const r of rej) console.log(wrap(`- ${r.modelKey} (${r.kind}): ${r.issues.map((i) => i.code).join(', ')}`, 2));
  console.log(`\nCritic (${c.reviewNotes.criticStatus}; agreement is not verification):`);
  for (const o of c.reviewNotes.criticObjections) console.log(wrap(`- ${o.targetId ?? o.targetKey} [${o.severity}] ${ascii(o.objection)}`, 2));

  const { blockers } = await approvalBlockers(app.deps, id);
  console.log(`\nApproval blockers for version ${latest.version}:`);
  if (blockers.length === 0) console.log('  none - this exact version can be approved.');
  for (const b of blockers) console.log(wrap(`- ${ascii(b)}`, 2));

  const pending = [...c.observations, ...c.opportunities].filter((f) => f.review.decision === 'pending').map((f) => f.id);
  console.log('\nNext steps:');
  console.log('  Open the draft HTML above and check each finding against its evidence.');
  if (pending.length) {
    console.log(`  ${CLI} review accept ${id} ${pending.join(' ')} --reason "Checked against evidence"`);
    console.log(`  ${CLI} review reject ${id} <findingId> --reason "<why>"`);
    console.log(`  ${CLI} review edit ${id} <findingId> --set statement="<new text>" --reason "<why>"`);
  }
  if (c.outcome.setBy === 'system_fallback' || blockers.some((b) => b.includes('OUTCOME'))) {
    console.log(`  ${CLI} review outcome ${id} --disposition <opportunities_proposed|no_action_justified|insufficient_evidence> --rationale "<why>"`);
  }
  console.log(`  ${CLI} approve ${id} --version ${latest.version} --hash ${latest.hash.slice(0, 16)} --reviewer "<name>"`);
  console.log(`  (The 16-hex hash confirms you approve exactly version ${latest.version}; the full hash, evidence set, and manifest are recorded.)`);
}
