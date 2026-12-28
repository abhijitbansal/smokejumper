/**
 * The pages a bullet of the summary names by their path or address (D591). A reader goes to the page a sentence names, so
 * it must be one of the run, or stand in a finding the bullet names. A page named in words is not read. Pure.
 */

/** An address or a path as a sentence writes one: at its start, or after a space, a quote or a bracket. */
const NAMED = /(?<=^|[\s("'`“‘[])(?:https?:\/\/|\/)[^\s"'`”’()<>,]*/g;
/** As `NAMED`, in the text of a finding, where an address can also stand inside a selector or a message. */
const HELD = /(?:https?:\/\/|(?<![\p{L}\p{N}_./-])\/)[^\s"'`”’()<>,]*/gu;

/** A token without the punctuation of the sentence behind it; a bracket stays when it closes one of the token. */
const cut = (token: string): string => {
  const bare = token.replace(/[.,;:!?]+$/, '');
  return bare.includes('[') ? bare : bare.replace(/[\].,;:!?]+$/, '');
};

/** The path of an address or of a path, without query, fragment and the slash at its end. */
function pathOf(address: string): string {
  const path = URL.canParse(address) ? new URL(address).pathname : (address.split(/[?#]/)[0] as string);
  return path.replace(/(?<=.)\/+$/, '');
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The pages of a route: `[id]` and `:id` are one part of a path, `[...slug]` and `*` any rest of it. */
function pagesOfRoute(route: string): RegExp {
  const parts = pathOf(route).split('/').map((part) => {
    if (/^\[\[?\.\.\..*\]\]?$|^\*+$/.test(part)) return '.+';
    return /^(?:\[.*\]|:.+)$/.test(part) ? '[^/]+' : escaped(part);
  });
  return new RegExp(`^${parts.join('/')}$`);
}

/** A line for each page of `text` that is in none of `routes` and none of `texts`, the words of the findings it names. */
export function pageProblems(text: string, routes: readonly string[], texts: readonly string[]): string[] {
  const held = new Set(texts.flatMap((one) => (one.match(HELD) ?? []).map((token) => pathOf(cut(token)))));
  const pages = routes.map(pagesOfRoute);
  const unknown = (text.match(NAMED) ?? []).map(cut).filter((token) => {
    const path = pathOf(token);
    // "3 /4" and a slash by itself name no page
    return /\p{L}/u.test(path) && !held.has(path) && !pages.some((page) => page.test(path));
  });
  return [...new Set(unknown)].map((token) => `"${token}" is no page of this run and stands in no finding this bullet names; write the page as that finding does, or leave it out`);
}
