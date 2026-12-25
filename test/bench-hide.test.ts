import { describe, expect, it } from 'vitest';
import { hiderOf } from '../bench/hide';

const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const RUN = { tool: { version: '9.8.7' }, run: { id: '20270102-030405-ab12', startedAt: '2027-01-02T03:04:05.678Z', git: { commit: COMMIT, branch: 'feat/secret-branch' }, app: { version: 'siteBuild42' } } };
const hider = () => hiderOf([RUN], ['tool-b987', 'b987'], ['b987', 'b987-repeat']);
const hide = (text: string): string => hider().hide(text);

describe('hide', () => {
  it.each([
    ['the whole commit and its short forms', `at ${COMMIT}, ${COMMIT.slice(0, 7)} and ${COMMIT.slice(0, 12)}.`, 'at (hidden), (hidden) and (hidden).'],
    ['the version of the tool', 'smokejumper 9.8.7, report schema 1.', 'smokejumper (hidden), report schema 1.'],
    ['a run id, also one with a user name', 'full/20270102-030405-ab12 and 20270102-030405-pat-tester-ab12', 'full/(run) and (run)'],
    ['the day and the time of a run', 'Run started 2027-01-02 03:04 UTC, 2027-01-02T03:04:05.678Z', 'Run started (day), (day)'],
    ['the day before and after, for a run near midnight', '2027-01-01 and 2027-01-03', '(day) and (day)'],
    ['the branch and the version of the site', 'on feat/secret-branch, app version siteBuild42', 'on (hidden), app version (hidden)'],
    ['the folder of a build and a word of the list', 'runs/alpha/b987-repeat/x, runs/alpha/b987/y, tool-b987', 'runs/alpha/(hidden)/x, runs/alpha/(hidden)/y, (hidden)'],
    ['the text a build writes about joined findings', 'Also reported: more', 'Also: more'],
  ])('takes out %s', (_, text, want) => expect(hide(text)).toBe(want));

  it.each([
    ['another version that holds the same digits', 'library 19.8.7 and 9.8.70 and 9.8.7.1'],
    ['another day', 'posted 2026-12-31'],
    ['a longer hex word', `${COMMIT}ff`],
    ['a word that only holds the name', 'ab987c'],
  ])('leaves %s', (_, text) => expect(hide(text)).toBe(text));

  it('drops what a report says about git, because only a run inside a repository says it', () => {
    expect(hide('Commit `0123456` on `feat/secret-branch`, **dirty: 1 file was not committed**. App version `siteBuild42`.\n\nnext')).toBe('App version `(hidden)`.\n\nnext');
    expect(hide('Commit `0123456` on `main`.\nnext')).toBe('\nnext');
    const html = '<dl><div data-fact="commit"><dt>Git</dt><dd title="x">commit</dd></div><div data-fact="url">u</div></dl><p>48 checks <span data-part="dirty">dirty: 1 file</span></p><section data-rs="git"><h3>Git status</h3><p>x</p></section><div><dt>Commit</dt><dd><code>c</code></dd></div>';
    expect(hide(html)).toBe('<dl><div data-fact="url">u</div></dl><p>48 checks </p>');
  });

  it('hiding twice changes nothing more', () => {
    const once = hide(`Commit \`0123456\` on \`main\`. ${COMMIT} 2027-01-02 20270102-030405-ab12`);
    expect(hide(once)).toBe(once);
  });
});

describe('tells', () => {
  it('finds nothing in a hidden text', () => expect(hider().tells(hide(`${COMMIT} 9.8.7 2027-01-02 b987`))).toEqual([]));
  it('names every word that still tells the build', () => {
    expect(hider().tells('9.8.7, b987 and 20270102')).toEqual(['9.8.7', 'b987', '20270102']);
  });
});

it('refuses a build folder with an ordinary name, which could not be hidden without hiding a word', () => {
  expect(() => hiderOf([RUN], [], ['last'])).toThrow('the build folder "last" must hold a digit');
});
