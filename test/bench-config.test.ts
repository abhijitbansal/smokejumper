import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readScoring, runsOf } from '../bench/config';
import { newFolder, put, SCORING } from './helpers/bench-scoring';
import { root } from './helpers/cli-docs';

const written = (value: unknown): string => {
  const folder = newFolder();
  put(folder, 'scoring.json', value);
  return folder;
};

describe('readScoring', () => {
  it('resolves the folders of both builds from the scoring folder', () => {
    const folder = written(SCORING);
    const scoring = readScoring(folder);
    expect(scoring.folder).toBe(folder);
    expect(scoring.builds.before).toEqual({ folder: 'b987', repeat: 'b987-repeat', runs: join(folder, 'runs'), tool: join(folder, 'tools/b987') });
    expect(scoring.sites.map((site) => site.id)).toEqual(['alpha', 'beta']);
  });

  it.each([
    ['an unknown key', { ...SCORING, reviewer: 'A' }, 'scoring.json: unknown key "reviewer"; accepted: rubric, sites, repeats, builds, hide, lists, ledger, smallCheck'],
    ['an unknown key of a site', { ...SCORING, sites: [{ id: 'alpha', url: 'https://alpha.example/', routes: [], path: 1 }] }, 'sites[0]: unknown key "path"; accepted: id, url, baseURL, routes, exclude, crawlOnly'],
    ['a site of a comparison that is judged by its crawl alone', { ...SCORING, sites: [{ ...SCORING.sites[0], crawlOnly: true }, SCORING.sites[1]] }, 'sites[0].crawlOnly: only an unseen site can be judged by its crawl alone'],
    ['a word where true or false is needed', { ...SCORING, repeats: [], builds: { after: SCORING.builds.after }, sites: [{ ...SCORING.sites[0], crawlOnly: 'yes' }] }, 'sites[0].crawlOnly: true or false is needed'],
    ['a small check that is a word', { ...SCORING, smallCheck: 'yes' }, 'smallCheck: true or false is needed'],
    ['another rubric', { ...SCORING, rubric: 2 }, 'rubric 2 is not the rubric of these scripts (1)'],
    ['a start that is no address', { ...SCORING, sites: [{ id: 'alpha', url: 'file:///etc', routes: [] }] }, 'sites[0].url: "file:///etc" is not an http address'],
    ['a text where a list of words is needed', { ...SCORING, hide: 'abc' }, 'hide: a list of words is needed'],
    ['a site that is repeated twice', { ...SCORING, repeats: ['alpha', 'alpha'] }, 'repeats: "alpha" stands twice'],
    ['a repeat in the folder of the build', { ...SCORING, builds: { ...SCORING.builds, after: { folder: 'b990', repeat: 'b990', runs: 'runs' } } }, 'builds.after: the repeat needs a folder of its own'],
    ['no site', { ...SCORING, sites: [] }, 'sites: at least one is needed'],
    ['a site twice', { ...SCORING, sites: [SCORING.sites[0], SCORING.sites[0]] }, 'sites: "alpha" stands twice'],
    ['a site id that leaves the folder', { ...SCORING, sites: [{ id: '../alpha', url: 'https://alpha.example/', routes: [] }] }, 'sites[0].id: "../alpha" is not made of a-z, 0-9 and -'],
    ['a repeat that is no site', { ...SCORING, repeats: ['gamma'] }, 'repeats: "gamma" is no site of this scoring'],
    ['no build after', { ...SCORING, builds: { before: SCORING.builds.before } }, 'builds.after is needed'],
    ['a build folder that leaves the runs', { ...SCORING, builds: { ...SCORING.builds, before: { folder: '..', runs: 'runs' } } }, 'builds.before: ".." is no plain folder name'],
    ['both builds in one folder', { ...SCORING, builds: { before: SCORING.builds.after, after: SCORING.builds.after } }, 'builds: before and after are the same folder'],
  ])('refuses %s', (_, value, message) => {
    expect(() => readScoring(written(value))).toThrow(message);
  });

  it('knows a small check', () => {
    expect([readScoring(written({ ...SCORING, smallCheck: true })).smallCheck, readScoring(written(SCORING)).smallCheck]).toEqual([true, undefined]);
  });

  it('refuses a folder inside the public repository', () => {
    expect(() => readScoring(join(root, 'bench'))).toThrow('is inside a git repository');
  });
  it.each(['lists', 'ledger'])('refuses %s inside a git repository', (key) => {
    expect(() => readScoring(written({ ...SCORING, [key]: join(root, 'bench') }))).toThrow('is inside a git repository');
  });
  it('refuses runs inside a git repository', () => {
    expect(() => readScoring(written({ ...SCORING, builds: { after: { folder: 'b990', runs: join(root, 'bench/runs') } } }))).toThrow('is inside a git repository');
  });

  it('names the file when there is no scoring.json', () => {
    const folder = newFolder();
    expect(() => readScoring(folder)).toThrow(`cannot read ${join(folder, 'scoring.json')}`);
  });
});

describe('runsOf', () => {
  it('lists the finished runs of a variant in the order of their time, and leaves out what has no report', () => {
    const folder = written(SCORING);
    const base = 'runs/alpha/b990/.smokejumper/runs/full';
    put(folder, `${base}/20270102-000000-bbbb/report.json`, {});
    put(folder, `${base}/20270101-000000-aaaa/report.json`, {});
    put(folder, `${base}/20270103-000000-cccc/junit.xml`, '');
    put(folder, `${base}/latest.txt`, '');
    expect(runsOf(readScoring(folder), 'alpha', 'after', 'full')).toEqual([join(folder, base, '20270101-000000-aaaa'), join(folder, base, '20270102-000000-bbbb')]);
  });

  it('finds the repeat of a build in its own folder', () => {
    const folder = written(SCORING);
    put(folder, 'runs/alpha/b987-repeat/.smokejumper/runs/specrun/20270101-000000-aaaa/report.json', {});
    expect(runsOf(readScoring(folder), 'alpha', 'before2', 'specrun')).toHaveLength(1);
    expect(runsOf(readScoring(folder), 'alpha', 'before', 'specrun')).toEqual([]);
  });
});
