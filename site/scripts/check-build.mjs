// Checks the built site (run `npm run build` first): the Try it page exists, the top bar of the main page
// links to it, the try page links back and marks itself, every command and prompt is in its markup (so it
// reads with scripts off), and every link is relative (so it works under /smokejumper/ and from a folder).
// Run from site/:  npm run check:build
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPreview, pngSize, SIZE } from './link-preview.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const problems = [];
/** The Try it and CI pages are a start, not a manual (owner, 2026-12-24): what is longer belongs in docs/. */
const START_WORDS = 650;

const read = (file) => readFileSync(join(root, file), 'utf8');
const escapeHtml = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');

const { tryNav, tryMeta, tryCommandLines, tryPrompts, tryFooter } = await import('../src/try-content.ts');
const ci = await import('../src/ci-content.ts');
const { nav, site, ciNav, howNav, captures } = await import('../src/content.ts');
const { logMeta, logNav } = await import('../src/changelog-content.ts');
const { inline, releases } = await import('../src/lib/changelog.ts');
const { menuAfter } = await import('../src/lib/menu.ts');
const { mayAutoplay } = await import('../src/lib/motion.ts');
const how = await import('../src/how-content.ts');
const { THEME } = await import('../../packages/report/src/html/theme.ts');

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

  // One logo: the tab icon and the mark of the bar are the parachute of the report (D319), in its colours.
  const icon = read('dist/favicon.svg');
  const { path, plate, mark } = THEME.favicon;
  for (const part of [path, `.p{fill:${plate}}`, `.m{fill:${mark}}`]) {
    if (!icon.includes(part)) problems.push(`dist/favicon.svg is not the mark of the report (THEME.favicon of packages/report): it lacks ${part}`);
  }

  // The npm link is in the bar of every page. The main page is drawn by scripts, so look in its source.
  if (!/href=\{site\.npm\}/.test(read('src/components/Nav.tsx'))) problems.push('src/components/Nav.tsx does not link to site.npm');
  for (const [name, html] of [['try.html', tryPage], ...['ci.html', 'how.html'].map((f) => [f, existsSync(join(dist, f)) ? read(`dist/${f}`) : ''])]) {
    const end = /<nav class="nav__end"[^>]*>([\s\S]*?)<\/nav>/.exec(html)?.[1] ?? '';
    if (!end.includes(`href="${site.npm}"`)) problems.push(`dist/${name}: the top bar has no link to the npm package`);
  }

  checkCiPage(mainPage, tryPage, bundles);
  checkHowPage(mainPage, tryPage, bundles);
  checkChangelogPage(mainPage, tryPage);

  // A shared link shows a title, a text and a picture on every page.
  for (const file of ['index.html', 'try.html', 'ci.html', 'how.html', 'changelog.html']) if (existsSync(join(dist, file))) problems.push(...checkPreview(file, read(`dist/${file}`)));
  const picture = existsSync(join(dist, 'og.png')) ? pngSize(readFileSync(join(dist, 'og.png'))) : undefined;
  if (picture?.width !== SIZE.width || picture?.height !== SIZE.height) problems.push(`dist/og.png is missing or not a PNG of ${SIZE.width} x ${SIZE.height}`);

  checkLength('try.html', tryPage);

  // T24, the section menu under 76 rem: a <details> in the markup of the try page, so it opens with scripts off, and it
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
  for (const file of ['src/components/Nav.tsx', 'src/components/PageNav.tsx']) {
    if (!existsSync(join(root, file)) || !/<SectionsMenu\b/.test(read(file))) problems.push(`${file} does not render <SectionsMenu>`);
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
}

/** The words a reader sees in `<main>`. */
function checkLength(name, html) {
  const words = /<main[\s\S]*<\/main>/.exec(html)?.[0].replace(/<svg[\s\S]*?<\/svg>/g, ' ').replace(/<[^>]*>/g, ' ').split(/\s+/).filter(Boolean).length ?? 0;
  if (!words || words > START_WORDS) problems.push(`dist/${name}: ${words} words in <main>, the limit is ${START_WORDS}: move detail to docs/`);
}

/** The CI page: every page links to it, it marks itself, and its commands, prompts and settings read with scripts off. */
function checkCiPage(mainPage, tryPage, bundles) {
  const { ciMeta, ciToc, ciFooter, ciCommandLines, ciPrompts, settings, result } = ci;
  if (!existsSync(join(dist, 'ci.html'))) return void problems.push('dist/ci.html is missing: run npm run build first');
  const html = read('dist/ci.html');
  const need = (ok, text) => {
    if (!ok) problems.push(text);
  };
  const has = (text) => html.includes(escapeHtml(text));
  need(html.includes(`<title>${escapeHtml(ciMeta.title)}</title>`), `dist/ci.html: <title> is not "${ciMeta.title}" (ci-content.ts ciMeta)`);
  need(new RegExp(`<a class="nav__try[^>]*href="${ciNav.href}"[^>]*aria-current="page"`).test(html), 'dist/ci.html: the CI link of the bar is missing or lacks aria-current="page"');
  need(/class="skip"[^>]*href="#top"|href="#top"[^>]*class="skip"/.test(html), 'dist/ci.html: no skip link to #top');
  need(!/\b(?:href|src)="\/(?!\/)/.test(html), 'dist/ci.html: a root-absolute link');
  need(!/classList\.add\(['"]js['"]\)/.test(html) && /classList\.add\(['"]js['"]\)/.test(read('src/ci-main.tsx')), 'the "js" class of dist/ci.html must come from src/ci-main.tsx, not from an inline script');
  need(tryPage.includes(`href="${ciNav.href}"`) && mainPage.includes(`href="${ciNav.href}"`), `the Try it page or the <noscript> of the main page does not link to ${ciNav.href}`);
  need(/href=\{ciNav\.href\}/.test(read('src/components/Nav.tsx')) && bundles.some((f) => readFileSync(join(dist, 'assets', f), 'utf8').includes(ciNav.href)), `the bar of the main page does not link to ${ciNav.href}`);
  for (const t of ciToc.items) need(html.includes(`id="${t.id}"`), `dist/ci.html: no section with id "${t.id}"`);
  for (const text of [...ciCommandLines, ...ciPrompts.map((p) => p.say), ...settings.cards.flatMap((c) => ('yaml' in c ? [c.yaml.join('\n')] : [])), ciFooter]) need(has(text), `dist/ci.html: not in the markup: ${text}`);
  need(result.exits.map((e) => e.code).join() === how.verdict.exits.map((e) => e.code).join(), 'ci-content.ts: the exit codes are not those of how-content.ts');
  checkLength('ci.html', html);
}

/**
 * The How it works page: it exists, the bars of the other pages link to it, it links back and marks itself, its
 * words (commands, headings, diagram steps) are in the markup, and it has no root-absolute link.
 */
function checkHowPage(mainPage, tryPage, bundles) {
  const { howMeta, howFooter, howCommandLines, howSequences, howFlows, howTrees, limits, howToc } = how;
  const file = join(dist, 'how.html');
  if (!existsSync(file)) problems.push('dist/how.html is missing: run npm run build first');
  const html = existsSync(file) ? read('dist/how.html') : '';
  const need = (ok, text) => {
    if (!ok) problems.push(text);
  };
  const has = (text) => html.includes(escapeHtml(text));
  const tags = [...html.matchAll(/<a [^>]*>/g)].map((m) => m[0]);

  need(has(howMeta.title) && html.includes(`<title>${escapeHtml(howMeta.title)}</title>`), `dist/how.html: <title> is not "${howMeta.title}" (how-content.ts howMeta)`);
  need(tags.some((t) => t.includes(`href="${howNav.href}"`) && t.includes('aria-current="page"')), 'dist/how.html: the How it works link is missing or lacks aria-current="page"');
  need(html.includes(`href="${tryNav.home.href}"`), `dist/how.html: no link back to ${tryNav.home.href}`);
  need(html.includes(`href="${tryNav.href}"`), `dist/how.html: no link to ${tryNav.href}`);
  need(/class="skip"[^>]*href="#top"|href="#top"[^>]*class="skip"/.test(html), 'dist/how.html: no skip link to #top');

  // the other two pages link to it: the try page in its markup, the main page from its bar and install part
  need(tryPage.includes(`href="${howNav.href}"`), `dist/try.html: no link to ${howNav.href}`);
  need(mainPage.includes(`href="${howNav.href}"`), `dist/index.html: the <noscript> block has no link to ${howNav.href}`);
  need(/href=\{howNav\.href\}/.test(read('src/sections/Install.tsx')), 'src/sections/Install.tsx does not link to howNav.href');
  for (const f of ['src/components/Nav.tsx', 'src/components/PageNav.tsx']) {
    need(existsSync(join(root, f)) && /\bhowNav\b/.test(read(f)), `${f} does not link to howNav`);
  }
  need(
    bundles.some((f) => readFileSync(join(dist, 'assets', f), 'utf8').includes(howNav.href)),
    `no script of dist/assets holds the nav link ${howNav.href}`,
  );

  // readable with scripts off
  for (const line of howCommandLines) need(has(line), `dist/how.html: the command is not in the markup: ${line}`);
  need(has(howFooter), 'dist/how.html: the footer is not in the markup');
  for (const item of howToc.items) need(html.includes(`id="${item.id}"`), `dist/how.html: no section with id "${item.id}"`);
  for (const d of [...howSequences, ...howFlows, ...howTrees]) need(has(d.caption), `dist/how.html: the diagram "${d.caption}" is not in the markup`);
  for (const d of howSequences) for (const s of d.steps) need(has(s.text), `dist/how.html: the step is not in the markup: ${s.text}`);
  const alternatives = (html.match(/<details[^>]*class="alt"/g) ?? []).length;
  need(alternatives === howSequences.length + howFlows.length, `dist/how.html: ${alternatives} diagrams have a list beside them, not ${howSequences.length + howFlows.length}`);

  // the section "The config": in the contents, its blocks in the markup, and reached from the other pages
  need(howToc.items.some((t) => t.id === 'config'), 'how-content.ts: howToc has no "config" entry');
  for (const c of how.config?.cards ?? []) {
    need(has(c.name), `dist/how.html: the config card is not in the markup: ${c.name}`);
    if (c.yaml) need(has(c.yaml.join('\n')), `dist/how.html: the YAML of "${c.name}" is not in the markup`);
  }
  need(tryPage.includes(`href="${howNav.href}#config"`), `dist/try.html: no link to ${howNav.href}#config`);
  need(html.includes(`href="${howNav.href}#config"`), `dist/how.html: the section menu has no link to ${howNav.href}#config`);
  need(/href=\{configNav\.href\}/.test(read('src/sections/Install.tsx')), 'src/sections/Install.tsx does not link to configNav.href');

  // every doc the page links to is a file of docs/
  for (const r of limits.refs) {
    need(html.includes(`href="${limits.refBase}${r.file}"`), `dist/how.html: no link to the reference doc ${r.file}`);
    need(existsSync(join(root, '..', 'docs', r.file)), `how-content.ts links docs/${r.file}, which does not exist`);
  }

  for (const m of html.matchAll(/\b(?:href|src)="(\/[^"]*)"/g)) {
    if (!m[1].startsWith('//')) problems.push(`dist/how.html: root-absolute link ${m[0]}`);
  }
  need(!/classList\.add\(['"]js['"]\)/.test(html), 'dist/how.html: an inline script adds the "js" class');
  need(existsSync(join(root, 'src/how-main.tsx')) && /classList\.add\(['"]js['"]\)/.test(read('src/how-main.tsx')), 'src/how-main.tsx does not add the "js" class itself');
}

/** The Changelog page: every release and every change of README.md is in the markup, and the other pages link to it. */
function checkChangelogPage(mainPage, tryPage) {
  const file = join(dist, 'changelog.html');
  if (!existsSync(file)) return void problems.push('dist/changelog.html is missing: run npm run build first');
  const html = readFileSync(file, 'utf8');
  const need = (ok, text) => {
    if (!ok) problems.push(`dist/changelog.html: ${text}`);
  };
  const found = releases(readFileSync(join(root, '..', 'README.md'), 'utf8'));
  need(found[0]?.version === site.version, `the newest release of README.md is ${found[0]?.version}, not ${site.version} (content.ts)`);
  for (const { version, groups } of found) {
    need(html.includes(`id="v${version}"`), `no section for ${version}`);
    for (const piece of groups.flatMap((g) => g.items).flatMap((i) => [...inline(i.lead), ...inline(i.text)])) {
      need(html.includes(escapeHtml(piece.text)), `${version}: not in the markup: ${piece.text}`);
    }
  }
  need(html.includes(`<title>${escapeHtml(logMeta.title)}</title>`), `<title> is not "${logMeta.title}"`);
  need(new RegExp(`href="${logNav.href}"[^>]*aria-current="page"`).test(html), 'its own link lacks aria-current="page"');
  need(/class="skip"[^>]*href="#top"|href="#top"[^>]*class="skip"/.test(html), 'no skip link to #top');
  need(!/\b(?:href|src)="\/(?!\/)/.test(html), 'a root-absolute link');
  need(tryPage.includes(`href="${logNav.href}"`) && mainPage.includes(`href="${logNav.href}"`), 'the Try it page or the <noscript> of the main page does not link to it');
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`dist/try.html and the nav link are in place; ${tryCommandLines.length} commands and ${tryPrompts.length} prompts are in its markup`);
console.log(`dist/ci.html is in place; ${ci.ciCommandLines.length} commands and ${ci.ciPrompts.length} prompts are in its markup`);
console.log(`dist/how.html is in place; ${how.howCommandLines.length} commands and ${how.howSequences.length + how.howFlows.length + how.howTrees.length} diagrams are in its markup`);
