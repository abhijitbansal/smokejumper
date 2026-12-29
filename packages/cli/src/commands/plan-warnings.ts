/**
 * What `plan --ingest` can tell about a flow from the page text of its pack, before any run takes a step: a `Click` that
 * names no element or several, a `Select` whose choice two drop-down lists have, and an `expect` that holds before the flow starts. Warnings only: an answer that is accepted
 * stays accepted, and the run decides. Steps and sentences are parsed by the rules the run uses (`@smokejumper/ai`), and
 * matched in the run's order: controls before texts, a whole name before a part of one, and several never settled, but
 * that plain links to one address count as one (`flow-places.ts` in `@smokejumper/ai`), unless the step deletes or signs
 * out or they lead to the page itself. Page text shows no script handler and no target of a link, so of other links with
 * one address a warning says only that a run may stop there.
 */
import { namesADeed, parseExpectRule, parseStepRule, urlAssertionHolds, type RuleCandidate } from '@smokejumper/ai';
import { redactText } from '@smokejumper/core';
import { splitNth, type Flow } from '@smokejumper/spec';
import { plainLine } from '../text';
import type { PlanPackRoute } from './plan-answer';
import { readRunFile } from './run-files';

/** One line of the page text: what kind of element, its accessible name, and the text written after it. */
interface Node {
  role: string;
  name?: string;
  text?: string;
  /** a link's address, as the page wrote it */
  url?: string;
  /** the element this one stands directly in */
  parent?: Node;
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

const URL_ITEM = '/url: ';

/** The element one line of a snapshot is, or `null` for a line in no known shape. */
function nodeOf(item: string): Node | null {
  // a whole line is quoted when it holds a character YAML reads: `- 'link "a: b"':`
  const key = item.startsWith("'") ? scalar(item.slice(0, item.lastIndexOf("'") + 1)) + item.slice(item.lastIndexOf("'") + 1) : item;
  const [, role, name, text] = ROLE_AND_NAME.exec(key) ?? [];
  if (role === undefined) return null;
  return { role, ...(name === undefined ? {} : { name: squeezed(scalar(name)) }), ...(text === undefined ? {} : { text: squeezed(scalar(text)) }) };
}

/** The elements of a saved accessibility snapshot, line by line, a link with the address written under it. */
function nodesOf(snapshot: string): Node[] {
  const nodes: Node[] = [];
  /** the elements a line may be inside of, the nearest last */
  const open: Array<{ indent: number; node: Node }> = [];
  for (const line of snapshot.split('\n')) {
    const item = NODE.exec(line)?.[1];
    if (item === undefined) continue;
    const indent = line.length - line.trimStart().length;
    while ((open.at(-1)?.indent ?? -1) >= indent) open.pop();
    if (item.startsWith(URL_ITEM)) {
      const link = open.at(-1)?.node;
      if (link !== undefined) link.url = scalar(item.slice(URL_ITEM.length));
      continue;
    }
    const node = nodeOf(item);
    if (node === null) continue;
    const parent = open.at(-1)?.node;
    if (parent !== undefined) node.parent = parent;
    nodes.push(node);
    open.push({ indent, node });
  }
  return nodes;
}

const holds = (whole: string, part: string): boolean => whole.toLowerCase().includes(part.toLowerCase());
const onPage = (nodes: readonly Node[], text: string): boolean => nodes.some((n) => holds(n.name ?? '', text) || holds(n.text ?? '', text));

/** The roles a `Click` asks, in the order of the run. */
const controlRoles = (alternatives: readonly RuleCandidate[]): string[] =>
  alternatives.flatMap((alt) => ('target' in alt && alt.target !== undefined && 'role' in alt.target ? [alt.target.role] : []));

/**
 * `mayTake`: the several may be one choice for a run, which takes the first when they are plain links to one address.
 * `one-address`: links that all have one address. `unshown`: menu items, for which page text shows no address.
 */
type MayTake = 'one-address' | 'unshown';
type Answer = { found: true } | { found: false; several: number; mayTake?: MayTake };

/** `deed`: the step signs out or deletes, and a run then takes none of several, whatever they are. */
function mayTakeOf(role: string, found: readonly Node[], pageURL: string, deed: boolean): MayTake | undefined {
  if (deed) return undefined;
  if (role === 'menuitem') return 'unshown';
  return role === 'link' && leadToOneAddress(found, pageURL) ? 'one-address' : undefined;
}

/** The roles that a run asks by a part of a name only when no text says the name exactly (D471). */
const TOGGLE_ROLES: ReadonlySet<string> = new Set(['switch', 'checkbox', 'radio']);

const withoutFragment = (address: string): string => address.split('#')[0] as string;

/**
 * The address a link leads to; `null` for one that is surely not plain: none, `#`, not http(s), or this page again. With a
 * fragment the page itself can be a plain link, when the fragment names an element of it, which page text does not show.
 */
function addressOf(node: Node, pageURL: string): string | null {
  if (node.url === undefined || node.url === '' || node.url === '#') return null;
  try {
    const at = new URL(node.url, pageURL);
    const again = at.hash === '' && withoutFragment(at.href) === withoutFragment(new URL(pageURL).href);
    return /^https?:$/.test(at.protocol) && !again ? at.href : null;
  } catch {
    return null;
  }
}

function leadToOneAddress(links: readonly Node[], pageURL: string): boolean {
  const addresses = new Set(links.map((link) => addressOf(link, pageURL)));
  return addresses.size === 1 && !addresses.has(null);
}

/**
 * One pass of the run over the roles: the first role that one element answers for is taken, also after a role that several
 * answered for. Links are one choice only when no earlier role was left open.
 */
function answering(nodes: readonly Node[], roles: readonly string[], matches: (node: Node) => boolean, page: { url: string; deed: boolean }): Answer {
  let several = 0;
  let choice: Answer | undefined;
  for (const role of roles) {
    const found = nodes.filter((n) => n.role === role && matches(n));
    if (found.length === 1) return { found: true };
    if (found.length === 0) continue;
    const mayTake = several === 0 ? mayTakeOf(role, found, page.url, page.deed) : undefined;
    if (mayTake === undefined) several = Math.max(several, found.length);
    else choice ??= { found: false, several: found.length, mayTake };
  }
  return choice ?? { found: false, several };
}

/** Whether one control answers, by its whole name and then by a part of it; else how many shared a name. */
function controlsNamed(nodes: readonly Node[], roles: readonly string[], name: string, page: { url: string; deed: boolean }): Answer {
  // whether a text says the name, and a box has it whole, a run asks without case
  const says = (written: string | undefined): boolean => written?.toLowerCase() === name.toLowerCase();
  const said = nodes.some((n) => says(n.name) || says(n.text));
  const partOnly = (role: string): boolean => TOGGLE_ROLES.has(role) && !nodes.some((n) => n.role === role && says(n.name));
  const passes = [
    { roles, matches: (n: Node) => n.name === name },
    { roles: said ? roles.filter((role) => !partOnly(role)) : roles, matches: (n: Node) => holds(n.name ?? '', name) },
  ];
  for (const pass of passes) {
    const answer = answering(nodes, pass.roles, pass.matches, page);
    if (answer.found || answer.several > 1) return answer;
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

/** What is said of several controls of one name. It names no address: page text is untrusted and may hold a secret. */
function severalWords(name: string, { several, mayTake }: { several: number; mayTake?: MayTake }): string {
  const counted = `${several} controls of the page are named "${name}"`;
  if (mayTake === 'one-address') return `${counted}, all links to one address: the page text does not show that they are plain links, so a run may stop here`;
  if (mayTake === 'unshown') return `${counted}: the page text does not show whether they are links to one address, so a run may stop here`;
  return `${counted}, so a run takes ${several === 2 ? 'neither' : 'none of them'}`;
}

function clickWarning(flow: Flow, nodes: readonly Node[], cut: boolean, pageURL: string): string | null {
  const click = firstClick(flow.steps);
  if (click === null) return null;
  const answer = controlsNamed(nodes, click.roles, click.name, { url: pageURL, deed: namesADeed(click.step) });
  if (answer.found) return null;
  const said = `"${click.step}": `;
  const nth = splitNth(click.step)?.nth;
  if (nth !== undefined && answer.several > 1) return nth <= answer.several ? null : `${said}${answer.several} controls of the page are named "${click.name}", so there is no (nth ${nth})`;
  if (answer.several > 1) return `${said}${severalWords(click.name, answer)}`;
  // no control: a run then looks in the page's text; a cut text, or fields set before, leave room for the name
  if (cut || click.afterFields || onPage(nodes, click.name)) return null;
  return `${said}nothing on the page as the pack has it is named "${click.name}"`;
}

/** The choice a `Select` step names with no list; `null` for any other step. */
function choiceAlone(step: string): string | null {
  const alternatives = parseStepRule(step) ?? [];
  const option = alternatives.find((alt) => alt.kind === 'click' && 'role' in alt.target && alt.target.role === 'option');
  return option !== undefined && 'target' in option && option.target !== undefined && 'name' in option.target ? squeezed(option.target.name) : null;
}

/** The `combobox` whose closed list holds `node`, groups and all; none for a choice that stands in an open `listbox`. */
function closedListOf(node: Node): Node | undefined {
  for (let held = node.parent; held !== undefined && held.role !== 'listbox'; held = held.parent) if (held.role === 'combobox') return held;
  return undefined;
}

/**
 * A run takes the choice of a `Select` with no list named from the one list that has an option of exactly that text. Said
 * when two have it or none has it in these letters, and only when the page text holds every choice of that name in the
 * closed list of a `combobox` and no radio button has the name; the choices of an open list stand in a `listbox` and are
 * clicked.
 */
function selectWarnings(flow: Flow, nodes: readonly Node[]): string[] {
  return flow.steps.flatMap((step) => {
    const choice = choiceAlone(step);
    if (choice === null) return [];
    const named = (role: string): Node[] => nodes.filter((n) => n.role === role && n.name?.toLowerCase() === choice.toLowerCase());
    const options = named('option');
    if (named('radio').length > 0 || options.length === 0 || options.some((n) => closedListOf(n) === undefined)) return [];
    const exact = options.filter((n) => n.name === choice);
    if (exact.length === 0) {
      const shown = redactText(options[0]?.name ?? '');
      return [`"${step}": "${choice}" is "${shown}" in the drop-down list, and a run looks for the exact words: write Select "${shown}"`];
    }
    const lists = [...new Set(exact.map(closedListOf))];
    if (lists.length < 2) return [];
    const list = lists.find((held) => held?.name)?.name;
    const from = list === undefined ? '<the name of the list>' : redactText(list);
    return [`"${step}": "${choice}" is a choice of ${lists.length} drop-down lists, and a run cannot tell which one is meant: write Select "${choice}" from "${from}"`];
  });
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
    [clickWarning(flow, nodes, route.textCut === true, route.url), ...selectWarnings(flow, nodes), expectWarning(flow, nodes, route.url, baseURL)]
      .filter((warning) => warning !== null)
      .map((warning) => `warning: ${plainLine(redactText(route.route))}, flow ${plainLine(flow.id)}: ${plainLine(warning)}\n`),
  );
}
