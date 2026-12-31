// The Changelog page is drawn from the release blocks of README.md (src/lib/changelog.ts). These are the shapes a line can have.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inline, releases } from '../src/lib/changelog.ts';

const readme = (...lines) => ['# tool', '', '### 9.9.9', '- not a release', '', '## What changed', '', 'Intro.', '', ...lines, '', '## Docs', '', '- not a change'].join('\n');

test('reads the releases in order, and nothing outside the section', () => {
  const got = releases(readme('### 1.1.0', '', '- **New:** a thing.', '', '### 1.0.0', '', '- First release: it runs.'));
  assert.deepEqual(got, [
    { version: '1.1.0', groups: [{ kind: 'new', items: [{ lead: '', text: 'A thing.' }] }] },
    { version: '1.0.0', groups: [{ kind: 'new', items: [{ lead: '', text: 'First release: it runs.' }] }] },
  ]);
});

test('groups by kind, new first and results last, and takes the kind off the lead', () => {
  const [got] = releases(readme('### 1.0.0', '- **Score: 71 of 100.** Not more.', '- **Changed: sizes.** Four now.', '- **Fixed:** `run` hung.', '- **New: compare runs** with charts.'));
  assert.deepEqual(got.groups, [
    { kind: 'new', items: [{ lead: 'Compare runs', text: ' with charts.' }] },
    { kind: 'fixed', items: [{ lead: '', text: '`run` hung.' }] },
    { kind: 'changed', items: [{ lead: 'Sizes.', text: ' Four now.' }] },
    { kind: 'results', items: [{ lead: 'Score: 71 of 100.', text: ' Not more.' }] },
  ]);
});

test('stops at a line it cannot read, so no change is left out in silence', () => {
  assert.throws(() => releases(readme('### 1.0.0', 'A paragraph.')), /1\.0\.0.*A paragraph/);
  assert.throws(() => releases('# tool\n'), /What changed/);
});

test('sends a link to a file of the repository to GitHub, since the site does not have that file', () => {
  assert.deepEqual(inline('[Action](docs/action.md#inputs)'), [
    { type: 'link', text: 'Action', href: 'https://github.com/abhijitbansal/smokejumper/blob/main/docs/action.md#inputs' },
  ]);
});

test('sends every way to write such a link to the right place', () => {
  const GITHUB = 'https://github.com/abhijitbansal/smokejumper/blob/main/';
  const hrefs = inline('[a](./docs/a.md) [b](/docs/b.md) [c](#exit-codes) [d](https://d.example/) [e](//e.example/)').filter((p) => p.type === 'link').map((p) => p.href);
  assert.deepEqual(hrefs, [`${GITHUB}docs/a.md`, `${GITHUB}docs/b.md`, `${GITHUB}README.md#exit-codes`, 'https://d.example/', '//e.example/']);
});

test('splits a text into words, code and links', () => {
  assert.deepEqual(inline('See `run --x` and [the sites](https://a.example/#t).'), [
    { type: 'text', text: 'See ' },
    { type: 'code', text: 'run --x' },
    { type: 'text', text: ' and ' },
    { type: 'link', text: 'the sites', href: 'https://a.example/#t' },
    { type: 'text', text: '.' },
  ]);
});
