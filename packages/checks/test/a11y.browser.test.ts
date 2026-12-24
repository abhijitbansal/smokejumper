import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { a11y, consoleCheck } from '../src/index';
import { createEnv, summarize, type Env } from './helpers';

// built from parts, so no committed file holds a secret-shaped string
const TOKEN = 'gh' + 'p_' + 'a1B2'.repeat(9);
// over 300 characters, so axe shortens each attribute value of the element's HTML to 20 characters
const BIG_INPUT = `<input data-key="${TOKEN}" id="q" class="${'c'.repeat(300)}">`;
const page = (body: string): string => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>Page</h1>${body}</main></body></html>`;

/** A faint text for each thing that paints it in another colour than its styles give. The last two are the controls. */
const PAINTED = `<style>
@keyframes tint { from { color: #aaaaaa } to { color: #999999 } }
@keyframes nudge { from { transform: translateX(0) } to { transform: translateX(2px) } }
p { color: #aaaaaa; background: #ffffff }
</style>
<p id="filtered" style="filter: brightness(1.1)">Filtered text</p>
<div style="filter: saturate(.5)"><p id="in-filtered">Text in a filtered box</p></div>
<p id="blended" style="mix-blend-mode: multiply">Blended text</p>
<p id="backdrop" style="backdrop-filter: blur(1px)">Text over a backdrop filter</p>
<p id="clipped" style="-webkit-background-clip: text; background-clip: text">Clipped text</p>
<p id="animated" style="animation: tint 60s infinite">Animated text</p>
<div style="animation: tint 60s infinite; color: #aaaaaa"><p id="in-animated" style="color: inherit">Text in an animated box</p></div>
<p id="moved" style="animation: nudge 60s infinite">Moving text</p>
<p id="plain">Plain text</p>`;

/** A page that answers the check with a word of its own where the check names an opacity. */
const HOSTILE_PUSH = `<script>
const push = Array.prototype.push;
Array.prototype.push = function (...items) { return push.apply(this, items.map((item) => (item === 'opacity' ? '<img src=x>' : item))); };
const add = Set.prototype.add;
Set.prototype.add = function (item) { return add.call(this, item === 'opacity' ? '<img src=x>' : item); };
</script><p id="faded" style="color: #000000; opacity: .4">Faded text</p>`;

/** A page whose styles throw when the check asks for the fill colour. */
const HOSTILE_STYLE = `<script>
const real = window.getComputedStyle;
window.getComputedStyle = (element, pseudo) => new Proxy(real(element, pseudo), {
  get(style, key) {
    if (key === 'webkitTextFillColor') throw new Error('no');
    const value = Reflect.get(style, key, style);
    return typeof value === 'function' ? value.bind(style) : value;
  },
});
</script><p id="faint" style="color: #b0b0b0">Faint text</p>`;

describe('a11y check', () => {
  let env: Env;
  beforeAll(async () => {
    env = await createEnv({
      routes: {
        '/pixel.svg': respond.text(200, '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>', 'image/svg+xml'),
        // an unlabelled input whose opening tag holds the token across its 200th character
        '/a11y/trigger-long-attribute.html': respond.html(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>Page</h1><input id="q" data-note="${'x '.repeat(80)}${TOKEN}"></main></body></html>`,
        ),
        '/a11y/trigger-big-element.html': respond.html(page(BIG_INPUT)),
        '/a11y/trigger-painted-contrast.html': respond.html(page(PAINTED)),
        '/a11y/trigger-contrast-hostile-push.html': respond.html(page(HOSTILE_PUSH)),
        '/a11y/trigger-contrast-hostile-style.html': respond.html(page(HOSTILE_STYLE)),
        // inside a shadow root no selector reaches the element, so only what axe wrote is there to show
        '/a11y/trigger-big-element-in-shadow.html': respond.html(
          page(`<div id="host"></div><script>document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = '<input data-key="' + '${'gh'}' + '${TOKEN.slice(2)}' + '" class="${'c'.repeat(300)}">';</script>`),
        ),
      },
    });
  });
  afterAll(() => env.close());

  // the tests of this file run with the gate on (`checks.a11y.gate: true`), except where one says the default
  const run = (path: string, extra: Partial<Parameters<Env['run']>[0]> = {}) =>
    env.run({ path: `/a11y/${path}`, checks: [a11y], a11y: { gate: true }, ...extra });

  it.each([
    ['with no setting', undefined],
    ['with gate: false', { gate: false }],
  ])('by default a critical and a serious violation keep their severity and do not gate: %s', async (_name, setting) => {
    const critical = await run('trigger-unlabelled-input.html', { a11y: setting });
    expect(critical.findings.map((f) => [f.target, f.severity, f.gating])).toEqual([['label #email', 'critical', false]]);
    const serious = await run('trigger-contrast.html', { a11y: setting });
    expect(serious.findings.find((f) => f.target.startsWith('color-contrast'))).toMatchObject({ severity: 'high', gating: false });
  });

  it('leaves out focus guards: empty, hidden from readers, focusable and at most 1 px', async () => {
    const r = await run('clean-focus-guards.html');
    expect(summarize(r)).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  it('flags a hidden box that holds a link, and a hidden focusable one that can be seen', async () => {
    const r = await run('trigger-hidden-focusable.html');
    expect(r.findings.filter((f) => f.details?.['ruleId'] === 'aria-hidden-focus').map((f) => f.selector)).toEqual(['#drawer', '#box']);
  });

  it('flags an unlabelled input as critical and gating, with a selector', async () => {
    const r = await run('trigger-unlabelled-input.html');
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({
      checkId: 'a11y',
      severity: 'critical',
      gating: true,
      target: 'label #email',
      selector: '#email',
      details: { ruleId: 'label', impact: 'critical' },
    });
    expect(r.findings[0]!.message).toContain('label');
    // D311: the rule's help sentence is data too, beside its helpUrl
    expect(r.findings[0]!.details?.help).toBe('Form elements must have labels');
    expect(r.findings[0]!.details?.helpUrl).toEqual(expect.stringContaining('deque'));
  });

  // the element's HTML is cut at 200 characters: a secret across the cut is masked before it is cut
  it('prints no part of a secret that the cut of the element HTML would split', async () => {
    const r = await run('trigger-long-attribute.html');
    expect(r.findings).toHaveLength(1);
    const html = String(r.findings[0]!.details?.html);
    expect(html).toContain('data-note="');
    expect(html).not.toContain(TOKEN.slice(0, 5));
  });

  it.each([
    ['of the element', 'trigger-big-element.html', 'data-key="ghp_…REDACTED"'],
    ['that axe wrote, inside a shadow root', 'trigger-big-element-in-shadow.html', 'data-key="ghp_…REDACTED..."'],
  ])('prints no part of a token in the HTML %s, where axe cuts long attribute values', async (_name, path, shown) => {
    const r = await run(path);
    const labels = r.findings.filter((f) => f.details?.ruleId === 'label');
    expect(labels).toHaveLength(1);
    const html = String(labels[0]!.details?.html);
    expect(html).toContain(shown);
    expect(html).not.toContain(TOKEN.slice(4, 9));
    expect(r.warnings).toEqual([]);
  });

  it('flags an image without alt as critical', async () => {
    const r = await run('trigger-img-no-alt.html');
    const f = r.findings.find((x) => x.target.startsWith('image-alt'));
    expect(f).toMatchObject({ severity: 'critical', gating: true, selector: '#hero' });
  });

  it('flags low contrast as high (serious) and gating', async () => {
    const r = await run('trigger-contrast.html');
    const f = r.findings.find((x) => x.target.startsWith('color-contrast'));
    expect(f).toMatchObject({ severity: 'high', gating: true, selector: '#faint' });
  });

  it('gives a contrast finding its ratio, the ratio needed and both colours, and says them in the message', async () => {
    const r = await run('trigger-contrast.html');
    const f = r.findings.find((x) => x.target.startsWith('color-contrast'));
    expect(f?.details?.contrast).toEqual({ ratio: 2.16, needed: 4.5, fg: '#b0b0b0', bg: '#ffffff', dimmedBy: [] });
    expect(f?.message).toMatch(/ \(color-contrast\) at #faint \(2\.16:1, needs 4\.5:1\)$/);
  });

  // axe reads the colour after opacity and fill colour, so a report must know of them before it names a colour to set
  it('records what paints text in another colour than its `color`, and records nothing for an element it cannot read', async () => {
    const r = await run('trigger-faded-contrast.html');
    const dimmed = r.findings.filter((f) => f.details?.ruleId === 'color-contrast').map((f) => [f.selector, (f.details?.contrast as { dimmedBy?: string[] }).dimmedBy]);
    expect(dimmed.filter(([selector]) => !String(selector).includes(' '))).toEqual([['#own', ['opacity']], ['#parent', ['opacity']], ['#fill', ['fill']]]);
    const inShadow = dimmed.filter(([selector]) => String(selector).includes(' '));
    expect(inShadow).toHaveLength(1);
    expect(inShadow[0]![1]).toBeUndefined();
  });

  /** What the contrast findings of a page record as painting them, by selector. */
  const paintsAt = async (path: string): Promise<Record<string, unknown>> => {
    const r = await run(path);
    const found = r.findings.filter((f) => f.details?.ruleId === 'color-contrast');
    return Object.fromEntries(found.map((f) => [f.selector, (f.details?.contrast as { dimmedBy?: unknown }).dimmedBy]));
  };

  // each of these paints a text in another colour than its styles give, so no shade of `color` can be promised to show
  it('records a filter, a blend mode, a backdrop filter, a clipped background and a colour animation, on the element or around it', async () => {
    expect(await paintsAt('trigger-painted-contrast.html')).toEqual({
      '#filtered': ['filter'],
      '#in-filtered': ['filter'],
      '#blended': ['blend'],
      '#backdrop': ['backdrop'],
      '#clipped': ['clip'],
      '#animated': ['animation'],
      '#in-animated': ['animation'],
      // control: an animation that moves the box changes no colour
      '#moved': [],
      '#plain': [],
    });
  });

  // the page's own built-ins answer the check, and a page can change them
  it('records only words of its own list, whatever the page answers', async () => {
    expect(await paintsAt('trigger-contrast-hostile-push.html')).toEqual({ '#faded': undefined });
  });

  it('keeps its findings when the page throws while the check reads what paints a text', async () => {
    const r = await run('trigger-contrast-hostile-style.html');
    expect(r.warnings).toEqual([]);
    expect(await paintsAt('trigger-contrast-hostile-style.html')).toEqual({ '#faint': undefined });
  });

  // `scrollable-region-focusable` is serious to axe: it reads `low` and still fails a run that gates accessibility (D430)
  it.each([
    ['with the gate on', { gate: true }, true],
    ['with the gate off', { gate: false }, false],
  ])('reports the landmark, region and scrollable-region rules as low and gates by the impact axe gives: %s', async (_name, setting, serious) => {
    const r = await run('trigger-advisory.html', { a11y: setting });
    const seen = r.findings.map((f) => [f.details?.ruleId, f.severity, f.gating] as const).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    expect([...new Map(seen.map((row) => [row[0], row])).values()]).toEqual([
      ['landmark-unique', 'low', false],
      ['region', 'low', false],
      ['scrollable-region-focusable', 'low', serious],
    ]);
    expect(r.warnings).toEqual([]);
  });

  it('reports moderate and minor rules without gating', async () => {
    const r = await run('trigger-moderate.html');
    expect(r.findings.length).toBeGreaterThan(0);
    for (const f of r.findings) {
      expect(['medium', 'low'], f.target).toContain(f.severity);
      expect(f.gating, f.target).toBe(false);
    }
    expect(r.findings.some((f) => f.target.startsWith('region'))).toBe(true);
  });

  // The cap of 10 nodes per rule moved to buildReport (D174): the check cannot know which nodes the baseline holds,
  // so a node beyond the 10th would be dropped before the baseline could say it is new (final review A3, A10).
  it('emits every node of a rule, with no cap and no omittedNodes (the report caps what is baseline or suppressed)', async () => {
    const r = await run('trigger-many-inputs.html');
    const labels = r.findings.filter((f) => f.details?.ruleId === 'label');
    expect(labels).toHaveLength(12);
    expect(new Set(labels.map((f) => f.target)).size).toBe(12);
    expect(labels.some((f) => 'omittedNodes' in (f.details ?? {}))).toBe(false);
  });

  describe('every node is emitted, suppressed or not', () => {
    const ignoreLegacy = { a11y: { ignore: [{ pattern: 'label .legacy' }] } };

    it('an 11th unsuppressed node gates when 10 earlier nodes are suppressed', async () => {
      const r = await run('trigger-suppressed-before-live.html', { checksConfig: ignoreLegacy });
      const labels = r.findings.filter((f) => f.details?.ruleId === 'label');
      expect(labels).toHaveLength(11);
      expect(labels.filter((f) => f.gating).map((f) => f.target)).toEqual(['label #late']);
      expect(labels.filter((f) => f.suppressedBy?.pattern === 'label .legacy')).toHaveLength(10);
      expect(labels.some((f) => 'omittedNodes' in (f.details ?? {}))).toBe(false);
      expect(r.warnings).toEqual([]);
    });

    it('raises nothing that gates on a page whose only violations are 10 suppressed nodes (positive control: they are still reported as suppressed)', async () => {
      const r = await run('clean-suppressed-only.html', { checksConfig: ignoreLegacy });
      const labels = r.findings.filter((f) => f.details?.ruleId === 'label');
      expect(labels.map((f) => [f.target, f.gating, f.suppressedBy?.pattern])).toEqual(
        [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n): [string, boolean, string] => [`label #l${n}`, false, 'label .legacy']),
      );
      expect(labels.some((f) => 'omittedNodes' in (f.details ?? {}))).toBe(false);
      expect(r.findings.filter((f) => f.gating).map((f) => f.target)).toEqual([]);
      expect(r.warnings).toEqual([]);
    });
  });

  describe('the scan causes no request of its own', () => {
    // a second loopback origin: its stylesheet is unreadable to the page, so a scan that preloads the CSSOM would fetch it again
    let styles: TestServer;
    let site: TestServer;
    beforeAll(async () => {
      styles = await startServer({ routes: { '/site.css': respond.text(200, 'h1 { color: #000; }', 'text/css; charset=utf-8') } });
      // five seconds of silence: 8 kHz, 8 bit, mono
      const samples = 8000 * 5;
      const wav = Buffer.alloc(44 + samples, 128);
      wav.write('RIFF', 0);
      wav.writeUInt32LE(36 + samples, 4);
      wav.write('WAVEfmt ', 8);
      wav.writeUInt32LE(16, 16);
      wav.writeUInt16LE(1, 20);
      wav.writeUInt16LE(1, 22);
      wav.writeUInt32LE(8000, 24);
      wav.writeUInt32LE(8000, 28);
      wav.writeUInt16LE(1, 32);
      wav.writeUInt16LE(8, 34);
      wav.write('data', 36);
      wav.writeUInt32LE(samples, 40);
      site = await startServer({
        routes: {
          '/locked.html': (_req, res) => {
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "connect-src 'self'" });
            res.end(page('').replace('<title>t</title>', `<title>t</title><link rel="stylesheet" href="${styles.url}/site.css">`));
          },
          '/tone.wav': (_req, res) => {
            res.writeHead(200, { 'content-type': 'audio/wav' });
            res.end(wav);
          },
          '/audio.html': respond.html(page('<audio src="/tone.wav" autoplay></audio><img id="hero" src="/pixel.svg">')),
          '/pixel.svg': respond.text(200, '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>', 'image/svg+xml'),
        },
      });
    });
    afterAll(async () => {
      await site.close();
      await styles.close();
    });

    it('asks for a stylesheet of another origin once, and writes nothing to the console, under connect-src self', async () => {
      const r = await env.run({ path: '/locked.html', checks: [consoleCheck, a11y], server: site });
      expect(summarize(r)).toEqual([]);
      expect(r.warnings).toEqual([]);
      expect(styles.requests.map((q) => q.url)).toEqual(['/site.css']);
    });

    // axe marks `no-autoplay-audio` for a person to review, so it is never a violation; the page's other fault shows the scan ran
    it('reports the same on a page with autoplaying audio over 3 s, whose metadata axe still preloads', async () => {
      const r = await env.run({ path: '/audio.html', checks: [a11y], server: site });
      expect(r.findings.map((f) => f.target)).toEqual(['image-alt #hero']);
      expect(r.warnings).toEqual([]);
    });
  });

  it('raises nothing on a clean form', async () => {
    const r = await run('clean-form.html');
    expect(summarize(r)).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  it('marks findings suppressed by rule id, or by rule id plus selector', async () => {
    const byRule = await run('trigger-unlabelled-input.html', { checksConfig: { a11y: { ignore: [{ pattern: 'label' }] } } });
    expect(byRule.findings[0]).toMatchObject({ gating: false, suppressedBy: { pattern: 'label' } });
    const bySelector = await run('trigger-unlabelled-input.html', { checksConfig: { a11y: { ignore: [{ pattern: 'label form' }] } } });
    expect(bySelector.findings[0]).toMatchObject({ gating: false, suppressedBy: { pattern: 'label form' } });
    const other = await run('trigger-unlabelled-input.html', { checksConfig: { a11y: { ignore: [{ pattern: 'label #other' }] } } });
    expect(other.findings[0]).toMatchObject({ gating: true });
  });
});
