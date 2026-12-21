// Checks the built site (run `npm run build` first): the Try it page exists, the top bar of the main page
// links to it, the try page links back and marks itself, every command and prompt is in its markup (so it
// reads with scripts off), and every link is relative (so it works under /smokejumper/ and from a folder).
// Run from site/:  npm run check:build
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const problems = [];

const read = (file) => readFileSync(join(root, file), 'utf8');
const escapeHtml = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');

const { tryNav, tryMeta, tryCommandLines, tryPrompts, tryFooter } = await import('../src/try-content.ts');

for (const file of ['index.html', 'try.html']) {
  if (!existsSync(join(dist, file))) problems.push(`dist/${file} is missing: run npm run build first`);
}

if (!problems.length) {
  const tryPage = read('dist/try.html');
  const mainPage = read('dist/index.html');

  // The nav link on the main page. The page is drawn by scripts, so look in the source and in the built bundle.
  if (!/href=\{tryNav\.href\}/.test(read('src/components/Nav.tsx'))) {
    problems.push('src/components/Nav.tsx does not link to tryNav.href');
  }
  const assets = join(dist, 'assets');
  const bundles = existsSync(assets) ? readdirSync(assets).filter((f) => f.endsWith('.js')) : [];
  const linked = bundles.some((f) => {
    const js = readFileSync(join(assets, f), 'utf8');
    return js.includes(tryNav.href) && js.includes(tryNav.label);
  });
  if (!linked) problems.push(`no script of dist/assets holds the nav link ${tryNav.href} labelled "${tryNav.label}"`);

  // The try page: its own bar, a way back, the current page marked.
  const ownLink = [...tryPage.matchAll(/<a [^>]*>/g)].map((m) => m[0]).find((tag) => tag.includes(`href="${tryNav.href}"`));
  if (!ownLink?.includes('aria-current="page"')) {
    problems.push('dist/try.html: the Try it link is missing or lacks aria-current="page"');
  }
  if (!tryPage.includes(`href="${tryNav.home.href}"`)) problems.push(`dist/try.html: no link back to ${tryNav.home.href}`);
  if (!tryPage.includes(`<title>${escapeHtml(tryMeta.title)}</title>`)) {
    problems.push(`dist/try.html: <title> is not "${tryMeta.title}" (try-content.ts tryMeta)`);
  }

  // Readable with scripts off: the text is in the file, not drawn later.
  for (const line of tryCommandLines) {
    if (!tryPage.includes(escapeHtml(line))) problems.push(`dist/try.html: the command is not in the markup: ${line}`);
  }
  for (const p of tryPrompts) {
    if (!tryPage.includes(escapeHtml(p.say))) problems.push(`dist/try.html: the prompt is not in the markup: ${p.say}`);
  }
  if (!tryPage.includes(escapeHtml(tryFooter))) problems.push('dist/try.html: the footer is not in the markup');

  // Relative links only: a root-absolute path would break under /smokejumper/.
  for (const [name, html] of [['index.html', mainPage], ['try.html', tryPage]]) {
    for (const m of html.matchAll(/\b(?:href|src)="(\/[^"]*)"/g)) {
      if (!m[1].startsWith('//')) problems.push(`dist/${name}: root-absolute link ${m[0]}`);
    }
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`dist/try.html and the nav link are in place; ${tryCommandLines.length} commands and ${tryPrompts.length} prompts are in its markup`);
