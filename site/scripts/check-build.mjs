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
const { nav, slash, captures } = await import('../src/content.ts');
const { menuAfter } = await import('../src/lib/menu.ts');
const { mayAutoplay } = await import('../src/lib/motion.ts');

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

  // T21: with scripts off the main page is an empty root, so it must say what it is and link to the page that does read.
  const noscript = /<noscript>([\s\S]*?)<\/noscript>/.exec(mainPage)?.[1] ?? '';
  if (!noscript.includes(`href="${tryNav.href}"`)) problems.push(`dist/index.html: no <noscript> block with a link to ${tryNav.href}`);

  // T22: the cards are hidden until a script reveals them, so no inline script may add the "js" class: a module that
  // fails to load (a blocked asset, a file opened from disk) would leave the page invisible. try-main.tsx adds it.
  if (/classList\.add\(['"]js['"]\)/.test(tryPage)) problems.push('dist/try.html: an inline script adds the "js" class, which hides every card until the module runs');
  if (!/classList\.add\(['"]js['"]\)/.test(read('src/try-main.tsx'))) problems.push('src/try-main.tsx does not add the "js" class itself');
  if (!/@media print[\s\S]*data-reveal/.test(read('src/styles/base.css'))) problems.push('src/styles/base.css: no print rule that shows the [data-reveal] cards');

  // T24: the Try it link sits inside a nav landmark and both pages have a skip link.
  for (const [name, html] of [['index.html', mainPage], ['try.html', tryPage]]) {
    if (name === 'try.html' && !/<nav[^>]*>(?:(?!<\/nav>)[\s\S])*href="\.\/try\.html"/.test(html)) problems.push('dist/try.html: the Try it link is outside every <nav> landmark');
    if (name === 'try.html' && !/class="skip"[^>]*href="#top"|href="#top"[^>]*class="skip"/.test(html)) problems.push('dist/try.html: no skip link to #top');
  }
  if (!/<nav[^>]*>(?:(?!<\/nav>)[\s\S])*href=\{tryNav\.href\}/.test(read('src/components/Nav.tsx'))) problems.push('src/components/Nav.tsx: the Try it link is outside every <nav> landmark');
  if (!/className="skip"/.test(read('src/components/Nav.tsx'))) problems.push('src/components/Nav.tsx: no skip link');

  // Relative links only: a root-absolute path would break under /smokejumper/.
  for (const [name, html] of [['index.html', mainPage], ['try.html', tryPage]]) {
    for (const m of html.matchAll(/\b(?:href|src)="(\/[^"]*)"/g)) {
      if (!m[1].startsWith('//')) problems.push(`dist/${name}: root-absolute link ${m[0]}`);
    }
  }

  // T24, the section menu under 62 rem: a <details> in the markup of the try page, so it opens with scripts off, and it
  // holds a link to every section of the main page. The main page draws its own menu by script from the same component.
  const menu = /<details[^>]*class="nav__menu"[^>]*>([\s\S]*?)<\/details>/.exec(tryPage)?.[1];
  if (!menu) problems.push('dist/try.html: no <details class="nav__menu"> in the markup, so there is no menu without a script');
  else {
    if (!/<summary[^>]*class="nav__menu-btn"/.test(menu)) problems.push('dist/try.html: the menu has no <summary> button');
    if (!/<nav[^>]*aria-label=/.test(menu)) problems.push('dist/try.html: the menu list is not a nav landmark with a label');
    for (const l of nav.links) {
      const href = `${tryNav.home.href}${l.href}`;
      if (!menu.includes(`href="${href}"`)) problems.push(`dist/try.html: the menu has no link to ${href}`);
    }
  }
  if (/<details[^>]*class="nav__menu"[^>]*\bhidden\b/.test(tryPage)) problems.push('dist/try.html: the menu is hidden in the markup');
  for (const file of ['src/components/Nav.tsx', 'src/components/TryNav.tsx']) {
    if (!/<SectionsMenu\b/.test(read(file))) problems.push(`${file} does not render <SectionsMenu>`);
  }
  // Escape closes the menu and puts focus back on its button; a click or focus outside closes it and leaves focus alone.
  if (menuAfter(true, 'escape').open !== false || menuAfter(true, 'escape').focusButton !== true) problems.push('lib/menu.ts: Escape on an open menu must close it and return focus to the button');
  for (const event of ['outside', 'link']) {
    const r = menuAfter(true, event);
    if (r.open !== false || r.focusButton !== false) problems.push(`lib/menu.ts: "${event}" on an open menu must close it and not move focus`);
  }
  if (menuAfter(false, 'escape').focusButton !== false) problems.push('lib/menu.ts: Escape on a closed menu must not take focus');
  const menuSrc = read('src/components/SectionsMenu.tsx');
  for (const need of ["'Escape'", 'menuAfter', 'pointerdown', 'focusin']) {
    if (!menuSrc.includes(need)) problems.push(`src/components/SectionsMenu.tsx does not handle ${need}`);
  }

  // F15, the recording: it starts only when the reader has not asked for reduced motion, and has a button to pause it.
  if (mayAutoplay(true) !== false || mayAutoplay(false) !== true) problems.push('lib/motion.ts: mayAutoplay must be false under reduced motion and true otherwise');
  const captureSrc = read('src/components/Capture.tsx');
  if (/\bautoPlay\b/.test(captureSrc)) problems.push('src/components/Capture.tsx: the video has an autoPlay attribute, which plays under reduced motion before any script runs');
  if (!captureSrc.includes('REDUCED_MOTION_QUERY') || !captureSrc.includes('mayAutoplay')) problems.push('src/components/Capture.tsx does not decide on autoplay from the reduced-motion query');
  if (!/<button[^>]*capture__control/.test(captureSrc)) problems.push('src/components/Capture.tsx: the video has no pause button');
  if (!captureSrc.includes('poster={c.poster}')) problems.push('src/components/Capture.tsx: the video has no poster, so a reader who never plays it sees a blank frame');

  // The three captures of 0.4.0 have no file yet: the frame must be a card with words, and every file named must exist.
  for (const [id, c] of Object.entries(captures)) {
    if (c.src) {
      if (!existsSync(join(root, 'public', c.src.replace(/^\.\//, '')))) problems.push(`captures.${id}: src "${c.src}" is not a file of public/`);
    } else if (!c.card?.title || !c.card?.caption) problems.push(`captures.${id}: no src and no card (title and caption), so the frame would be empty`);
    if (!c.alt && c.src) problems.push(`captures.${id}: no alt text`);
  }
  const listed = [...read('CAPTURES.md').matchAll(/^\| `([a-z0-9-]+)` \|/gm)].map((m) => m[1]).sort();
  const known = Object.keys(captures).sort();
  if (JSON.stringify(listed) !== JSON.stringify(known)) problems.push(`CAPTURES.md lists [${listed.join(', ')}] but content.ts has [${known.join(', ')}]`);

  // The slash table is in the markup of the try page (no script) with each cell of content.ts.
  for (const row of slash.rows) {
    for (const cell of row) if (!tryPage.includes(escapeHtml(cell))) problems.push(`dist/try.html: the slash table lacks "${cell}"`);
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`dist/try.html and the nav link are in place; ${tryCommandLines.length} commands and ${tryPrompts.length} prompts are in its markup`);
