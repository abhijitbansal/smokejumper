import type { Head } from './content';
import type { Kind } from './lib/changelog';

// The words round the releases of the Changelog page. What each release changed is read from README.md (lib/changelog.ts).
export const logNav = { label: 'Changelog', href: './changelog.html', whatsNew: 'What\u2019s new' } as const;

export const logMeta = { title: 'smokejumper changelog: what each release brought' } as const;

export const logHero = {
  title: { a: 'What each release ', em: 'brought', b: '.' } satisfies Head,
  sub: 'New features first, then what was fixed, what behaves differently, and how the release scored on real sites.',
  toc: 'Releases',
} as const;

export const kindLabel: Record<Kind, string> = {
  new: 'New',
  fixed: 'Fixed',
  changed: 'Behaves differently',
  results: 'How it did on real sites',
};

/** The day a release came to npm (`npm view smokejumper time`). A release without a day here shows none. */
export const released: Readonly<Record<string, string>> = {
  '0.9.2': '31 December 2026',
  '0.9.1': '31 December 2026',
  '0.9.0': '31 December 2026',
  '0.8.2': '30 December 2026',
  '0.8.1': '30 December 2026',
  '0.8.0': '29 December 2026',
  '0.7.0': '28 December 2026',
  '0.6.0': '25 December 2026',
  '0.5.0': '24 December 2026',
  '0.4.0': '22 December 2026',
  '0.3.0': '21 December 2026',
  '0.2.0': '19 December 2026',
  '0.1.0': '13 December 2026',
};

export const logFull = {
  label: 'Every change in full',
  href: 'https://github.com/abhijitbansal/smokejumper/blob/main/packages/cli/CHANGELOG.md',
} as const;
