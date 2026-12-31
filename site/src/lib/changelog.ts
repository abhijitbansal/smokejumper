// The releases of the Changelog page, read from the section "What changed" of README.md, so a release is written down
// once. No import, so the scripts under scripts/ load this file with Node as it is.

export type Kind = 'new' | 'fixed' | 'changed' | 'results';
/** One line of a release: the words in bold (without "New:" and the like), then the rest as it stands. */
export type Change = { lead: string; text: string };
export type Release = { version: string; groups: { kind: Kind; items: Change[] }[] };
export type Piece = { type: 'text' | 'code'; text: string } | { type: 'link'; text: string; href: string };

const ORDER: readonly Kind[] = ['new', 'fixed', 'changed', 'results'];
const HEADING = '## What changed';

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

function change(line: string): { kind: Kind; item: Change } {
  const bold = /^\*\*(.+?)\*\*(.*)$/.exec(line);
  if (!bold) return { kind: 'new', item: { lead: '', text: line } };
  const [, lead = '', text = ''] = bold;
  const label = /^(New|Fixed|Changed):\s*(.*)$/.exec(lead);
  if (!label) return { kind: 'results', item: { lead, text } };
  const kind = label[1]!.toLowerCase() as Kind;
  const rest = label[2]!;
  return { kind, item: rest === '' ? { lead: '', text: capital(text.trimStart()) } : { lead: capital(rest), text } };
}

export function releases(readme: string): Release[] {
  const lines = readme.split(/\r?\n/);
  const start = lines.indexOf(HEADING);
  if (start < 0) throw new Error(`README.md has no "${HEADING}"`);
  const next = lines.findIndex((line, at) => at > start && line.startsWith('## '));
  const found: { version: string; changes: ReturnType<typeof change>[] }[] = [];
  for (const line of lines.slice(start + 1, next < 0 ? undefined : next)) {
    const version = /^### (\d+\.\d+\.\d+)$/.exec(line)?.[1];
    const release = found.at(-1);
    if (version) found.push({ version, changes: [] });
    else if (release && line.startsWith('- ')) release.changes.push(change(line.slice(2)));
    else if (release && line.trim() !== '') throw new Error(`README.md, ${release.version}: not a "- " line: ${line}`);
  }
  return found.map(({ version, changes }) => ({
    version,
    groups: ORDER.map((kind) => ({ kind, items: changes.filter((c) => c.kind === kind).map((c) => c.item) })).filter((g) => g.items.length > 0),
  }));
}

/** README.md names the files of the repository by their path, which the site does not serve. */
const onGitHub = (href: string): string => {
  if (/^([a-z]+:|\/\/)/i.test(href)) return href;
  const path = href.startsWith('#') ? `README.md${href}` : href.replace(/^\.?\//, '');
  return `https://github.com/abhijitbansal/smokejumper/blob/main/${path}`;
};

/** A text with its `code` and [links](address) apart. */
export function inline(text: string): Piece[] {
  const pieces: Piece[] = [];
  let at = 0;
  for (const m of text.matchAll(/`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g)) {
    if (m.index > at) pieces.push({ type: 'text', text: text.slice(at, m.index) });
    pieces.push(m[1] !== undefined ? { type: 'code', text: m[1] } : { type: 'link', text: m[2]!, href: onGitHub(m[3]!) });
    at = m.index + m[0].length;
  }
  if (at < text.length) pieces.push({ type: 'text', text: text.slice(at) });
  return pieces;
}
