// "How this run was set up" groups the settings by section. `report` may not import `spec` (D14), so the groups are its own table:
// this test, in the one package that imports both, holds it to every setting a config accepts.
import { describe, expect, it } from 'vitest';
import { renderHtml } from '@smokejumper/report';
import { CONFIG_REFERENCE, resolveConfig } from '@smokejumper/spec';
import { buildReportExtras } from '../src/commands/report-extras';
import { runConfigOf } from '../src/provenance/run-config';
import { report } from '../../report/test/helpers';
import { makeTempDir } from '../../../test/helpers/tmp';

const everySetting = () => {
  const settings = CONFIG_REFERENCE.map((row) => ({ key: row.path, value: '1', state: 'default' as const }));
  return { ...report([]).run, config: { file: null, settings, flags: [], env: [] } };
};

describe('the groups of the settings', () => {
  it('put every key of CONFIG_REFERENCE under a named heading, none under Other', () => {
    const html = renderHtml({ ...report([]), run: everySetting() });
    const fold = html.slice(html.indexOf('<details class="rs-all"'), html.indexOf('<div class="rs-print"'));
    const keys = [...fold.matchAll(/<li data-setting="([^"]*)"/g)].map((m) => m[1]!);
    expect(keys.sort()).toEqual(CONFIG_REFERENCE.map((row) => row.path).sort());
    expect([...fold.matchAll(/<h4>([^<]*)<\/h4>/g)].map((m) => m[1])).toEqual([
      'Pages and screens', 'Checks', 'Speed limits', 'Sign-in and access', 'AI model', 'Files and folders', 'Run',
    ]);
  });
});

describe('the descriptions of the settings', () => {
  const settings = runConfigOf({ config: resolveConfig({ baseURL: 'http://localhost:3000' }, '/work', null), scope: 'project', flags: [], env: {}, secrets: [] });
  const withConfig = () => ({ ...report([]), run: { ...report([]).run, config: settings } });

  it('come from CONFIG_REFERENCE for the settings the report holds', async () => {
    const extras = await buildReportExtras(await makeTempDir('sj-setup-docs-'), withConfig());
    expect(extras.settingDocs?.['viewports']).toBe(CONFIG_REFERENCE.find((row) => row.path === 'viewports')!.doc);
    expect(Object.keys(extras.settingDocs ?? {}).sort()).toEqual(settings.settings.map((s) => s.key).sort());
  });

  it('are not made for a report that holds no config', async () => {
    const extras = await buildReportExtras(await makeTempDir('sj-setup-docs-'), report([]));
    expect(extras).not.toHaveProperty('settingDocs');
  });
});
