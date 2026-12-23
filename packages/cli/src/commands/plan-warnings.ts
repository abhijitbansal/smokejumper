/**
 * What `plan --ingest` can tell about a flow from the page text of its pack, before any run takes a step: a `Click` that
 * names no element or several, and an `expect` that holds before the flow starts. Warnings only: an answer that is accepted
 * stays accepted, and the run decides. Steps and sentences are parsed by the rules the run uses (`@smokejumper/ai`), and
 * matched in the run's order: controls before texts, a whole name before a part of one, and several never settled.
 */
import { parseExpectRule, parseStepRule, urlAssertionHolds, type RuleCandidate } from '@smokejumper/ai';
import { redactText } from '@smokejumper/core';
import type { Flow } from '@smokejumper/spec';
import { plainLine } from '../text';
import type { PlanPackRoute } from './plan-answer';
import { readRunFile } from './run-files';

/** One line of the page text: what kind of element, its accessible name, and the text written after it. */
interface Node {
  role: string;
  name?: string;
  text?: string;
}

const NODE = /^\s*- (.*)$/;
const ROLE_AND_NAME = /^([a-z]+)(?: ("(?:\\.|[^"\\])*"))?(?: \[[^\]]*\])*(?::(?: (.*))?)?$/;

/** A YAML scalar as Playwright writes one: quoted when it must be. */
function scalar(written: string): string {
  if (written.startsWith('"')) {
    try {
      return JSON.parse(written) as string;
    } catch {
      return written;
    }
  }
  return written.startsWith("'") && written.endsWith("'") ? written.slice(1, -1).replace(/''/g, "'") : written;
}

const squeezed = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** The elements of a saved accessibility snapshot, line by line; a line in no known shape is passed over. */
function nodesOf(snapshot: string): Node[] {
  return snapshot.split('\n').flatMap((line) => {
    const item = NODE.exec(line)?.[1];
    if (item === undefined) return [];
    // a whole line is quoted when it holds a character YAML reads: `- 'link "a: b"':`
    const key = item.startsWith("'") ? scalar(item.slice(0, item.lastIndexOf("'") + 1)) + item.slice(item.lastIndexOf("'") + 1) : item;
    const [, role, name, text] = ROLE_AND_NAME.exec(key) ?? [];
    if (role === undefined) return [];
    return [{ role, ...(name === undefined ? {} : { name: squeezed(scalar(name)) }), ...(text === undefined ? {} : { text: squeezed(scalar(text)) }) }];
  });
}

const holds = (whole: string, part: string): boolean => whole.toLowerCase().includes(part.toLowerCase());
const onPage = (nodes: readonly Node[], text: string): boolean => nodes.some((n) => holds(n.name ?? '', text) || holds(n.text ?? '', text));

/** The roles a `Click` asks, in the order of the run. */
const controlRoles = (alternatives: readonly RuleCandidate[]): string[] =>
  alternatives.flatMap((alt) => ('target' in alt && alt.target !== undefined && 'role' in alt.target ? [alt.target.role] : []));

type Answer = { found: true } | { found: false; several: number };

/** Whether one control answers, by its whole name and then by a part of it; else how many shared a name. */
function controlsNamed(nodes: readonly Node[], roles: readonly string[], name: string): Answer {
  const matchers = [(n: Node) => n.name === name, (n: Node) => holds(n.name ?? '', name)];
  for (const matches of matchers) {
    const counts = roles.map((role) => nodes.filter((n) => n.role === role && matches(n)).length);
    if (counts.includes(1)) return { found: true };
    const several = Math.max(0, ...counts);
    if (several > 1) return { found: false, several };
  }
  return { found: false, several: 0 };
}

/** The name a `Click` step looks for, and its roles; `null` for a step that is no click. */
function clickOf(step: string): { name: string; roles: string[] } | null {
  const alternatives = parseStepRule(step);
  const first = alternatives?.[0];
  if (alternatives === null || first === undefined || first.kind !== 'click' || !('name' in first.target)) return null;
  return { name: squeezed(first.target.name), roles: controlRoles(alternatives) };
}

/** A step that fills or chooses leaves the page it is on; after any other the page text of the pack may no longer be it. */
const STAYS = new Set(['fill', 'select', 'check', 'uncheck']);

/** The first click of a flow that is taken on the page the pack read, and whether fields were set before it. */
function firstClick(steps: readonly string[]): { step: string; name: string; roles: string[]; afterFields: boolean } | null {
  for (const [index, step] of steps.entries()) {
    const click = clickOf(step);
    if (click !== null) return { step, ...click, afterFields: index > 0 };
    const kind = parseStepRule(step)?.[0]?.kind;
    if (kind === undefined || !STAYS.has(kind)) return null;
  }
  return null;
}

function clickWarning(flow: Flow, nodes: readonly Node[], cut: boolean): string | null {
  const click = firstClick(flow.steps);
  if (click === null) return null;
  const answer = controlsNamed(nodes, click.roles, click.name);
  if (answer.found) return null;
  const said = `"${click.step}": `;
  if (answer.several > 1) return `${said}${answer.several} controls of the page are named "${click.name}", so a run takes neither`;
  // no control: a run then looks in the page's text; a cut text, or fields set before, leave room for the name
  if (cut || click.afterFields || onPage(nodes, click.name)) return null;
  return `${said}nothing on the page as the pack has it is named "${click.name}"`;
}

function expectWarning(flow: Flow, nodes: readonly Node[], url: string, baseURL: string): string | null {
  const assertions = flow.expect === undefined ? null : parseExpectRule(flow.expect);
  if (assertions === null) return null;
  const all = assertions.every((a) => {
    if (a.kind === 'url') return urlAssertionHolds(url, baseURL, a.pathIncludes, a.anchored === true);
    return a.kind === 'visible' && 'text' in a.target && onPage(nodes, a.target.text);
  });
  return all ? 'its expect already holds on the page before the first step, so it would pass whatever the steps do' : null;
}

/** The page text of a route as `plan --pack` wrote it beside `pack.json`; `null` when there is none to read. */
async function snapshotOf(planDir: string, route: PlanPackRoute): Promise<string | null> {
  const name = /^plan[/\\](\d+\.yml)$/.exec(route.snapshot)?.[1];
  if (name === undefined) return null;
  try {
    return await readRunFile(planDir, name);
  } catch {
    return null;
  }
}

/** The warning lines of the flows of one drafted route. */
export async function flowWarnings(planDir: string, route: PlanPackRoute, flows: readonly Flow[], baseURL: string): Promise<string[]> {
  const snapshot = flows.length === 0 ? null : await snapshotOf(planDir, route);
  if (snapshot === null) return [];
  const nodes = nodesOf(snapshot);
  return flows.flatMap((flow) =>
    [clickWarning(flow, nodes, route.textCut === true), expectWarning(flow, nodes, route.url, baseURL)]
      .filter((warning) => warning !== null)
      .map((warning) => `warning: ${plainLine(redactText(route.route))}, flow ${plainLine(flow.id)}: ${plainLine(warning)}\n`),
  );
}
