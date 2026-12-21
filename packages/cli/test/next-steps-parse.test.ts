import { describe, expect, it } from 'vitest';
import { hintText, nextSteps } from '../src/next-steps';
import { MAX_HINTS } from '../src/next-steps';
import { COMMAND_NEEDS } from '../src/next-steps/needs';
import { shWords, shellSplit } from './next-steps-shell';
import { parseHint, parseWords } from './next-steps-parse';
import { ALL_VARIANTS, CONTEXTS, ctxOf, HOSTILE_VALUES, NEVER_PRINTED_VALUES, outcomeOf, RUN_REF } from './next-steps-scenarios';

const NEEDS_CONFIG = Object.entries(COMMAND_NEEDS).filter(([, needs]) => needs.config === true).map(([name]) => name);

/** every hint of every result in every context, with where it came from */
async function everyHint(): Promise<Array<{ where: string; command: string; outcome: (typeof ALL_VARIANTS)[number]['outcome']; ctxName: string; ctx: (typeof CONTEXTS)[number]['ctx'] }>> {
  const all = [];
  for (const { name, outcome } of ALL_VARIANTS) {
    for (const { name: ctxName, ctx } of CONTEXTS) {
      for (const hint of nextSteps(outcome, ctx)) {
        if (hint.command !== null) all.push({ where: `${name} / ${ctxName}`, command: hint.command, outcome, ctxName, ctx });
      }
    }
  }
  return all;
}

describe('every hinted command is one the real program accepts (design 2)', () => {
  it('parses each command of each result in each context, with its flags and arguments', async () => {
    const hinted = await everyHint();
    const failures: string[] = [];
    for (const h of hinted) {
      const parsed = await parseHint(h.command);
      if (!parsed.ok) failures.push(`${h.where}: ${h.command} -> ${parsed.error}`);
    }
    expect(failures).toEqual([]);
    // positive control: the walk saw a lot of commands, in more than one command word
    expect(hinted.length).toBeGreaterThan(300);
    expect(new Set(hinted.map((h) => shellSplit(h.command)[2] ?? shellSplit(h.command)[1])).size).toBeGreaterThan(10);
  });

  it('the oracle can fail: the real program refuses a renamed flag and an unknown command', async () => {
    expect((await parseWords(['run', '--changd'])).ok).toBe(false);
    expect((await parseWords(['frobnicate'])).ok).toBe(false);
    expect((await parseWords(['run', '--changed', '--base', 'origin/main'])).ok).toBe(true);
  });

  it('keeps a value from outside as the one argument the program receives, or a placeholder', async () => {
    const hostile = [...HOSTILE_VALUES, 'http://a/b?c=1&d=2'];
    for (const value of hostile) {
      const crawl = nextSteps(outcomeOf('init', { configCreated: true, startURL: value }, { hasConfig: null }), ctxOf()).find((h) => h.command?.includes(' crawl '));
      const parsed = await parseHint(crawl?.command ?? '');
      expect(parsed.ok, `${JSON.stringify(value)}: ${crawl?.command}`).toBe(true);
      if (!parsed.ok) continue;
      // the program got exactly the value, or the placeholder when it could not be made safe: never anything else
      expect([value, '<url>']).toContain(parsed.args[0]);
      expect(parsed.args[0]).toBe(NEVER_PRINTED_VALUES.has(value) || value.includes('?') ? '<url>' : value);
    }
  });

  it.each(HOSTILE_VALUES)('hands /bin/sh the same words that the tokenizer sees for the hostile route %j', async (value) => {
    const [only] = nextSteps(outcomeOf('run', { verdict: 'PASS', specs: 3, newRoutes: [value] }), ctxOf());
    const command = only?.command ?? '';
    expect(command, 'the hint for a new route').toContain('plan');
    const words = shellSplit(command);
    // a placeholder is a redirect to a shell, so the second opinion is asked only of a command that is all values
    const route = words[3];
    if (!route?.startsWith('<')) expect(shWords(command)).toEqual(words);
    // the route is one word, the original, or the placeholder; a quote, a backslash, a leading dash and control characters never get through.
    // A value with a `[` is a route with a parameter: the hint asks for a real path, and names no route (M8)
    const placeholder = value.includes('[') ? '<path>' : '<route>';
    expect([value, placeholder]).toContain(route);
    expect(route).toBe(NEVER_PRINTED_VALUES.has(value) || value.includes('[') ? placeholder : value);
  });

  it.each(HOSTILE_VALUES)('carries the hostile folder %j as one --cwd value, or leaves it as a placeholder', async (value) => {
    const [first] = nextSteps(outcomeOf('run', { verdict: 'FAIL', findings: 2, gating: 1, specs: 3, earlierRun: true, runRef: RUN_REF }, { code: 1 }), ctxOf({ cwd: value, config: value }));
    const parsed = await parseHint(first?.command ?? '');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const unsafe = NEVER_PRINTED_VALUES.has(value);
    expect(parsed.opts['cwd']).toBe(unsafe ? '<dir>' : value);
    expect(parsed.opts['config']).toBe(unsafe ? '<file>' : value);
  });

  it.each(HOSTILE_VALUES)('on Windows puts nothing but a plain word or a placeholder for the hostile route %j, and never quotes', (value) => {
    const [only] = nextSteps(outcomeOf('run', { verdict: 'PASS', specs: 3, newRoutes: [value] }), ctxOf({ platform: 'win32' }));
    const command = only?.command ?? '';
    const route = command.split(' ').slice(3).join(' ');
    expect(command).not.toMatch(/['"`\\%!^&]/);
    // none of these is a plain word, so each is the placeholder (the words test holds the positive control: `/a-b` stays)
    expect(route).toBe(value.includes('[') ? '<path>' : '<route>');
  });
});

describe('a hint is never for what cannot work here, or for what was just done', () => {
  it('offers no command that needs a config when there is none, and does offer them with one (positive control)', async () => {
    const withConfig = new Set<string>();
    for (const h of (await everyHint()).filter((x) => x.ctx.hasConfig)) withConfig.add(shellSplit(h.command).slice(h.command.startsWith('npx') ? 2 : 1)[0] as string);
    for (const name of ['run', 'plan', 'baseline', 'routes', 'spec']) expect(withConfig.has(name), `${name} is offered somewhere with a config`).toBe(true);
    for (const h of (await everyHint()).filter((x) => !x.ctx.hasConfig)) {
      const words = shellSplit(h.command).slice(h.command.startsWith('npx') ? 2 : 1);
      expect(NEEDS_CONFIG, `${h.where}: ${h.command}`).not.toContain(words[0]);
    }
  });

  it('offers no --changed and no impact when there is no git, and offers them with git (positive control)', async () => {
    const all = await everyHint();
    expect(all.filter((h) => h.ctx.hasGit).some((h) => h.command.includes('--changed'))).toBe(true);
    expect(all.filter((h) => !h.ctx.hasGit).filter((h) => h.command.includes('--changed') || /smokejumper impact /.test(h.command))).toEqual([]);
  });

  it('offers nothing that needs a project after a crawl of another site', async () => {
    const foreign = ALL_VARIANTS.filter(({ outcome }) => 'anonymous' in outcome && outcome.anonymous);
    expect(foreign.length).toBeGreaterThan(1);
    for (const { name, outcome } of foreign) {
      for (const { ctx } of CONTEXTS) {
        for (const hint of nextSteps(outcome, ctx)) {
          expect(hint.command ?? '', name).not.toMatch(/smokejumper (run|baseline|plan|impact|routes|auth|spec)( |$)/);
        }
      }
    }
  });

  it('never offers the command that was just run, unless it adds a flag the person did not give', async () => {
    for (const h of await everyHint()) {
      const parsed = await parseHint(h.command);
      if (!parsed.ok || parsed.path[0] !== h.outcome.command) continue;
      // same command: only allowed with a new flag or another subcommand; every such hint here carries one
      const words = shellSplit(h.command);
      expect(words.some((w) => w.startsWith('--')) || ('sub' in h.outcome && parsed.path[1] !== h.outcome.sub), `${h.where}: ${h.command}`).toBe(true);
    }
  });

  it('is cut to three, one line each, with no colon in the reason and no text from outside', () => {
    for (const { name, outcome } of ALL_VARIANTS) {
      for (const { ctx } of CONTEXTS) {
        const hints = nextSteps(outcome, ctx);
        expect(hints.length, name).toBeLessThanOrEqual(MAX_HINTS);
        for (const hint of hints) {
          expect(hint.reason, name).not.toMatch(/[:\u0000-\u001f]/);
          expect(hintText(hint), name).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
          expect(hint.reason.length, name).toBeLessThanOrEqual(110);
        }
      }
    }
  });

  it('starts every command with the prefix of the context', async () => {
    for (const h of await everyHint()) expect(h.command.startsWith(`${h.ctx.prefix} `), `${h.where}: ${h.command}`).toBe(true);
  });
});
