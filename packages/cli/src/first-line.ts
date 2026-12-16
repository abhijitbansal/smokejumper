// Imports nothing, and must stay so: start.ts uses it before main is loaded, and whatever start.ts imports is loaded
// before `auth` can clear the browser driver's debug variables (D276).

/** The first line of an error message, or `unknown error` when it has none (`''.split('\n')[0]` is `''`, which `??` keeps). */
export function firstLine(message: string): string {
  return message.split('\n')[0] || 'unknown error';
}
