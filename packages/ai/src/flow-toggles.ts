// Switches, checkboxes and radio buttons: when a part of a name is not enough to turn one on (D471).
import type { Locator as PwLocator, Page } from 'playwright';
import type { Locator } from './schemas';

/** What a click turns on or off. */
const TOGGLE_ROLES: ReadonlySet<string> = new Set(['switch', 'checkbox', 'radio']);
const TOGGLES = 'input[type="checkbox"], input[type="radio"], [role="switch"], [role="checkbox"], [role="radio"]';

const visibleCount = (matches: PwLocator): Promise<number> => matches.filter({ visible: true }).count();

/** All of `words` and no more, whatever the case and the space around and between them. */
const allOf = (words: string): RegExp => new RegExp(`^\\s*${words.trim().split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+')}\\s*$`, 'i');

/** What `t` names by its whole name, or null for a target that has no name to be whole. */
function namedWhole(page: Page, t: Locator): PwLocator | null {
  if ('role' in t) return page.getByRole(t.role as Parameters<Page['getByRole']>[0], { name: allOf(t.name) });
  if ('label' in t) return page.getByLabel(allOf(t.label));
  return 'text' in t ? page.getByText(allOf(t.text)) : null;
}

/** Whether a visible element of the page says exactly the name that one of `targets` looks for as a text. */
export async function saysExactly(page: Page, targets: Locator[]): Promise<boolean> {
  for (const t of targets) {
    const whole = 'text' in t ? namedWhole(page, t) : null;
    if (whole !== null && (await visibleCount(whole)) > 0) return true;
  }
  return false;
}

const oneSpaced = (words: string): string => words.replace(/\s+/g, ' ').trim();

/**
 * The one visible text that says the words of `t` whole in another case, as a target in the page's own case, so that the
 * cache finds it again; or null.
 */
export async function saidInAnyCase(page: Page, t: Locator, ms: number): Promise<Locator | null> {
  const matches = 'text' in t ? namedWhole(page, t)?.filter({ visible: true }) : undefined;
  if (!('text' in t) || matches === undefined || (await matches.count()) !== 1) return null;
  const said = oneSpaced((await matches.textContent({ timeout: ms }).catch(() => null)) ?? '');
  return said.toLowerCase() === oneSpaced(t.text).toLowerCase() ? { text: said, exact: true } : null;
}

/** Whether `t` asks for a switch, checkbox or radio button, by its role or by its label. */
async function asksForToggle(page: Page, t: Locator): Promise<boolean> {
  if ('role' in t) return TOGGLE_ROLES.has(t.role);
  if (!('label' in t)) return false;
  return (await visibleCount(page.getByLabel(t.label, t.exact ? { exact: true } : {}).and(page.locator(TOGGLES)))) > 0;
}

/** A switch, checkbox or radio button that `t` names only in part. */
export async function namesPartOfToggle(page: Page, t: Locator): Promise<boolean> {
  if (!(await asksForToggle(page, t))) return false;
  const whole = namedWhole(page, t);
  return whole !== null && (await visibleCount(whole)) === 0;
}
