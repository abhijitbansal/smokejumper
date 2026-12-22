/**
 * The ways a browser and a page write a value (D427): in the path, the query or the fragment of an address, as a URL component,
 * in the form encoding, with percent escapes in lower case, escaped for HTML or for a JSON string, and as base64. Each is the
 * same secret to whoever reads a report. Percent escapes in mixed case are matched by the scrubber, which ignores their case.
 */

const HTML_ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** What a serialiser escapes: in a text; in an attribute, as older and newer browsers do; and what a template engine does. */
const HTML_SETS = [/[&<>]/g, /[&"]/g, /[&<>"]/g, /[&<>"']/g];
const PERCENT_ESCAPE = /%[0-9A-F]{2}/g;
/** A `.` or `..` part, which the address parser would resolve away, leaving a part of the value only. */
const DOT_PART = /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i;

function componentForm(value: string): string | null {
  try {
    return encodeURIComponent(value);
  } catch {
    return null; // a lone surrogate
  }
}

/** The value as the address parser writes it in the part `part`; the value itself where the part cannot hold it whole. */
function addressForm(part: 'pathname' | 'search' | 'hash' | 'password', value: string): string {
  if (part === 'pathname' && DOT_PART.test(value)) return value;
  const address = new URL('http://a.invalid/');
  address[part] = part === 'pathname' ? `/${value}` : part === 'search' ? `?${value}` : part === 'hash' ? `#${value}` : value;
  return part === 'password' ? address.password : address[part].slice(1);
}

/** The forms of `value` that stand in an address or a form body, each also with its escapes in lower case. */
function percentForms(value: string): string[] {
  const forms = [
    componentForm(value),
    ...(['pathname', 'search', 'hash', 'password'] as const).map((part) => addressForm(part, value)),
    new URLSearchParams({ k: value }).toString().slice(2),
  ].filter((form): form is string => form !== null);
  return forms.flatMap((form) => [form, form.replace(PERCENT_ESCAPE, (escape) => escape.toLowerCase())]);
}

function markupForms(value: string): string[] {
  const html = HTML_SETS.map((set) => value.replace(set, (char) => HTML_ESCAPES[char] as string));
  const json = JSON.stringify(value).slice(1, -1);
  return [...html, ...html.map((form) => form.replaceAll('&#39;', '&#x27;')), json, json.replaceAll('/', '\\/')];
}

function base64Forms(value: string): string[] {
  const standard = Buffer.from(value, 'utf8').toString('base64');
  const bare = standard.replace(/=+$/, '');
  return [standard, bare, bare.replaceAll('+', '-').replaceAll('/', '_')];
}

/** Every other way `value` is written; the value itself may be among them. */
export const writtenForms = (value: string): string[] => [...percentForms(value), ...markupForms(value), ...base64Forms(value)];
