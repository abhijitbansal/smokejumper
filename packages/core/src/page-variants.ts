// Addresses that are likely one page, so that the page budget of a crawl goes to different pages (D439, D453).
import { withoutTrailingSlashes } from '@smokejumper/spec';

const HTML_END = '.html';
const INDEX_END = '/index.html';

/** The path without the ending that a static server makes optional: `/x/`, `/x.html` and `/x/index.html` give `/x`. */
function stemOf(pathname: string): string {
  const end = pathname.endsWith(INDEX_END) ? INDEX_END : pathname.endsWith(HTML_END) ? HTML_END : '';
  return withoutTrailingSlashes(pathname.slice(0, pathname.length - end.length));
}

/**
 * The other ways one page is often written, with the same query and hash: `/x`, `/x/`, `/x.html` and `/x/index.html`.
 * That two of them are one page is decided by what they answer, never by the spelling.
 */
export function spellingsOf(address: string): string[] {
  const url = new URL(address);
  const stem = stemOf(url.pathname);
  const paths = stem === '' ? ['/', INDEX_END] : [stem, `${stem}/`, `${stem}${HTML_END}`, `${stem}${INDEX_END}`];
  return paths
    .filter((path) => path !== url.pathname)
    .map((path) => {
      const other = new URL(address);
      other.pathname = path;
      return other.href;
    });
}

const LANGUAGE_PARAMS: ReadonlySet<string> = new Set(['hl', 'lang', 'locale', 'language']);

// ISO 639-1, the old codes `in`, `iw` and `ji`, and two three-letter codes that sites commonly use. A list, not a guess by
// shape: `?lang=js` and `?lang=py` pick a code sample, not a language.
const LANGUAGES: ReadonlySet<string> = new Set(
  ('aa ab ae af ak am an ar as av ay az ba be bg bh bi bm bn bo br bs ca ce ch co cr cs cu cv cy da de dv dz ee el en eo es et eu ' +
    'fa ff fi fj fo fr fy ga gd gl gn gu gv ha he hi ho hr ht hu hy hz ia id ie ig ii ik io is it iu ja jv ka kg ki kj kk kl km ' +
    'kn ko kr ks ku kv kw ky la lb lg li ln lo lt lu lv mg mh mi mk ml mn mr ms mt my na nb nd ne ng nl nn no nr nv ny oc oj om ' +
    'or os pa pi pl ps pt qu rm rn ro ru rw sa sc sd se sg si sk sl sm sn so sq sr ss st su sv sw ta te tg th ti tk tl tn to tr ' +
    'ts tt tw ty ug uk ur uz ve vi vo wa wo xh yi yo za zh zu in iw ji fil yue').split(' '),
);

/** A language tag: the language, then an optional script and an optional region (`zh-Hant-TW`, `pt_BR`, `es-419`). */
const LANGUAGE_TAG = /^([a-z]{2,3})(?:[-_][a-z]{4})?(?:[-_](?:[a-z]{2}|\d{3}))?$/i;

const isLanguageCode = (value: string): boolean => LANGUAGES.has((LANGUAGE_TAG.exec(value)?.[1] ?? '').toLowerCase());

// Language codes that are also a programming language or a file type (ActionScript, Crystal, C#, Emacs Lisp, GDScript, Hy,
// Io, Kivy, Makefile, ML, Mathematica, Perl, PowerShell, Scala script, shared object, Scheme, Smalltalk, SystemVerilog,
// Teal, TypeScript). `lang` and `language` also pick a code sample, so alone these are not a language there.
const ALSO_CODE: ReadonlySet<string> = new Set('as cr cs el gd hy io kv mk ml nb pl ps sc so ss st sv tl ts'.split(' '));
const CODE_PARAMS: ReadonlySet<string> = new Set(['lang', 'language']);

/** Whether one `name=value` of a query picks a language. */
function picksLanguage(pair: string): boolean {
  const [read] = [...new URLSearchParams(pair)];
  if (read === undefined) return false;
  const [name, value] = [read[0].toLowerCase(), read[1]];
  // with a region or a script the value is a language tag, whatever its first part is (`cs-CZ`)
  if (CODE_PARAMS.has(name) && ALSO_CODE.has(value.toLowerCase())) return false;
  return LANGUAGE_PARAMS.has(name) && isLanguageCode(value);
}

/**
 * For an address with a language parameter: `plain`, the address without it, and `group`, which two addresses share when
 * they differ only in the value of such a parameter. Undefined for any other address. The rest of the query stays as written.
 */
export function languageOf(address: string): { plain: string; group: string } | undefined {
  const url = new URL(address);
  const pairs = url.search.slice(1).split('&');
  if (!pairs.some(picksLanguage)) return undefined;
  const written = (kept: string[]): string => {
    const other = new URL(address);
    other.search = kept.join('&');
    return other.href;
  };
  return {
    plain: written(pairs.filter((pair) => !picksLanguage(pair))),
    group: written(pairs.map((pair) => (picksLanguage(pair) ? `${pair.split('=')[0]}=*` : pair))),
  };
}

/** The run's one warning for the language variants a crawl did not visit. */
export function languageSentence(count: number): string {
  const links = count === 1 ? '1 link that differs only in its' : `${count} links that differ only in their`;
  return `${links} language parameter (hl, lang, locale or language) ${count === 1 ? 'was' : 'were'} not visited`;
}
