import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { assessFixture, openApp, resumeAssessment, type App } from '../app.js';
import { GiError } from '../domain/errors.js';
import { isId } from '../domain/ids.js';
import { DispositionSchema } from '../domain/schemas.js';
import { cancelAssessment, operatorRejectIdentity, operatorResolveIdentity } from '../pipeline/run.js';
import { APPROVAL_HASH_PREFIX_MIN, approve, exportApproved, verifyArtifact, writeDraftArtifacts } from '../reports/approval.js';
import { applyReviewAction, parseValue, readPatchFile, validateChanges } from '../reports/review.js';
import { CLI, localCopy, printReview, printStatus, wrap } from './format.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const HELP = `Growth Intelligence CLI (demo fixtures and local maintenance; live research runs from the web app)

Usage: .\\gi <command> [options]   (PowerShell/cmd)   |   ./gi <command> [options]   (bash)

Assess
  fixtures                                   List synthetic fixture cases
  assess --fixture <case>                    Run one fixture through the pipeline (draft only)
  assess --all                               Run every fixture
  list                                       List assessments
  status <id|latest>                         State, identity, report, approval, artifact paths
  resume <id|latest>                         Continue a stopped pipeline (e.g. after identity resolve)

Identity (when state is identity_ambiguous)
  identity resolve <id> --candidate <cand_id> --note "<how confirmed>"   (then resumes)
  identity reject <id> --note "<why>"

Review (each action creates a new report version and re-renders the draft)
  review show <id>
  review accept <id> <O1|P1 ...> [--reason "<text>"]
  review accept-pending <id> --reason "<text>"          Bulk-accept everything still pending
  review reject <id> <O1|P1 ...> --reason "<text>"
  review edit <id> <finding> --set field=value [--set ...] --reason "<text>"
  review edit <id> <finding> --patch <file.json> --reason "<text>"
      observation fields: statement, limitations (list)
      opportunity fields: title, hypothesis.statement, hypothesis.mechanism, intervention.action,
        intervention.status, intervention.deliveryOptions (list), alternativeExplanations (list),
        missingInformation (list), cheapestTest, successMeasure, disconfirmationMeasure, effort
      --set lists: "item one | item two" or a JSON array. --patch: a UTF-8 JSON object of
        field -> value (string, or array of strings for lists); avoids shell quoting problems.
      Editing an observation returns accepted opportunities that rely on it to pending.
  review outcome <id> --disposition <opportunities_proposed|no_action_justified|insufficient_evidence> --rationale "<text>"

Approve and export
  approve <id> --version <n> --hash <16+ hex chars from review show> [--reviewer <name>] [--review-minutes <n>] [--note <text>]
  export <id>            Approved export (refused unless the current version has a valid approval):
                           client/report-v<n>.html|json  client-facing, reviewer-accepted content only
                           internal/approved-record-v<n>.json  INTERNAL record (evidence excerpts, review history)
                           client/CURRENT.json  current valid approved report (removed when invalidated)
  export <id> --draft    Re-render the current INTERNAL draft
  verify <file>          Is this file (or a copy of it) the current valid approved report?
  cancel <id> --reason "<text>"

Options: --reviewer defaults to $GI_REVIEWER or "operator". Data dir: $GI_DATA_DIR or ./data.`;

async function resolveAssessmentId(app: App, raw: string | undefined): Promise<string> {
  if (!raw) throw new GiError('ARG_MISSING', 'An assessment id (or "latest") is required.');
  if (raw === 'latest') {
    const first = (await app.deps.store.listAssessments())[0];
    if (!first) throw new GiError('NOT_FOUND', 'No assessments yet.');
    return first.id;
  }
  if (!isId('assessment', raw)) throw new GiError('ARG_INVALID', `Not an assessment id: ${raw}`);
  return raw;
}

const reviewerOf = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : process.env.GI_REVIEWER?.trim() || 'operator');

type OptionValues = Record<string, string | boolean | (string | boolean)[] | undefined>;

interface ParsedArgs {
  values: {
    str(name: string): string | undefined;
    bool(name: string): boolean;
    list(name: string): string[];
  };
  positionals: string[];
}

function parse(
  args: string[],
  options: Record<string, { type: 'string' | 'boolean'; multiple?: boolean }>,
  maxPositionals = Number.POSITIVE_INFINITY,
): ParsedArgs {
  const parsed = parseArgs({ args, options: { reviewer: { type: 'string' }, ...options }, allowPositionals: true, strict: true });
  if (parsed.positionals.length > maxPositionals) {
    // Usually a quoted value split by the shell (e.g. embedded double quotes in Windows PowerShell).
    throw new GiError('ARG_UNEXPECTED', `Unexpected extra argument(s): ${parsed.positionals.slice(maxPositionals).map((p) => JSON.stringify(p)).join(' ')}.`, [
      'A quoted value may have been split by your shell. Avoid double quotes inside values (use single quotes or plain text), or use ./gi from Git Bash.',
    ]);
  }
  const v = parsed.values as OptionValues;
  return {
    positionals: parsed.positionals,
    values: {
      str: (n) => (typeof v[n] === 'string' ? (v[n] as string) : undefined),
      bool: (n) => v[n] === true,
      list: (n) => (Array.isArray(v[n]) ? (v[n] as unknown[]).filter((x): x is string => typeof x === 'string') : []),
    },
  };
}

async function printDraftPaths(app: App, paths: { html: string; json: string }): Promise<void> {
  console.log(`  Draft HTML: ${await localCopy(app, paths.html)}`);
  console.log(`  Draft JSON: ${await localCopy(app, paths.json)}`);
}

async function run(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log(HELP);
    return 0;
  }
  const app = await openApp({ rootDir: ROOT });
  try {
    switch (cmd) {
      case 'fixtures': {
        for (const fx of app.listFixtures()) {
          console.log(`${fx.id.padEnd(32)} ${fx.category.padEnd(12)} ${fx.title}`);
          console.log(`${' '.repeat(45)}expected: ${fx.expected.stateAfterRun}${fx.expected.disposition ? `, ${fx.expected.disposition}` : ''}`);
        }
        return 0;
      }
      case 'assess': {
        const { values } = parse(rest, { fixture: { type: 'string' }, all: { type: 'boolean' } }, 0);
        const ids = values.bool('all') ? app.listFixtures().map((f) => f.id) : values.str('fixture') ? [values.str('fixture')!] : [];
        if (ids.length === 0) throw new GiError('ARG_MISSING', 'Use --fixture <case> or --all. Live assessments are disabled in M1.');
        for (const fid of ids) {
          const { assessmentId, state } = await assessFixture(app, fid);
          console.log(`\n[${fid}] -> ${assessmentId} (${state})`);
          await printStatus(app, assessmentId);
          if (state === 'needs_review') console.log(`  Next: ${CLI} review show ${assessmentId}`);
          if (state === 'identity_ambiguous') console.log(`  Next: ${CLI} identity resolve ${assessmentId} --candidate <cand_id> --note "<how you confirmed it>"`);
        }
        return 0;
      }
      case 'list': {
        for (const a of await app.deps.store.listAssessments()) {
          const b = await app.deps.store.getBusiness(a.business_id);
          console.log(`${a.id}  ${a.state.padEnd(18)} ${(a.fixture_case_id ?? '-').padEnd(30)} ${b.name}`);
        }
        return 0;
      }
      case 'status': {
        await printStatus(app, await resolveAssessmentId(app, parse(rest, {}, 1).positionals[0]));
        return 0;
      }
      case 'resume': {
        const id = await resolveAssessmentId(app, parse(rest, {}, 1).positionals[0]);
        const state = await resumeAssessment(app, id);
        console.log(`Assessment ${id} is now ${state}.`);
        await printStatus(app, id);
        return 0;
      }
      case 'identity': {
        const [sub, ...args] = rest;
        const { values, positionals } = parse(args, { candidate: { type: 'string' }, note: { type: 'string' } }, 1);
        const id = await resolveAssessmentId(app, positionals[0]);
        const reviewer = reviewerOf(values.str('reviewer'));
        if (sub === 'resolve') {
          if (!values.str('candidate')) throw new GiError('ARG_MISSING', '--candidate <cand_id> is required.');
          await operatorResolveIdentity(app.deps, id, values.str('candidate')!, values.str('note') ?? '', reviewer);
          const state = await resumeAssessment(app, id);
          console.log(`Identity confirmed by ${reviewer}; pipeline resumed -> ${state}.`);
          await printStatus(app, id);
          return 0;
        }
        if (sub === 'reject') {
          await operatorRejectIdentity(app.deps, id, values.str('note') ?? '', reviewer);
          console.log(`Assessment ${id} blocked: identity rejected.`);
          return 0;
        }
        throw new GiError('ARG_INVALID', 'Use "identity resolve" or "identity reject".');
      }
      case 'review': {
        const [sub, ...args] = rest;
        // accept/reject take finding IDs; edit takes exactly one; the rest take only the assessment.
        const maxPos = sub === 'accept' || sub === 'reject' ? Number.POSITIVE_INFINITY : sub === 'edit' ? 2 : 1;
        const { values, positionals } = parse(
          args,
          { reason: { type: 'string' }, set: { type: 'string', multiple: true }, patch: { type: 'string' }, disposition: { type: 'string' }, rationale: { type: 'string' } },
          maxPos,
        );
        const id = await resolveAssessmentId(app, positionals[0]);
        const reviewer = reviewerOf(values.str('reviewer'));
        if (sub === 'show') {
          await printReview(app, id);
          return 0;
        }
        let result;
        switch (sub) {
          case 'accept':
            result = await applyReviewAction(app.deps, id, { type: 'accept', findingIds: positionals.slice(1), reason: values.str('reason') ?? null }, reviewer);
            break;
          case 'accept-pending':
            result = await applyReviewAction(app.deps, id, { type: 'accept_pending', reason: values.str('reason') ?? '' }, reviewer);
            for (const sk of result.skipped) console.log(`  Left pending (fails validation): ${sk.findingId} - ${sk.issues.join('; ')}`);
            break;
          case 'reject':
            result = await applyReviewAction(app.deps, id, { type: 'reject', findingIds: positionals.slice(1), reason: values.str('reason') ?? '' }, reviewer);
            break;
          case 'edit': {
            const findingId = positionals[1];
            if (!findingId) throw new GiError('ARG_MISSING', 'Name the finding to edit (e.g. O2 or P1).');
            const patchFile = values.str('patch');
            if (patchFile && values.list('set').length) throw new GiError('ARG_INVALID', 'Use either --set or --patch, not both.');
            // Object.fromEntries defines own properties, so a "__proto__" key is a plain (rejected) field name.
            const changes: Record<string, unknown> = patchFile
              ? readPatchFile(patchFile)
              : Object.fromEntries(
                  values.list('set').map((s) => {
                    const eq = s.indexOf('=');
                    if (eq <= 0) throw new GiError('ARG_INVALID', `--set expects field=value, got: ${s}`);
                    return [s.slice(0, eq), parseValue(s.slice(0, eq), s.slice(eq + 1))];
                  }),
                );
            result = await applyReviewAction(app.deps, id, { type: 'edit', findingId, changes, reason: values.str('reason') ?? '' }, reviewer);
            // Echo exactly what was stored so shell-mangled values are noticed before approval.
            for (const [field, value] of Object.entries(validateChanges(findingId, changes))) console.log(`  ${findingId}.${field} = ${JSON.stringify(value)}`);
            if (result.reopened.length) console.log(`  Returned to pending for re-review (they rely on ${findingId}): ${result.reopened.join(', ')}`);
            break;
          }
          case 'outcome': {
            const disposition = DispositionSchema.safeParse(values.str('disposition'));
            if (!disposition.success) throw new GiError('ARG_INVALID', '--disposition must be opportunities_proposed, no_action_justified, or insufficient_evidence.');
            result = await applyReviewAction(app.deps, id, { type: 'outcome', disposition: disposition.data, rationale: values.str('rationale') ?? '' }, reviewer);
            break;
          }
          default:
            throw new GiError('ARG_INVALID', 'Use review show|accept|accept-pending|reject|edit|outcome.');
        }
        console.log(`Recorded. Report is now version ${result.version} (hash ${result.hash.slice(0, 16)}).`);
        if (result.invalidatedApproval) console.log('  The previous approval no longer applies; the assessment is back in needs_review. The current-report designation was removed.');
        await printDraftPaths(app, result.draft);
        return 0;
      }
      case 'approve': {
        const { values, positionals } = parse(
          rest,
          { version: { type: 'string' }, hash: { type: 'string' }, 'review-minutes': { type: 'string' }, note: { type: 'string' } },
          1,
        );
        const id = await resolveAssessmentId(app, positionals[0]);
        const version = Number(values.str('version'));
        if (!Number.isInteger(version)) throw new GiError('ARG_MISSING', '--version <n> is required (see "review show").');
        if (!values.str('hash')) throw new GiError('ARG_MISSING', `--hash <${APPROVAL_HASH_PREFIX_MIN}+ hex chars> is required (see "review show").`);
        const minutes = values.str('review-minutes') !== undefined ? Number(values.str('review-minutes')) : null;
        if (minutes !== null && (!Number.isFinite(minutes) || minutes < 0)) throw new GiError('ARG_INVALID', '--review-minutes must be a non-negative number.');
        const reviewer = reviewerOf(values.str('reviewer'));
        const r = await approve(app.deps, id, { version, hash: values.str('hash')!, reviewer, reviewMinutes: minutes, note: values.str('note') ?? null });
        console.log(`Approved version ${r.version} (hash ${r.hash.slice(0, 16)}) by ${reviewer}.`);
        console.log(`  Next: ${CLI} export ${id}`);
        return 0;
      }
      case 'export': {
        const { values, positionals } = parse(rest, { draft: { type: 'boolean' } }, 1);
        const id = await resolveAssessmentId(app, positionals[0]);
        if (values.bool('draft')) {
          await printDraftPaths(app, await writeDraftArtifacts(app.deps, id));
          return 0;
        }
        const r = await exportApproved(app.deps, id, reviewerOf(values.str('reviewer')));
        const d = (p: string) => localCopy(app, p);
        console.log(`Exported approved version ${r.version} (stored in the database and copied locally; nothing was sent or published).`);
        console.log(`  Client report HTML:        ${await d(r.clientHtml)}`);
        console.log(`  Client report JSON:        ${await d(r.clientJson)}`);
        console.log(`  INTERNAL record (not for clients): ${await d(r.record)}`);
        console.log(`  Current designation:       ${r.current ? await d(r.current) : '(not set)'}`);
        return 0;
      }
      case 'verify': {
        const { positionals } = parse(rest, {}, 1);
        if (!positionals[0]) throw new GiError('ARG_MISSING', 'Give the path of a report file to check.');
        let bytes: Buffer;
        try {
          const st = statSync(positionals[0]);
          if (!st.isFile() || st.size > 50 * 1024 * 1024) throw new Error('bad');
          bytes = readFileSync(positionals[0]);
        } catch {
          throw new GiError('NOT_FOUND', `Cannot read file (or too large): ${positionals[0]}`);
        }
        const v = await verifyArtifact(app.deps, bytes);
        console.log(`SHA-256: ${v.sha256}`);
        if (v.matches.length === 0) console.log('Not a recorded approved export.');
        for (const m of v.matches) console.log(`Matches: ${m.file} of ${m.assessmentId}, approved version ${m.version}, exported ${m.exportedAt}`);
        console.log(v.isCurrent ? 'Status: CURRENT valid approved report.' : 'Status: NOT the current valid approved report (historical or unknown).');
        for (const r of v.reasons) console.log(wrap(`- ${r}`, 2));
        if (!v.isCurrent && v.current) console.log(`Current approved report: version ${v.current.version}.`);
        console.log('Note: copies of report files are not tracked and cannot be revoked; this checks the bytes you have.');
        return v.isCurrent ? 0 : 3;
      }
      case 'cancel': {
        const { values, positionals } = parse(rest, { reason: { type: 'string' } }, 1);
        const id = await resolveAssessmentId(app, positionals[0]);
        await cancelAssessment(app.deps, id, values.str('reason') ?? '', reviewerOf(values.str('reviewer')));
        console.log(`Assessment ${id} cancelled.`);
        return 0;
      }
      default:
        throw new GiError('UNKNOWN_COMMAND', `Unknown command "${cmd}". Run "help".`);
    }
  } finally {
    await app.close();
  }
}

run(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    if (err instanceof GiError) {
      console.error(`Error [${err.code}]: ${err.message}`);
      for (const d of err.details) console.error(`  - ${d}`);
      process.exitCode = 1;
    } else {
      console.error(`Unexpected error: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 2;
    }
  },
);
