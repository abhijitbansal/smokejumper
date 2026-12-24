// Reads the clean-up steps out of docs/uninstall.md, in the shape check-cleanup.mjs judges: a heading per step, its shell lines.
export function readUninstall(markdown) {
  const steps = [];
  let inCode = false;
  for (const text of markdown.split('\n')) {
    if (text.startsWith('```')) inCode = !inCode;
    else if (inCode) steps.at(-1)?.lines.push({ text });
    else if (/^## \d+\. /.test(text)) steps.push({ label: text.slice(3), lines: [] });
  }
  return { steps };
}
