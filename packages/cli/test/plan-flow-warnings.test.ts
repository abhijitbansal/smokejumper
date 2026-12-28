import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { flowWarnings } from '../src/commands/plan-warnings';
import type { PlanPack, PlanPackRoute } from '../src/commands/plan-answer';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { configYaml } from './helpers';

// `plan --ingest` reads the page text of the pack and says which steps a run could not take. It never refuses an answer for it.

const SNAPSHOT = `- banner:
  - link "Pricing":
    - /url: /pricing
  - button "Pricing"
- main:
  - heading "Choose a plan" [level=1]
  - button "Choose Pro"
  - button "Choose Pro"
  - button "Add"
  - button "Add to the list"
  - 'link "Guide: getting started"':
    - /url: /guide
  - generic: Compare every plan
  - textbox "Email"
`;

interface Flow {
  id: string;
  steps: string[];
  expect?: string;
}

async function ingest(flows: Flow[], route: Partial<PlanPackRoute> = {}, snapshot = SNAPSHOT): Promise<{ code: number; warnings: string[]; stderr: string; stdout: string }> {
  const cwd = await makeTempDir('sj-plan-warnings-');
  const runDir = join(cwd, '.smokejumper', 'runs', '20261223-090000-abcd');
  const planDir = join(runDir, 'plan');
  await mkdir(planDir, { recursive: true });
  await writeFile(join(cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://127.0.0.1:1', framework: 'generic' }));
  await writeFile(join(planDir, '1.yml'), snapshot);
  const answerPath = join(planDir, 'answer.json');
  const pack: PlanPack = {
    schemaVersion: 1,
    runDir,
    configPath: join(cwd, 'smokejumper.config.yaml'),
    specsDir: join(cwd, 'smokejumper', 'specs'),
    baseURL: 'http://localhost:3100',
    routes: [{ route: '/pricing', url: 'http://localhost:3100/pricing', title: 'Pricing', links: [], snapshot: 'plan/1.yml', ...route }],
    answerPath,
    ingestCommand: 'x',
  };
  await writeFile(join(planDir, 'pack.json'), JSON.stringify(pack));
  await writeFile(answerPath, JSON.stringify({ drafter: {}, drafts: [{ route: '/pricing', purpose: 'Compare the plans.', flows, invariants: [] }] }));
  const f = fakeIo(cwd);
  const code = await runCli(['plan', '--ingest', answerPath], f.io);
  return { code, stdout: f.stdout(), stderr: f.stderr(), warnings: f.stderr().split('\n').filter((line) => line.startsWith('warning:')) };
}

const flow = (steps: string[], expectText?: string): Flow => ({ id: 'a-flow', steps, ...(expectText === undefined ? {} : { expect: expectText }) });
const WHERE = 'warning: /pricing, flow a-flow:';

describe('plan --ingest about a Click of a flow', () => {
  it('warns when the name is on no element, and still writes the draft and its proposal', async () => {
    const r = await ingest([flow(['Click Buy now'])]);

    expect(r.code).toBe(0);
    expect(r.warnings).toEqual([`${WHERE} "Click Buy now": nothing on the page as the pack has it is named "Buy now"`]);
    expect(r.stdout).toContain('drafted pricing');
    expect(r.stderr).toContain('proposal (flows)');
  });

  it('warns when several controls have the name', async () => {
    const r = await ingest([flow(['Click Choose Pro'])]);
    expect(r.warnings).toEqual([`${WHERE} "Click Choose Pro": 2 controls of the page are named "Choose Pro", so a run takes neither`]);
  });

  it('says nothing when the step says which of them it means, and warns when there are not that many', async () => {
    expect((await ingest([flow(['Click Choose Pro (nth 2)'])])).warnings).toEqual([]);
    expect((await ingest([flow(['Click Choose Pro (nth 3)'])])).warnings).toEqual([`${WHERE} "Click Choose Pro (nth 3)": 2 controls of the page are named "Choose Pro", so there is no (nth 3)`]);
  });

  it.each([
    ['one control has it', 'Click Add to the list'],
    ['one control has exactly it and another holds it', 'Click Add'],
    ['a button and a link have it: a run asks the button first', 'Click Pricing'],
    ['the link is asked for by name', 'Click the Pricing link'],
    ['the name holds a colon', 'Click "Guide: getting started"'],
    ['it is a part of one name', 'Click getting started'],
    ['it is only a text of the page', 'Click Compare every plan'],
    ['the step is no click', 'Fill Email with a@b.example'],
  ])('says nothing when %s', async (_name, step) => {
    const r = await ingest([flow([step])]);
    expect(r.warnings).toEqual([]);
    expect(r.code).toBe(0);
  });

  it('judges a click after fields were filled, but claims nothing absent then: a field can bring up new controls', async () => {
    expect((await ingest([flow(['Fill Email with a@b.example', 'Click Choose Pro'])])).warnings).toHaveLength(1);
    expect((await ingest([flow(['Fill Email with a@b.example', 'Click Buy now'])])).warnings).toEqual([]);
  });

  it.each([
    ['another click', 'Click Add'],
    ['a key press', 'Press Enter'],
    ['a navigation', 'Go to /guide'],
  ])('judges no click after %s: the page may be another one', async (_name, first) => {
    expect((await ingest([flow([first, 'Click Buy now'])])).warnings).toEqual([]);
  });

  it('claims nothing absent when the page text was cut', async () => {
    const r = await ingest([flow(['Click Buy now']), { id: 'b-flow', steps: ['Click Choose Pro'] }], { textCut: true });
    expect(r.warnings).toEqual(['warning: /pricing, flow b-flow: "Click Choose Pro": 2 controls of the page are named "Choose Pro", so a run takes neither']);
  });

  it('says nothing when the page text of the pack cannot be read', async () => {
    const r = await ingest([flow(['Click Buy now'])], { snapshot: 'plan/9.yml' });
    expect(r.warnings).toEqual([]);
    expect(r.code).toBe(0);
  });
});

/** A page text with one link or control per line, each link with the address it is given. */
const links = (...addresses: string[]): string => addresses.map((address) => `- link "Read more":\n  - /url: "${address}"`).join('\n');
const namedLinks = (name: string, address: string): string => links(address, address).replaceAll('Read more', name);
const MAY_STOP = 'all links to one address: the page text does not show that they are plain links, so a run may stop here';
const clicked = async (step: string, snapshot: string): Promise<string[]> => (await ingest([flow([step])], {}, snapshot)).warnings;
const readMore = (rest: string): string => `${WHERE} "Click Read more": ${rest}`;

describe('plan --ingest about a Click that several elements answer', () => {
  it.each([
    ['two links', ['/a?secret=1', '/a?secret=1'], 2],
    ['three links', ['/a', '/a', '/a'], 3],
    ['one address written in two ways', ['/a', 'http://localhost:3100/a'], 2],
  ])('says a run may stop at %s to one address, and names no address', async (_name, addresses, count) => {
    expect(await clicked('Click Read more', links(...addresses))).toEqual([readMore(`${count} controls of the page are named "Read more", ${MAY_STOP}`)]);
  });

  it.each([
    ['two addresses', ['/a', '/b'], '2 controls of the page are named "Read more", so a run takes neither'],
    ['two queries', ['/a?page=1', '/a?page=2'], '2 controls of the page are named "Read more", so a run takes neither'],
    ['two fragments', ['/a#one', '/a#two'], '2 controls of the page are named "Read more", so a run takes neither'],
    ['two links that lead nowhere', ['#', '#'], '2 controls of the page are named "Read more", so a run takes neither'],
    ['two scripts', ['javascript:void(0)', 'javascript:void(0)'], '2 controls of the page are named "Read more", so a run takes neither'],
    ['three addresses', ['/a', '/b', '/a'], '3 controls of the page are named "Read more", so a run takes none of them'],
  ])('says a run takes none for %s', async (_name, addresses, said) => {
    expect(await clicked('Click Read more', links(...addresses))).toEqual([readMore(said)]);
  });

  it('says a run may stop at menu items, whose addresses the page text does not show', async () => {
    const snapshot = '- menuitem "Read more"\n- menuitem "Read more"\n';
    expect(await clicked('Click Read more', snapshot)).toEqual([readMore('2 controls of the page are named "Read more": the page text does not show whether they are links to one address, so a run may stop here')]);
  });

  it('counts no links as one after two buttons of the name, which leave the step open', async () => {
    const snapshot = `- button "Read more"\n- button "Read more"\n${links('/a', '/a')}`;
    expect(await clicked('Click Read more', snapshot)).toEqual([readMore('2 controls of the page are named "Read more", so a run takes neither')]);
  });

  it('says nothing when a later kind of control has the name once: a run takes the link or that', async () => {
    expect(await clicked('Click Read more', `${links('/a', '/a')}\n- tab "Read more"`)).toEqual([]);
  });

  const toggles = '- switch "Archive and delete all"\n- switch "Archive old mail"\n- checkbox "Archive drafts"\n- checkbox "Archive spam"\n';

  it('says nothing when a text says the name exactly: a run takes the text, not a switch that has it in part', async () => {
    expect(await clicked('Click Archive', `${toggles}- heading "Archive" [level=2]\n`)).toEqual([]);
  });

  it('warns of switches that have the name in part when no text says it exactly', async () => {
    expect(await clicked('Click Archive', `${toggles}- text: The Archive holds old mail\n`)).toEqual([`${WHERE} "Click Archive": 2 controls of the page are named "Archive", so a run takes neither`]);
  });

  it('compares the name a text says without case, as a run does', async () => {
    expect(await clicked('Click archive', `${toggles}- heading "Archive" [level=2]\n`)).toEqual([]);
  });

  it('still asks a kind of box by a part of its name when one of that kind is named whole in another case', async () => {
    const snapshot = '- switch "Archive"\n- switch "Archive old mail"\n- text: Archive\n';
    expect(await clicked('Click archive', snapshot)).toEqual([`${WHERE} "Click archive": 2 controls of the page are named "archive", so a run takes neither`]);
  });

  it.each([
    ['links under a name that deletes', 'Delete', namedLinks('Delete', '/a')],
    ['links under a name that signs out', 'Sign out', namedLinks('Sign out', '/a')],
    ['menu items under a name that signs out', 'Log out', '- menuitem "Log out"\n- menuitem "Log out"\n'],
    ['links to the page itself', 'Plans', namedLinks('Plans', '/pricing')],
    ['links to the page itself with an empty fragment', 'Plans', namedLinks('Plans', 'http://localhost:3100/pricing#')],
  ])('says a run takes none of %s', async (_name, name, snapshot) => {
    expect(await clicked(`Click ${name}`, snapshot)).toEqual([`${WHERE} "Click ${name}": 2 controls of the page are named "${name}", so a run takes neither`]);
  });

  it('says only that a run may stop at links to a fragment of the page, which can name an element of it', async () => {
    expect(await clicked('Click Read more', links('#plans', '#plans'))).toEqual([readMore(`2 controls of the page are named "Read more", ${MAY_STOP}`)]);
  });

  it('still asks a button by a part of its name when a text says the name exactly', async () => {
    const snapshot = '- button "Archive all"\n- button "Archive one"\n- heading "Archive" [level=2]\n';
    expect(await clicked('Click Archive', snapshot)).toEqual([`${WHERE} "Click Archive": 2 controls of the page are named "Archive", so a run takes neither`]);
  });
});

describe('plan --ingest about the expect of a flow', () => {
  const already = `${WHERE} its expect already holds on the page before the first step, so it would pass whatever the steps do`;

  it.each([
    ['a text that is shown', 'shows "choose a plan"'],
    ['the address of the page', 'URL contains /pricing'],
    ['both', 'shows "Choose a plan" and URL contains /pricing'],
  ])('warns when it is %s', async (_name, expected) => {
    expect((await ingest([flow(['Click Add'], expected)])).warnings).toEqual([already]);
  });

  it.each([
    ['a text that is not shown yet', 'shows "Checkout"'],
    ['one of two that does not hold', 'shows "Choose a plan" and URL contains /checkout'],
    ['a sentence only a model can read', 'the basket holds one item'],
  ])('says nothing for %s', async (_name, expected) => {
    expect((await ingest([flow(['Click Add'], expected)])).warnings).toEqual([]);
  });
});

describe('plan --ingest about its proposals', () => {
  it('says them in one sentence', async () => {
    const r = await ingest([flow(['Click Add'], 'shows "Checkout"')]);

    expect(r.stderr.split('\n').filter((line) => line.includes('proposal (flows)'))).toHaveLength(1);
  });
});

// `plan --ingest` drafts no page whose path holds a credential, so only a caller of its own gets here
describe('a warning about a route that holds a credential', () => {
  it('prints the route masked', async () => {
    const dir = await makeTempDir('sj-plan-warnings-route-');
    await writeFile(join(dir, '1.yml'), SNAPSHOT);
    const route = { route: '/pricing;jsessionid=abc123def', url: 'http://localhost:3100/pricing', title: 'Pricing', links: [], snapshot: 'plan/1.yml' };

    const lines = await flowWarnings(dir, route, [{ id: 'a-flow', steps: ['Click Buy now'] }], 'http://localhost:3100');

    expect(lines).toEqual(['warning: /pricing;jsessionid=REDACTED, flow a-flow: "Click Buy now": nothing on the page as the pack has it is named "Buy now"\n']);
  });
});

describe('plan --ingest about a Select of a drop-down list', () => {
  const FORM = `- main:
  - combobox "Size":
    - option "Small" [selected]
    - option "Large"
  - combobox:
    - option "Blue"
  - listbox "Toppings":
    - option "Basil"
  - radio "Express delivery"
  - combobox "Fruit":
    - group "Citrus":
      - option "Lemon"
  - combobox "Country":
    - listbox:
      - option "Norway"
  - combobox "Paper":
    - option "Matte"
  - combobox "Cover":
    - option "Matte"
  - combobox:
    - option "Red"
  - combobox:
    - option "Red"
`;
  const lines = async (steps: string[]): Promise<string[]> => (await ingest([flow(steps)], {}, FORM)).warnings;

  it.each([
    ['two lists have', 'Select "Matte"', '"Matte" is a choice of 2 drop-down lists, and a run cannot tell which one is meant: write Select "Matte" from "Paper"'],
    ['two lists have, without quotes', 'Select Matte option', '"Matte" is a choice of 2 drop-down lists, and a run cannot tell which one is meant: write Select "Matte" from "Paper"'],
    ['two lists with no name have', 'Select "Red"', '"Red" is a choice of 2 drop-down lists, and a run cannot tell which one is meant: write Select "Red" from "<the name of the list>"'],
    ['one list has in other letters', 'Select "large"', '"large" is "Large" in the drop-down list, and a run looks for the exact words: write Select "Large"'],
  ])('warns for a choice that %s', async (_what, step, words) => {
    expect(await lines(['Click Choose Pro', step])).toContain(`${WHERE} "${step}": ${words}`);
  });

  it.each([
    ['names the list', 'Select "Large" from "Size"'],
    ['names one of two lists', 'Select "Matte" from "Cover"'],
    ['names a choice of one list only', 'Select "Large"'],
    ['names a choice of one list with no name', 'Select "Blue"'],
    ['names a choice in a group of one list', 'Select "Lemon"'],
    ['picks a radio button', 'Select Express delivery'],
    ['picks from an open list, whose choices can be clicked', 'Select "Basil"'],
    ['picks from the open list of a box, whose choices can be clicked', 'Select "Norway"'],
    ['picks what the page text does not hold', 'Select "Medium"'],
  ])('says nothing of a Select that %s', async (_what, step) => {
    expect(await lines([step])).toEqual([]);
  });
});
