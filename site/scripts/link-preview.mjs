// The link preview of a page (Open Graph and X): what a shared link shows. Checked on the built files, because a crawler runs no script.
export const SITE = 'https://abhijitbansal.github.io/smokejumper/';
export const SIZE = { width: 1200, height: 630 };

const meta = (html, name) => {
  for (const [tag] of html.matchAll(/<meta\s[^>]*>/g)) {
    if (tag.includes(`property="${name}"`) || tag.includes(`name="${name}"`)) return /content="([^"]*)"/.exec(tag)?.[1] ?? '';
  }
  return '';
};

/** Width and height of a PNG, from its header. */
export const pngSize = (buf) => (buf.toString('latin1', 1, 4) === 'PNG' ? { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) } : undefined);

/** The problems of one page. `file` is its name in dist/; the main page has the address of the folder. */
export function checkPreview(file, html) {
  const problems = [];
  const want = {
    'og:type': 'website',
    'og:url': file === 'index.html' ? SITE : SITE + file,
    'og:image': `${SITE}og.png`,
    'og:image:width': String(SIZE.width),
    'og:image:height': String(SIZE.height),
    'twitter:card': 'summary_large_image',
  };
  for (const [name, value] of Object.entries(want)) {
    const got = meta(html, name);
    if (got !== value) problems.push(`dist/${file}: ${name} is "${got}", not "${value}"`);
  }
  for (const name of ['description', 'og:title', 'og:description', 'og:image:alt']) if (!meta(html, name)) problems.push(`dist/${file}: no ${name}`);
  return problems;
}
