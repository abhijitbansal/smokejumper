import { redactText } from '@smokejumper/core';
import { maskAddress } from '../mask-address';
import { clipLine, DEFAULT_SNAPSHOT_CHARS, JSON_ONLY, MASKED, SCREENSHOT_NOTE, truncate, untrustedBlock, UNTRUSTED_RULES, type Prompt } from './shared';

export interface PlannerPromptInput {
  route: string;
  url: string;
  title: string;
  ariaSnapshot: string;
  links: string[];
  hasScreenshot: boolean;
  /** snapshot limit, default 12000 characters */
  maxChars?: number;
}

const MAX_LINKS = 100;
const MAX_LINE_CHARS = 300;

const SYSTEM = [
  'You are the planner of smokejumper, a QA tool for web apps. You draft the test spec for one page from its ' +
    'accessibility snapshot, its links and, when attached, a screenshot. A person reviews every draft before it is used.',
  UNTRUSTED_RULES,
  JSON_ONLY,
  [
    'The object has these fields:',
    '- "purpose": one sentence, at most 300 characters, saying what the page is for from its user\'s point of view.',
    '- "flows": an array of at most 5 user journeys worth testing on this page (empty when none is clear). Each flow is ' +
      'an object with "id" (lowercase letters, digits and hyphens, unique, for example "place-order"), "steps" (1 to 12 ' +
      'plain-English steps, in order) and an optional "expect" (one sentence saying what must be true after the last step).',
    '- "invariants": an array of at most 8 short statements that should always be true on this page and can be checked ' +
      'from the page alone (for example "The order total equals the sum of the line items plus shipping"). ' +
      'An invariant can be judged on a phone picture too, so state only what holds at every screen width.',
  ].join('\n'),
  'Write each step in one of these forms where you can, with the exact visible text from the snapshot: ' +
    '"Click <button or link text>", "Fill <field label> with <value>", "Select <option>" or "Select <option> from <field label>", ' +
    '"Check <checkbox label>", "Uncheck <checkbox label>", "Press Enter" (or Escape, Tab, ArrowDown, ArrowUp, ArrowLeft, ' +
    'ArrowRight, Space, Backspace) and "Go to /<path>". "Select <option>" takes a radio button, an option that is on screen, ' +
    'or else the one list on screen that has an option of exactly that text: when two lists have it, name the list with "from". Put a name in double quotes when it contains "with", "as", "into", ' +
    '"in" or "from". Write "expect" as shows "<exact visible text>" or URL contains /<path>, joined with "and" when both apply. ' +
    'In "URL contains /<path>", /x also matches /x.html and /x/index.html, and a "#" part of the address counts only when the path you write has one.',
  'Only propose flows that are safe to repeat against a test deployment: never delete data, pay real money, contact real ' +
    'people or change account security settings. Leave a flow out rather than guess at one.',
  MASKED,
].join('\n\n');

export function buildPlannerPrompt(input: PlannerPromptInput): Prompt {
  // everything is masked before it is cut: a token across a cut has no shape any more
  const links = input.links.slice(0, MAX_LINKS).map((l) => clipLine(maskAddress(l), MAX_LINE_CHARS));
  const more = input.links.length - links.length;
  const page = [
    `URL: ${clipLine(maskAddress(input.url), MAX_LINE_CHARS)}`,
    `Title: ${clipLine(redactText(input.title), MAX_LINE_CHARS) || '(none)'}`,
    links.length === 0 ? 'Links: (none)' : `Links (${input.links.length}):\n${links.join('\n')}${more > 0 ? `\n(${more} more links not shown)` : ''}`,
    `Accessibility snapshot:\n${truncate(redactText(input.ariaSnapshot), input.maxChars ?? DEFAULT_SNAPSHOT_CHARS)}`,
  ].join('\n');
  const intro = [`Route: ${maskAddress(input.route)}`, ...(input.hasScreenshot ? [SCREENSHOT_NOTE] : [])].join('\n');
  return { system: SYSTEM, user: [{ type: 'text', text: `${intro}\n\n${untrustedBlock(page)}` }] };
}
