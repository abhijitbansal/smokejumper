import { isDeepStrictEqual } from 'node:util';
import { resolve } from 'node:path';
import type { Command } from 'commander';
import { redactDeep, redactText } from '@smokejumper/core';
import { loadSpecs, specFingerprint, type Spec } from '@smokejumper/spec';
import type { Io } from '../io';
import { startedAs } from '../next-steps/launcher';
import { setOutcome } from '../outcome';
import { loadProjectConfig, noConfigMessage } from '../project-config';
import { firstLine, jsonText, plainLine } from '../text';
import { specsYamlProblem } from './plan-write';
import { siteValue } from './review-paths';
import { shellQuote } from './review-pack';
import { resolveRunArg } from './run-ref';
import { runDirProblem, usageError } from './run-files';
import { guarded, type GlobalOptions } from './shared';
import { factsOf, mismatches, notMatching, whyText } from './spec-claims';
import { valueOf as specFieldValue, type RefreshChange, type SpecFacts } from './spec-refresh-plan';
import { patchOf, proposalDigest, PROPOSALS_FILE, readProposals, readSpecMarks, stampOf, writeSpecRefresh, type SpecProposal, type SpecProposalsFile } from './spec-refresh-write';

/**
 * `spec proposals` and `spec accept` (v0.3, D332): the user's yes to a spec edit that a review proposed. They read a run
 * folder (`spec-proposals.json`) and the project's specs, and `accept` writes at most one spec file. They make no run, so they
 * write no run log. The only path a write takes is the `file` of the spec `loadSpecs` returned: the `relFile` of the proposal
 * file is text to show, never a path. What `accept` applies is the proposal the digest names, so what was shown is what is written.
 */

export interface SpecOptions extends GlobalOptions {
  json?: boolean;
  proposal?: string;
}

type State = 'accepted' | 'pending' | 'stale';

const NONE = '(none)';
/** The command that lists the proposals of a run, as the tool was started. */
const showCommand = async (io: Io, dir: string): Promise<string> => `${await startedAs(io)} spec proposals ${shellQuote(dir)}`;

/** JSON-clean copy, so a flow with `expect: undefined` equals one without it. */
const plain = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

/** Whether the spec holds the proposed value of a change. The text of a proposal is redacted, so the spec's value is compared as it is and redacted. */
function holds(spec: Spec, change: RefreshChange): boolean {
  const now = plain(specFieldValue(spec, change.field));
  const after = plain(change.after);
  return isDeepStrictEqual(now, after) || isDeepStrictEqual(redactDeep(now), after);
}

const isApplied = (spec: Spec, proposal: SpecProposal): boolean => proposal.changes.every((change) => holds(spec, change));

/** `accepted`: every proposed value is in the spec; `pending`: the spec is the one the proposal was made against; else `stale` (also a spec that is gone). */
function stateOf(proposal: SpecProposal, spec: Spec | undefined): State {
  if (spec === undefined) return 'stale';
  if (isApplied(spec, proposal)) return 'accepted';
  return specFingerprint(spec) === proposal.base ? 'pending' : 'stale';
}

interface FlowText {
  id: string;
  steps: string[];
  expect?: string;
}

/** The lines of one value of a change, every text through `siteValue` and none cut: the yes covers what is shown. */
function valueLines(field: RefreshChange['field'], value: unknown, label: string): string[] {
  const pad = label === 'now:' ? '      ' : ' ';
  if (field === 'purpose' || field === 'summary' || field === 'criticality') {
    const text = value === undefined ? (field === 'criticality' ? 'normal' : undefined) : String(value);
    return [`    ${label}${pad}${text === undefined ? NONE : siteValue(text)}`];
  }
  const list = (Array.isArray(value) ? value : []) as unknown[];
  if (list.length === 0) return [`    ${label}${pad}${NONE}`];
  const items =
    field === 'flows'
      ? (list as FlowText[]).flatMap((flow) => [
          `      - flow ${siteValue(flow.id)}`,
          ...flow.steps.map((step, i) => `        ${i + 1}. ${siteValue(step)}`),
          ...(flow.expect === undefined ? [] : [`        expect: ${siteValue(flow.expect)}`]),
        ])
      : list.map((item) => `      - ${siteValue(String(item))}`);
  return [`    ${label}`, ...items];
}

const changeLines = (change: RefreshChange): string[] => [`  ${change.field}`, ...valueLines(change.field, change.before, 'now:'), ...valueLines(change.field, change.after, 'proposed:')];

interface Listed {
  proposal: SpecProposal;
  relFile: string;
  state: State;
  digest: string;
  /** what `now:` and the JSON `before` say */
  changes: RefreshChange[];
  /** the spec's status now; absent when the project has no spec with the id */
  status?: Spec['frontmatter']['status'];
  /** of a `pending` proposal: what the spec on disk says needs a yes */
  facts?: SpecFacts;
  /** of a `pending` proposal: what the file claims that the spec does not say */
  problems: string[];
  acceptCommand?: string;
}

/**
 * The changes of a proposal as shown. For a `pending` proposal `before` is the value the spec holds now, not the one in the
 * file: a file edited by hand keeps its `base` and its digest checks only what the file says, so a false `before` would show a
 * diff that is not the one `accept` applies. For a spec that is `pending` the two are the same in an honest file.
 */
function shownChanges(proposal: SpecProposal, spec: Spec | undefined, state: State): RefreshChange[] {
  if (state !== 'pending' || spec === undefined) return proposal.changes;
  return proposal.changes.map((change) => {
    const before = redactDeep(plain(spec.frontmatter[change.field]));
    return { field: change.field, ...(before === undefined ? {} : { before }), after: change.after };
  }) as RefreshChange[];
}

async function listed(dir: string, file: SpecProposalsFile, specs: ReadonlyMap<string, Spec>, started: string): Promise<Listed[]> {
  const marks = await readSpecMarks(file.proposals.flatMap((proposal) => specs.get(proposal.specId) ?? []));
  return file.proposals.map((proposal) => {
    const spec = specs.get(proposal.specId);
    const state = stateOf(proposal, spec);
    const digest = proposalDigest(file, proposal);
    const facts = spec !== undefined && state === 'pending' ? factsOf(proposal, spec, marks.get(spec.id)) : undefined;
    const problems = spec === undefined || facts === undefined ? [] : mismatches(proposal, spec, facts);
    return {
      proposal,
      // the spec's own file name when the project has the spec: the name in the proposal file is only what the review saw
      relFile: spec?.relFile ?? proposal.relFile,
      state,
      digest,
      changes: shownChanges(proposal, spec, state),
      ...(spec === undefined ? {} : { status: spec.frontmatter.status }),
      ...(facts === undefined ? {} : { facts }),
      problems,
      ...(state === 'pending' && problems.length === 0 ? { acceptCommand: `${started} spec accept ${shellQuote(dir)} ${shellQuote(proposal.specId)} --proposal ${digest}` } : {}),
    };
  });
}

/** ` (<why>)` of the first line: the reason of a pending proposal, else only the spec's status, and nothing for a spec that is gone. */
function labelOf({ status, facts }: Listed): string {
  if (status === undefined) return '';
  return ` (${facts === undefined ? `${status} spec` : whyText(status, facts)})`;
}

function textOf(items: readonly Listed[]): string {
  const blocks = items.map((item) => {
    const { proposal, relFile, state, changes, problems, acceptCommand } = item;
    const head = `spec ${plainLine(proposal.specId)} (${plainLine(relFile)}): ${state}${labelOf(item)}`;
    if (state === 'accepted') return [head];
    if (state === 'stale') return [head, '  the spec changed since this proposal; review again'];
    const last = problems.length === 0 ? `  accept: ${acceptCommand}` : `  not offered for accept: ${notMatching(problems)}`;
    return [head, ...changes.flatMap(changeLines), last];
  });
  return blocks.map((lines) => `${lines.join('\n')}\n`).join('\n');
}

/** One entry of `--json`: every label is the spec's (spec-claims.ts), none is the proposal file's. */
function jsonOf({ proposal, relFile, state, digest, changes, status, facts, problems, acceptCommand }: Listed): Record<string, unknown> {
  return {
    specId: proposal.specId,
    relFile,
    ...(status === undefined ? {} : { status }),
    ...(facts?.why === undefined ? {} : { why: facts.why }),
    ...(status === 'draft' && facts !== undefined && facts.yours.length > 0 ? { yours: facts.yours } : {}),
    ...(proposal.stamp === undefined ? {} : { stamp: proposal.stamp }),
    state,
    digest,
    changes,
    ...(problems.length === 0 ? {} : { mismatch: problems }),
    ...(acceptCommand === undefined ? {} : { acceptCommand }),
  };
}

type Project = { ok: true; specs: Map<string, Spec> } | { ok: false; message: string };

/**
 * The specs of the project the command runs in. A config or spec folder that cannot be read is a message, not a throw, and
 * so is, for a command that writes a spec, a `specs.yaml` that cannot be read safely (D424).
 */
async function loadProject(io: Io, options: GlobalOptions, writes = false): Promise<Project> {
  try {
    const { cwd, config, search } = await loadProjectConfig(io, options);
    if (config === null) return { ok: false, message: noConfigMessage(cwd, 'run-made-for', search) };
    const unsafe = writes ? await specsYamlProblem(resolve(config.root, config.specsDir), config.root) : null;
    if (unsafe !== null) return { ok: false, message: plainLine(unsafe) };
    const loaded = await loadSpecs(resolve(config.root, config.specsDir), config.root);
    if (loaded.errors.length > 0) io.err(`warning: ${loaded.errors.length} spec file(s) in ${plainLine(config.specsDir)} are invalid and were not read\n`);
    return { ok: true, specs: new Map(loaded.specs.map((s) => [s.id, s])) };
  } catch (e) {
    return { ok: false, message: plainLine(redactText(firstLine((e as Error).message))) };
  }
}

type Opened = { ok: true; dir: string; file: SpecProposalsFile } | { ok: false; code: number };

/** The run a command works on and its proposals, or the exit code of the error it printed. */
async function openRun(io: Io, options: SpecOptions, runArg: string | undefined): Promise<Opened> {
  const run = await resolveRunArg(io, options, runArg, PROPOSALS_FILE);
  if (!run.ok) return { ok: false, code: usageError(io, run.message) };
  // the accept command is printed to be pasted into a shell: a newline in the path would break it
  const problem = runDirProblem(run.dir);
  if (problem !== null) return { ok: false, code: usageError(io, problem) };
  const file = await readProposals(run.dir);
  if ('error' in file) return { ok: false, code: usageError(io, file.error) };
  return { ok: true, dir: run.dir, file };
}

/**
 * `smokejumper spec proposals [run] [--json]`: the proposals of a run (default `latest`), each with its live state against the
 * project's specs, what changes as now and proposed, and the command that accepts it. Reads only. Exit 0 (also with no
 * proposal), or 2 for a run or a file that cannot be read.
 */
export async function runSpecProposals(runArg: string | undefined, options: SpecOptions, io: Io): Promise<number> {
  return guarded(io, options, async () => {
    const opened = await openRun(io, options, runArg);
    if (!opened.ok) return opened.code;
    const { dir, file } = opened;
    setOutcome(io, 'spec', { proposals: file.proposals.length });
    let items: Listed[] = [];
    if (file.proposals.length > 0) {
      const project = await loadProject(io, options);
      if (!project.ok) return usageError(io, project.message);
      items = await listed(dir, file, project.specs, await startedAs(io));
    }
    if (options.json === true) {
      io.out(`${jsonText({ source: file.source, stamp: file.stamp, proposals: items.map(jsonOf) })}\n`);
      return 0;
    }
    io.out(items.length === 0 ? 'no proposals in this run\n' : textOf(items));
    return 0;
  });
}

/**
 * `smokejumper spec accept <run> <spec-id> --proposal <digest>`: applies exactly the one proposal that the digest names, after
 * a yes the user gave to what `spec proposals` showed. Refused (exit 2, nothing written) when the digest is not the one of the
 * proposal now, when the spec is not the one the proposal was made against, when the file claims a status, reason or field of
 * the user's that the spec does not say (spec-claims.ts), or when the writer refuses. The spec's `status` is
 * never changed. A proposal whose values the spec already holds is `already applied`, exit 0, and nothing is written.
 */
export async function runSpecAccept(runArg: string | undefined, specId: string, options: SpecOptions, io: Io): Promise<number> {
  return guarded(io, options, async () => {
    const opened = await openRun(io, options, runArg);
    if (!opened.ok) return opened.code;
    const { dir, file } = opened;
    setOutcome(io, 'spec', { proposals: file.proposals.length });
    if (options.proposal === undefined) {
      return usageError(io, `--proposal <digest> is required: it is the digest on the accept line of \`${await showCommand(io, dir)}\` (also the digest key of --json)`);
    }
    const proposal = file.proposals.find((p) => p.specId === specId);
    if (proposal === undefined) {
      const ids = file.proposals.map((p) => plainLine(p.specId));
      return usageError(io, `no proposal for spec ${plainLine(specId)} in this run; specs with a proposal: ${ids.join(', ') || 'none'}`);
    }
    if (options.proposal !== proposalDigest(file, proposal)) {
      return usageError(io, `the proposal changed since it was shown; run ${await showCommand(io, dir)} again`);
    }
    const project = await loadProject(io, options, true);
    if (!project.ok) return usageError(io, project.message);
    const name = plainLine(proposal.specId);
    const spec = project.specs.get(proposal.specId);
    if (spec === undefined) return usageError(io, `spec ${name}: the project has no spec with that id now; nothing was written`);
    if (isApplied(spec, proposal)) {
      setOutcome(io, 'spec', { accepted: true });
      io.out(`spec ${name}: already applied\n`);
      return 0;
    }
    if (specFingerprint(spec) !== proposal.base) return usageError(io, `spec ${name} changed since the proposal was made; nothing was written. Review again.`);
    const marks = (await readSpecMarks([spec])).get(spec.id);
    const problems = mismatches(proposal, spec, factsOf(proposal, spec, marks));
    if (problems.length > 0) return usageError(io, `spec ${name}: nothing was written: ${notMatching(problems)}`);
    const [result] = await writeSpecRefresh([{ spec, patch: patchOf(file, proposal), base: proposal.base }], { mode: 'accept', stamp: stampOf(file, proposal) });
    if (result === undefined || !result.written) return usageError(io, `spec ${name}: not written: ${result === undefined ? 'no result' : plainLine(result.detail)}`);
    setOutcome(io, 'spec', { accepted: true });
    io.out(`spec ${name}: accepted (${plainLine(spec.relFile)})\n`);
    return 0;
  });
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  const spec = program.command('spec').description('show or accept the spec edits that a review proposed');
  spec
    .command('proposals')
    .description("list the spec edits a review proposed, each as now and proposed, with the command that accepts it (never writes)")
    .argument('[run]', 'a run directory, a run id, <name>, <name>/<id>, or "latest" (default)')
    .option('--json', 'print the result as JSON on stdout')
    .action(async (run: string | undefined, _opts: SpecOptions, cmd: Command) => {
      setCode(await runSpecProposals(run, cmd.optsWithGlobals<SpecOptions>(), io));
    });
  spec
    .command('accept')
    .description('apply one proposed spec edit to the spec file, after the user said yes to what spec proposals showed')
    .argument('<run>', 'a run directory, a run id, <name>, <name>/<id>, or "latest"')
    .argument('<spec-id>', 'the spec whose proposal to apply')
    .option('--proposal <digest>', 'the digest of the proposal, as spec proposals prints it (required)')
    .action(async (run: string, specId: string, _opts: SpecOptions, cmd: Command) => {
      setCode(await runSpecAccept(run, specId, cmd.optsWithGlobals<SpecOptions>(), io));
    });
}
