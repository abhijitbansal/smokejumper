// The YAML config through the command line (D428): `${NAME}` is read from the environment the command was given, and a secret
// that came from it is masked as one written in a config was (D421, D424, D427), from the loader to the terminal and the log.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { credentialSecrets, knownSecrets } from '../src/log/secrets';
import { runCli } from '../src/program';
import { loadProjectConfig } from '../src/project-config';
import { scrubberFor } from '../src/provenance/known-secrets';
import { useConfig, withSession } from '../src/session';
import { fakeIo } from './fake-io';
import { configYaml, tempProject } from './helpers';

const HEADER = 'Canary_Header_0001';
const PASSWORD = 'Canary_Password_0002';
const IN_ADDRESS = 'Canary_Address_0003';
const ENV = { SJ_HEADER: HEADER, SJ_PASSWORD: PASSWORD, SJ_IN_ADDRESS: IN_ADDRESS };

const CONFIG = [
  'baseURL: http://ci:${SJ_IN_ADDRESS}@127.0.0.1:1',
  'http:',
  '  headers:',
  '    x-api-key: ${SJ_HEADER}',
  '  credentials:',
  '    username: ci',
  '    password: ${SJ_PASSWORD}',
  '',
].join('\n');

describe('a YAML config and the environment of the command', () => {
  it('is loaded with the variables of the io, not those of the process', async () => {
    const cwd = await tempProject({ 'smokejumper.config.yaml': 'baseURL: ${SJ_ONLY_IN_IO}\n' });

    const { config } = await loadProjectConfig(fakeIo(cwd, { SJ_ONLY_IN_IO: 'http://from-io' }).io, {});

    expect(config?.baseURL).toBe('http://from-io');
  });

  it('named with --config reads them too', async () => {
    const cwd = await tempProject({ 'other.yml': 'baseURL: ${SJ_ONLY_IN_IO}\n' });

    const { config } = await loadProjectConfig(fakeIo(cwd, { SJ_ONLY_IN_IO: 'http://from-io' }).io, { config: 'other.yml' });

    expect(config?.baseURL).toBe('http://from-io');
  });

  it('that lacks a variable ends the command with exit 2, the setting and the variable', async () => {
    const cwd = await tempProject({ 'smokejumper.config.yaml': 'baseURL: http://x\nhttp:\n  headers:\n    x-bypass: ${SJ_MISSING}\n' });
    const f = fakeIo(cwd);

    const code = await runCli(['routes'], f.io);

    expect(code).toBe(2);
    expect(f.stderr()).toBe(
      `error: ${join(cwd, 'smokejumper.config.yaml')}: config key "http.headers.x-bypass": the environment variable SJ_MISSING is not set or is empty; set it, or give a default: \${SJ_MISSING:-text}\n`,
    );
  });
});

describe('a secret from ${...} is a known secret', () => {
  const secretsOf = async (of: typeof knownSecrets): Promise<string[]> => {
    const cwd = await tempProject({ 'smokejumper.config.yaml': CONFIG });
    const { config } = await loadProjectConfig(fakeIo(cwd, ENV).io, {});
    return of(config as NonNullable<typeof config>, ENV);
  };

  it.each([
    ['of every log line', knownSecrets],
    ['of what a run saves', credentialSecrets],
  ])('%s: the header value, the password and the password of baseURL', async (_case, of) => {
    const secrets = await secretsOf(of);

    expect(secrets).toEqual(expect.arrayContaining([HEADER, PASSWORD, IN_ADDRESS, Buffer.from(`ci:${PASSWORD}`).toString('base64')]));
    expect(scrubberFor(secrets)(`sent ${HEADER} and ${PASSWORD} to ${IN_ADDRESS}`)).toBe('sent REDACTED and REDACTED to REDACTED');
  });

  it('control: the user name of the credentials is not one', async () => {
    expect(await secretsOf(knownSecrets)).not.toContain('ci');
  });

  // the whole way of a command: the config is read, its secrets are told to the session, and a later message holds them
  it('on the terminal of a command that quotes it', async () => {
    const specs = [HEADER, PASSWORD, IN_ADDRESS].map((id) => `${id}:\n  route: /\n  purpose: p\n  status: approved\n`).join('');
    const cwd = await tempProject({ 'smokejumper.config.yaml': CONFIG, 'smokejumper/specs/specs.yaml': specs });
    const f = fakeIo(cwd, ENV);

    const code = await runCli(['run'], f.io);

    expect(code).toBe(2);
    expect(f.stderr().match(/spec id "REDACTED" must match/g)).toHaveLength(3);
    for (const secret of [HEADER, PASSWORD, IN_ADDRESS]) expect(`${f.stdout()}${f.stderr()}`).not.toContain(secret);
  });

  it('in the run log, from the loader of a command through the session', async () => {
    const cwd = await tempProject({ 'smokejumper.config.yaml': CONFIG });
    const logs = join(await makeTempDir('sj-yaml-logs-'), 'logs');
    const f = fakeIo(cwd, { ...ENV, SMOKEJUMPER_LOG_DIR: logs });

    await withSession(f.io, {}, 'run', async (session) => {
      const { config } = await loadProjectConfig(session.io, {});
      useConfig(session, config as NonNullable<typeof config>, session.io.env);
      session.io.err(`warning: sent ${HEADER} and ${PASSWORD} to ${IN_ADDRESS}\n`);
      return 0;
    });

    const log = readdirSync(logs).map((name) => readFileSync(join(logs, name), 'utf8')).join('');
    expect(log).toContain('sent REDACTED and REDACTED to REDACTED');
    for (const secret of [HEADER, PASSWORD, IN_ADDRESS]) expect(log).not.toContain(secret);
  });
});

describe('configYaml', () => {
  it('writes settings that the loader reads back, references as they are', async () => {
    const settings = { baseURL: '${SJ_ADDRESS}', exclude: ['**/x', '@y', 'off', '1.4'], app: { version: '1.4' }, budget: { maxMinutes: 3 } };
    const cwd = await tempProject({ 'smokejumper.config.yaml': configYaml({ ...settings, exclude: ['**/x', '/off'], loginPaths: ['off', '1.4', '@y'] }) });

    const { config } = await loadProjectConfig(fakeIo(cwd, { SJ_ADDRESS: 'http://a' }).io, {});

    expect(config).toMatchObject({ baseURL: 'http://a', exclude: ['**/x', '/off'], loginPaths: ['off', '1.4', '@y'], app: { version: '1.4' }, budget: { maxMinutes: 3 } });
  });

  it('writes one object used twice as two, with no alias', () => {
    const list = ['a'];

    expect(configYaml({ impact: { ignore: list, global: list } })).toBe('impact:\n  ignore:\n    - a\n  global:\n    - a\n');
  });
});
