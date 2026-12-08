import { parseArgs } from 'node:util';
import { assessFixture, openApp, resumeAssessment, type App } from '../app.js';
import { GiError } from '../domain/errors.js';
import { isId } from '../domain/ids.js';
import { DispositionSchema } from '../domain/schemas.js';
import { cancelAssessment, operatorRejectIdentity, operatorResolveIdentity } from '../pipeline/run.js';
import { approve, exportApproved, writeDraftArtifacts } from '../reports/approval.js';
import { applyReviewAction, parseValue } from '../reports/review.js';
import { CLI, printReview, printStatus } from './format.js';

const HELP = `Growth Intelligence - Milestone 1 (fixture mode only; no network, no API keys)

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
      observation fields: statement, limitations (JSON array)
      opportunity fields: title, hypothesis.statement, hypothesis.mechanism, intervention.action,
        intervention.status, intervention.deliveryOptions (JSON array), alternativeExplanations (JSON array),
        missingInformation (JSON array), cheapestTest, successMeasure, disconfirmationMeasure, effort
  review outcome <id> --disposition <opportunities_proposed|no_action_justified|insufficient_evidence> --rationale "<text>"

Approve and export
  approve <id> --version <n> --hash <first 12+ hex chars> [--reviewer <name>] [--review-minutes <n>] [--note <text>]
  export <id>            Approved export (refused unless the current version has a valid approval)
  export <id> --draft    Re-render the current draft
  cancel <id> --reason "<text>"

Options: --reviewer defaults to $GI_REVIEWER or "operator". Data dir: $GI_DATA_DIR or ./data.`;

function resolveAssessmentId(app: App, raw: string | undefined): string {
  if (!raw) throw new GiError('ARG_MISSING', 'An assessment id (or "latest") is required.');
  if (raw === 'latest') {
    const first = app.deps.store.listAssessments()[0];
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

function printDraftPaths(app: App, paths: { html: string; json: string }): void {
  console.log(`  Draft HTML: ${app.deps.artifacts.display(paths.html)}`);
  console.log(`  Draft JSON: ${app.deps.artifacts.display(paths.json)}`);
}

async function run(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log(HELP);
    return 0;
  }
  const app = openApp();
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
          printStatus(app, assessmentId);
          if (state === 'needs_review') console.log(`  Next: ${CLI} review show ${assessmentId}`);
          if (state === 'identity_ambiguous') console.log(`  Next: ${CLI} identity resolve ${assessmentId} --candidate <cand_id> --note "<how you confirmed it>"`);
        }
        return 0;
      }
      case 'list': {
        for (const a of app.deps.store.listAssessments()) {
          const b = app.deps.store.getBusiness(a.business_id);
          console.log(`${a.id}  ${a.state.padEnd(18)} ${(a.fixture_case_id ?? '-').padEnd(30)} ${b.name}`);
        }
        return 0;
      }
      case 'status': {
        printStatus(app, resolveAssessmentId(app, parse(rest, {}, 1).positionals[0]));
        return 0;
      }
      case 'resume': {
        const id = resolveAssessmentId(app, parse(rest, {}, 1).positionals[0]);
        const state = await resumeAssessment(app, id);
        console.log(`Assessment ${id} is now ${state}.`);
        printStatus(app, id);
        return 0;
      }
      case 'identity': {
        const [sub, ...args] = rest;
        const { values, positionals } = parse(args, { candidate: { type: 'string' }, note: { type: 'string' } }, 1);
        const id = resolveAssessmentId(app, positionals[0]);
        const reviewer = reviewerOf(values.str('reviewer'));
        if (sub === 'resolve') {
          if (!values.str('candidate')) throw new GiError('ARG_MISSING', '--candidate <cand_id> is required.');
          operatorResolveIdentity(app.deps, id, values.str('candidate')!, values.str('note') ?? '', reviewer);
          const state = await resumeAssessment(app, id);
          console.log(`Identity confirmed by ${reviewer}; pipeline resumed -> ${state}.`);
          printStatus(app, id);
          return 0;
        }
        if (sub === 'reject') {
          operatorRejectIdentity(app.deps, id, values.str('note') ?? '', reviewer);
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
          { reason: { type: 'string' }, set: { type: 'string', multiple: true }, disposition: { type: 'string' }, rationale: { type: 'string' } },
          maxPos,
        );
        const id = resolveAssessmentId(app, positionals[0]);
        const reviewer = reviewerOf(values.str('reviewer'));
        if (sub === 'show') {
          printReview(app, id);
          return 0;
        }
        let result;
        switch (sub) {
          case 'accept':
            result = applyReviewAction(app.deps, id, { type: 'accept', findingIds: positionals.slice(1), reason: values.str('reason') ?? null }, reviewer);
            break;
          case 'accept-pending':
            result = applyReviewAction(app.deps, id, { type: 'accept_pending', reason: values.str('reason') ?? '' }, reviewer);
            break;
          case 'reject':
            result = applyReviewAction(app.deps, id, { type: 'reject', findingIds: positionals.slice(1), reason: values.str('reason') ?? '' }, reviewer);
            break;
          case 'edit': {
            const sets: Record<string, string> = {};
            for (const s of values.list('set')) {
              const eq = s.indexOf('=');
              if (eq <= 0) throw new GiError('ARG_INVALID', `--set expects field=value, got: ${s}`);
              sets[s.slice(0, eq)] = s.slice(eq + 1);
            }
            const findingId = positionals[1];
            if (!findingId) throw new GiError('ARG_MISSING', 'Name the finding to edit (e.g. O2 or P1).');
            result = applyReviewAction(app.deps, id, { type: 'edit', findingId, sets, reason: values.str('reason') ?? '' }, reviewer);
            // Echo exactly what was stored so shell-mangled values are noticed before approval.
            for (const [field, raw] of Object.entries(sets)) console.log(`  ${findingId}.${field} = ${JSON.stringify(parseValue(field, raw))}`);
            break;
          }
          case 'outcome': {
            const disposition = DispositionSchema.safeParse(values.str('disposition'));
            if (!disposition.success) throw new GiError('ARG_INVALID', '--disposition must be opportunities_proposed, no_action_justified, or insufficient_evidence.');
            result = applyReviewAction(app.deps, id, { type: 'outcome', disposition: disposition.data, rationale: values.str('rationale') ?? '' }, reviewer);
            break;
          }
          default:
            throw new GiError('ARG_INVALID', 'Use review show|accept|accept-pending|reject|edit|outcome.');
        }
        console.log(`Recorded. Report is now version ${result.version} (hash ${result.hash.slice(0, 16)}).`);
        if (result.invalidatedApproval) console.log('  The previous approval no longer applies; the assessment is back in needs_review.');
        printDraftPaths(app, result.draft);
        return 0;
      }
      case 'approve': {
        const { values, positionals } = parse(
          rest,
          { version: { type: 'string' }, hash: { type: 'string' }, 'review-minutes': { type: 'string' }, note: { type: 'string' } },
          1,
        );
        const id = resolveAssessmentId(app, positionals[0]);
        const version = Number(values.str('version'));
        if (!Number.isInteger(version)) throw new GiError('ARG_MISSING', '--version <n> is required (see "review show").');
        if (!values.str('hash')) throw new GiError('ARG_MISSING', '--hash <hex> is required (see "review show").');
        const minutes = values.str('review-minutes') !== undefined ? Number(values.str('review-minutes')) : null;
        if (minutes !== null && (!Number.isFinite(minutes) || minutes < 0)) throw new GiError('ARG_INVALID', '--review-minutes must be a non-negative number.');
        const reviewer = reviewerOf(values.str('reviewer'));
        const r = approve(app.deps, id, { version, hash: values.str('hash')!, reviewer, reviewMinutes: minutes, note: values.str('note') ?? null });
        console.log(`Approved version ${r.version} (hash ${r.hash.slice(0, 16)}) by ${reviewer}.`);
        console.log(`  Next: ${CLI} export ${id}`);
        return 0;
      }
      case 'export': {
        const { values, positionals } = parse(rest, { draft: { type: 'boolean' } }, 1);
        const id = resolveAssessmentId(app, positionals[0]);
        if (values.bool('draft')) {
          printDraftPaths(app, writeDraftArtifacts(app.deps, id));
          return 0;
        }
        const r = exportApproved(app.deps, id, reviewerOf(values.str('reviewer')));
        console.log(`Exported approved version ${r.version} (local files only; nothing was sent or published).`);
        console.log(`  Approved HTML: ${app.deps.artifacts.display(r.html)}`);
        console.log(`  Approved JSON: ${app.deps.artifacts.display(r.json)}`);
        return 0;
      }
      case 'cancel': {
        const { values, positionals } = parse(rest, { reason: { type: 'string' } }, 1);
        const id = resolveAssessmentId(app, positionals[0]);
        cancelAssessment(app.deps, id, values.str('reason') ?? '', reviewerOf(values.str('reviewer')));
        console.log(`Assessment ${id} cancelled.`);
        return 0;
      }
      default:
        throw new GiError('UNKNOWN_COMMAND', `Unknown command "${cmd}". Run "help".`);
    }
  } finally {
    app.close();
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
