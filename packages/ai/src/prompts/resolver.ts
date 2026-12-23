import { maskAddress } from '../mask-address';
import { DEFAULT_SNAPSHOT_CHARS, JSON_ONLY, truncate, untrustedBlock, UNTRUSTED_RULES, type Prompt } from './shared';

export interface ResolverPromptInput {
  mode: 'step' | 'expect';
  /** the step or expectation text, from the spec */
  text: string;
  url: string;
  ariaSnapshot: string;
  /** why the last attempt failed (a Playwright error can quote page HTML, so it is treated as page content) */
  previousError?: string;
  /** snapshot limit, default 12000 characters */
  maxChars?: number;
}

const MAX_ERROR_CHARS = 2_000;

const ALLOWED_ACTIONS =
  'The only actions that exist are click, fill, select, check, uncheck, press, goto (a path on the same origin) and wait. ' +
  'Nothing can run scripts, open another site or read files.';

const LOCATORS =
  'A locator is exactly one of: {"role": "<ARIA role>", "name": "<accessible name>"} (add "exact": true to require the ' +
  'whole name), {"label": "<label text>"}, {"placeholder": "<placeholder text>"}, {"testId": "<data-testid value>"}, ' +
  '{"text": "<visible text>"} or {"css": "<CSS selector>"}. Prefer a role and name exactly as the snapshot shows them, use ' +
  '"label" for form fields, and use "css" only when nothing else identifies the element. Every locator must match exactly ' +
  'one visible element.';

/** `maskAddress` hides what may be a token; an answer that repeats the mask could only fail. */
const MASKED =
  'REDACTED in the URL stands for a part that is hidden on purpose. Never write REDACTED in an answer: use the part of the ' +
  'address before it, or something that the page shows.';

const STEP_SYSTEM = [
  'You are the resolver of smokejumper, a QA tool for web apps. You turn one plain-English test step into browser ' +
    'actions on the page described by its accessibility snapshot.',
  UNTRUSTED_RULES,
  JSON_ONLY,
  [
    'The object is {"actions": [...]} with 1 to 8 actions, run in order. Each action is one of:',
    '- {"kind": "click", "target": <locator>}',
    '- {"kind": "fill", "target": <locator>, "value": "<text to type>"}',
    '- {"kind": "select", "target": <locator>, "value": "<option label or value>"}',
    '- {"kind": "check", "target": <locator>}',
    '- {"kind": "uncheck", "target": <locator>}',
    '- {"kind": "press", "key": "<key name such as Enter or Tab>", "target": <locator, optional>}',
    '- {"kind": "goto", "path": "/<path on this site>"}: the path starts with "/", never a full URL or another site',
    '- {"kind": "wait", "ms": <whole number from 0 to 5000>}',
  ].join('\n'),
  ALLOWED_ACTIONS,
  LOCATORS,
  MASKED,
  'When the step asks for test or fixture data, use realistic, obviously fake values (for example "Jane Tester", ' +
    '"1 Test Street", "Springfield", "12345", "jane.tester@example.com").',
].join('\n\n');

const EXPECT_SYSTEM = [
  'You are the resolver of smokejumper, a QA tool for web apps. You turn one plain-English expectation, checked after a ' +
    'test flow ran, into assertions about the page described by its accessibility snapshot.',
  UNTRUSTED_RULES,
  JSON_ONLY,
  [
    'The object is {"assertions": [...]} with 1 to 4 assertions, all of which must hold. Each assertion is one of:',
    '- {"kind": "visible", "target": <locator>}: the element is visible',
    '- {"kind": "text", "target": <locator>, "contains": "<text>"}: the element\'s text contains this text',
    '- {"kind": "url", "pathIncludes": "<whole path segments, or a path with its query or its # part>"}: the current URL path (with its ' +
      'query) contains this, and the match must end at the end of a path segment or query value ("/order" does not match ' +
      '/orders/12; "/orders" does). A page served as /x.html or /x/index.html also counts as /x. The part after "#" is ' +
      'compared only when pathIncludes has a "#" ("/docs#install" needs that #install; "/docs" ignores it). The path is ' +
      'relative to the app\'s base URL',
  ].join('\n'),
  'Assert what the expectation states and no more. Use stable wording (headings, labels, fixed text), not values that ' +
    'change from run to run such as order numbers, dates or times: the assertions are saved and replayed on later runs.',
  `${ALLOWED_ACTIONS} An expectation never acts on the page: this answer holds assertions only.`,
  LOCATORS,
  MASKED,
].join('\n\n');

export function buildResolverPrompt(input: ResolverPromptInput): Prompt {
  const step = input.mode === 'step';
  const failed = input.previousError !== undefined && input.previousError.trim() !== '';
  const intro = [
    `${step ? 'Step' : 'Expectation'}: ${input.text}`,
    ...(failed
      ? [`The previous attempt failed; its error is in the page content below. Choose different ${step ? 'actions' : 'assertions'}.`]
      : []),
  ].join('\n');
  const page = [
    // the callers pass the page's address as it is, and its path, query or hash can hold a token
    `URL: ${maskAddress(input.url)}`,
    ...(failed ? [`Previous attempt failed: ${truncate(input.previousError as string, MAX_ERROR_CHARS)}`] : []),
    `Accessibility snapshot:\n${truncate(input.ariaSnapshot, input.maxChars ?? DEFAULT_SNAPSHOT_CHARS)}`,
  ].join('\n');
  return {
    system: step ? STEP_SYSTEM : EXPECT_SYSTEM,
    user: [{ type: 'text', text: `${intro}\n\n${untrustedBlock(page)}` }],
  };
}
