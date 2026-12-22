// The specs folder of a test that writes the report files and does not look at the folder: a config that sets none.
import { resolveConfig } from '@smokejumper/spec';
import type { SpecsFolder } from '../src/specs-folder';

export const DEFAULT_FOLDER: SpecsFolder = { config: resolveConfig({ baseURL: 'http://127.0.0.1:1' }, '/project', null), env: {} };
