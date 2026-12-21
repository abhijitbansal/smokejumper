/** Writes the committed Chart.js bundle of the report: `npx -y pnpm@12.23.0 gen:chart-bundle`. */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildChartModule } from './chart-bundle.ts';

const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'report', 'src', 'html', 'vendor', 'chart-bundle.ts');
await mkdir(dirname(file), { recursive: true });
await writeFile(file, await buildChartModule());
