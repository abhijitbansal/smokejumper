// Switches, checkboxes and radio buttons: when a part of a name is not enough to turn one on, and how a click reaches one
// that cannot be hit where it is (D471).
import { setTimeout as sleep } from 'node:timers/promises';
import type { ElementHandle, Locator as PwLocator, Page } from 'playwright';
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

/**
 * The label to click for a checkbox or radio button that cannot be hit where it is (one pixel small, transparent under
 * its label, or moved off the screen), or null when the element takes the click itself. The label of a disabled one is
 * refused by the click, as the element is.
 */
export async function labelToClick(el: PwLocator, ms: number): Promise<ElementHandle | null> {
  const toggleLabel = (node: Node): HTMLLabelElement | null => {
    if (!(node instanceof HTMLInputElement) || (node.type !== 'checkbox' && node.type !== 'radio')) return null;
    node.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const box = node.getBoundingClientRect();
    const root = node.getRootNode() as Document | ShadowRoot;
    if (root.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === node) return null;
    return [...(node.labels ?? [])].find((l) => l.getBoundingClientRect().width > 1) ?? null;
  };
  // the element can be gone by now: the wait for it is the action's, not the default of the page
  const label = await el.evaluateHandle(toggleLabel, undefined, { timeout: ms });
  return label.asElement() as ElementHandle | null;
}

/** Inside a label, what does its own thing on a click instead of the label's. */
const ACTS = 'a[href], area[href], button, input, select, textarea, summary, [onclick], [role="button"], [role="link"], [role="switch"], [role="checkbox"], [role="radio"], [role="menuitem"], [role="tab"]';
const POLL_MS = 100;
/** milliseconds a box may take to change after the click on its label: a framework can set it a moment later */
const CHECKED_MS = 2000;

/**
 * A point of the label that belongs to no link or control and lies under no other element, measured from the top left of
 * its padding box, which is what a click position is measured from; null when there is none now.
 */
function freePoint(label: Node, { input, acts }: { input: Node | null; acts: string }): { x: number; y: number } | null {
  const element = label as HTMLElement;
  element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const root = element.getRootNode() as Document | ShadowRoot;
  const box = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  for (const rect of element.getClientRects()) {
    for (const down of [0.5, 0.15, 0.85]) {
      for (const across of [0.5, 0.05, 0.95, 0.25, 0.75, 0.15, 0.85, 0.35, 0.65]) {
        const x = rect.x + rect.width * across;
        const y = rect.y + rect.height * down;
        const hit = root.elementFromPoint(x, y);
        if (hit === null || (hit !== input && !element.contains(hit))) continue;
        const control = hit.closest(acts);
        // what is around the label counts when it is a link only: a row that listens for clicks is no control of its own
        if (control !== null && control !== input && control !== element && (element.contains(control) || control.matches('a[href], area[href]'))) continue;
        return { x: x - box.x - Number.parseFloat(style.borderLeftWidth), y: y - box.y - Number.parseFloat(style.borderTopWidth) };
      }
    }
  }
  return null;
}

/**
 * Clicks the label of a box at a point that follows no link, and reads whether the box changed. A radio button that was
 * chosen already stays as it was, and a page that left or drew the box anew says nothing about it.
 */
export async function clickByLabel(el: PwLocator, label: ElementHandle, ms: number, beforeClick: () => void): Promise<void> {
  const input = (await el.elementHandle({ timeout: ms })) as ElementHandle<HTMLInputElement>;
  const find = (): Promise<{ x: number; y: number } | null> => label.evaluate(freePoint, { input, acts: ACTS });
  // a cover can still be on its way out
  const deadline = Date.now() + ms;
  let position = await find();
  while (position === null) {
    if (Date.now() >= deadline) throw new Error('the box cannot be hit where it is, and no point of its label is free of a link or another control, or of what covers it');
    await sleep(POLL_MS);
    position = await find();
  }
  const { checked, type } = await input.evaluate((node) => ({ checked: node.checked, type: node.type }));
  beforeClick();
  await label.click({ position, timeout: ms });
  if (type === 'radio' && checked) return;
  const until = Date.now() + CHECKED_MS;
  for (;;) {
    const now = await input.evaluate((node) => (node.isConnected ? node.checked : null)).catch(() => null);
    if (now === null || now !== checked) return;
    if (Date.now() >= until) throw new Error('the click on the label of the box did not change it');
    await sleep(POLL_MS);
  }
}

/** A switch, checkbox or radio button that `t` names only in part. */
export async function namesPartOfToggle(page: Page, t: Locator): Promise<boolean> {
  if (!(await asksForToggle(page, t))) return false;
  const whole = namedWhole(page, t);
  return whole !== null && (await visibleCount(whole)) === 0;
}
