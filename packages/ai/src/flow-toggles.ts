// Switches, checkboxes and radio buttons: when a part of a name is not enough to turn one on, and how a click reaches one
// that cannot be hit where it is (D471).
import { setTimeout as sleep } from 'node:timers/promises';
import type { Dialog, ElementHandle, Locator as PwLocator, Page } from 'playwright';
import { ACTS, inTime } from './flow-guard';
import { pressOnce, type Press } from './flow-press';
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

/** Whether one of `texts` stands outside `box` and its labels: a click on a text inside them is a click on the box. */
function anyOutside(texts: Node[], box: Node | null): boolean {
  const own = box === null ? [] : [box, ...((box as HTMLInputElement).labels ?? [])];
  return texts.some((text) => !own.some((part) => part.contains(text)));
}

/**
 * Whether a visible element of the page says exactly the name that one of `targets` looks for as a text. With `boxes`
 * matching one element, its own label says nothing against it.
 */
export async function saysExactly(page: Page, targets: Locator[], boxes?: PwLocator): Promise<boolean> {
  const shown = boxes?.filter({ visible: true });
  const box = shown !== undefined && (await shown.count()) === 1 ? await shown.elementHandle() : null;
  for (const t of targets) {
    const whole = 'text' in t ? namedWhole(page, t) : null;
    if (whole === null) continue;
    const said = whole.filter({ visible: true });
    if (box === null ? (await said.count()) > 0 : await said.evaluateAll(anyOutside, box)) return true;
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

const POLL_MS = 100;
/** milliseconds the last question about a label has at least, however little is left of the limit */
const ANSWER_MS = 500;
/** milliseconds a box is watched for a change after the click on its label: a framework can set it a moment later */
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
 * Clicks the label of a box at a point that follows no link, and says whether that is seen to have done something: the
 * box changed or became indeterminate, or a dialog opened. A radio button that was chosen already stays as it was, and a
 * page that left or drew the box anew says nothing about it. `way` is how the one press of the step is made.
 */
export async function clickByLabel(label: ElementHandle, way: Omit<Press, 'aim'>): Promise<boolean> {
  const { page, el, deadline, halted } = way;
  const left = (): number => Math.max(1, deadline - Date.now());
  const input = (await el.elementHandle({ timeout: left() })) as ElementHandle<HTMLInputElement>;
  // a page that is being left gives no answer, and the question has no limit of its own
  const find = (): Promise<{ x: number; y: number } | null> =>
    inTime(left() + ANSWER_MS, label.evaluate(freePoint, { input, acts: ACTS }), halted).catch((e: unknown) => {
      if (!(e instanceof Error && e.name === 'TimeoutError')) throw e;
      throw new Error(`Timeout ${way.ms}ms exceeded: the page gave no answer about the label of the box, so it was not pressed`, { cause: e });
    });
  // a cover can still be on its way out
  let position = await find();
  while (position === null) {
    if (Date.now() >= deadline) throw new Error('the box cannot be hit where it is, and no point of its label is free of a link or another control, or of what covers it');
    await sleep(POLL_MS);
    position = await find();
  }
  const before = await input.evaluate((node) => ({ checked: node.checked, indeterminate: node.indeterminate, type: node.type }));
  let asked = false;
  const answer = (dialog: Dialog): void => {
    asked = true;
    // with a listener on the page the answer is ours to give: the one Playwright gives without it
    void (dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss()).catch(() => undefined);
  };
  page.on('dialog', answer);
  try {
    if (await pressOnce({ ...way, aim: { at: label, position } })) return true;
    if (before.type === 'radio' && before.checked) return true;
    const until = Date.now() + CHECKED_MS;
    for (;;) {
      if (asked) return true;
      const now = await input.evaluate((node) => (node.isConnected ? { checked: node.checked, indeterminate: node.indeterminate } : null)).catch(() => null);
      if (now === null || now.checked !== before.checked || now.indeterminate || before.indeterminate) return true;
      if (Date.now() >= until) return false;
      await sleep(POLL_MS);
    }
  } finally {
    page.off('dialog', answer);
  }
}

/** A switch, checkbox or radio button that `t` names only in part. */
export async function namesPartOfToggle(page: Page, t: Locator): Promise<boolean> {
  if (!(await asksForToggle(page, t))) return false;
  const whole = namedWhole(page, t);
  return whole !== null && (await visibleCount(whole)) === 0;
}
