/** The warnings of a run, those that say the same of several pages as one. */

export interface WarningGroup {
  first: string;
  /** the other warnings that differ from it only in the page or the address they name, each once */
  others: string[];
}

/** The page a warning opens with, as `/route@375,768: `, and any address in it. */
const PAGE_BEFORE = /^\/\S*@[\w, ]+?: /;
const ADDRESS = /https?:\/\/[^\s;,)]+/g;

const shapeOf = (warning: string): string => warning.replace(PAGE_BEFORE, '').replace(ADDRESS, '<address>');

/** In the order of the first of each. */
export function groupedWarnings(warnings: readonly string[]): WarningGroup[] {
  const groups = new Map<string, WarningGroup>();
  for (const warning of new Set(warnings)) {
    const group = groups.get(shapeOf(warning));
    if (group === undefined) groups.set(shapeOf(warning), { first: warning, others: [] });
    else group.others.push(warning);
  }
  return [...groups.values()];
}
