import type { Metadata } from 'next';
import { DropLang } from './drop-lang';

// its look-alikes for `page-basics`: no description and no icon, which a site on this machine does not need
export const metadata: Metadata = { title: 'No language here', description: null, icons: null };

/** Planted: no `lang`, which axe reports, so `page-basics` must leave it to axe. */
export default function NoLanguage() {
  return (
    <>
      <h1>No language here</h1>
      <DropLang />
    </>
  );
}
