import type { Evidence, Report } from '@smokejumper/core';
import { escapeHtml as e, relativeHref } from './escape';
import { groupFindings, seenOn, type FindingGroup } from './groups';

const CSS = `
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;color:#1a1a1a;background:#fff;line-height:1.5}
header,main,footer{max-width:1100px;margin:0 auto;padding:16px}
header{border-bottom:2px solid #1a1a1a}
h1{margin:0 0 4px;font-size:1.6rem}h2{margin-top:32px;font-size:1.2rem}
.verdict{display:inline-block;padding:2px 10px;border:2px solid #1a1a1a;font-weight:700}
.verdict-fail{background:#fde8e8}.verdict-pass{background:#e6f4ea}.verdict-incomplete{background:#fff4d6}
table{border-collapse:collapse;width:100%;margin-top:8px}
caption{text-align:left;font-weight:600;padding:4px 0}
th,td{border:1px solid #767676;padding:6px 8px;text-align:left;vertical-align:top;font-size:.9rem}
th{background:#f0f0f0}
code{font-family:ui-monospace,Menlo,monospace;font-size:.85em;word-break:break-all}
a{color:#0b3d91}
dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px}dt{font-weight:600}dd{margin:0}
.muted{color:#4a4a4a}
`;

function verdict(report: Report): { label: string; cls: string } {
  switch (report.summary.exitCode) {
    case 1:
      return { label: 'FAIL', cls: 'fail' };
    case 2:
    case 3:
      return { label: 'INCOMPLETE', cls: 'incomplete' };
    default:
      return { label: 'PASS', cls: 'pass' };
  }
}

function evidenceLinks(ev: Evidence): string {
  const links: string[] = [];
  if (ev.screenshot) links.push(`<a href="${relativeHref(ev.screenshot)}">screenshot</a>`);
  if (ev.trace) links.push(`<a href="${relativeHref(ev.trace)}">trace</a>`);
  if (ev.requestLog) links.push(`<a href="${relativeHref(ev.requestLog)}">requests</a>`);
  if (ev.specFile) links.push(`<code>${e(ev.specFile)}${ev.specLine ? `:${e(ev.specLine)}` : ''}</code>`);
  return links.join(' · ') || '<span class="muted">none</span>';
}

function routeCell(g: FindingGroup): string {
  const seen = seenOn(g);
  if (seen === null) return `<code>${e(g.first.route)}</code>`;
  const items = g.members
    .map((m) => `<li><code>${e(m.route)}</code> <span class="muted">${e(m.viewports.join(', '))} px, id <code>${e(m.id)}</code></span></li>`)
    .join('');
  return `<details><summary>${e(seen)}</summary><ul>${items}</ul></details>`;
}

function findingRow(g: FindingGroup): string {
  const f = g.first;
  const target = f.selector
    ? `<code title="${e(f.selector)}">${e(f.selector)}</code>`
    : f.request
      ? `<code>${e(f.request.method)} ${e(f.request.url)}${f.request.status ? ` ${e(f.request.status)}` : ''}</code>`
      : '';
  const note = f.suppression ? `<br><span class="muted">suppressed: ${e(f.suppression.reason ?? f.suppression.pattern)}</span>` : '';
  return `<tr id="finding-${e(f.id)}"><td>${e(g.severity)}</td><td>${g.gating ? 'gates' : e(g.status)}</td><td>${e(f.source)}</td><td>${routeCell(g)}</td><td>${e(g.viewports.join(', '))}</td><td>${e(f.message)}${note}</td><td>${target}</td><td>${evidenceLinks(f.evidence)}</td><td><code>${e(f.id)}</code></td></tr>`;
}

function section(title: string, body: string): string {
  return `<section aria-labelledby="h-${e(title.toLowerCase().replace(/\W+/g, '-'))}"><h2 id="h-${e(title.toLowerCase().replace(/\W+/g, '-'))}">${e(title)}</h2>${body}</section>`;
}

export function renderHtml(report: Report): string {
  const v = verdict(report);
  const s = report.summary;
  const parts: string[] = [];

  parts.push(
    section(
      'Summary',
      `<dl><dt>Mode</dt><dd>${e(report.run.mode)}</dd><dt>Base URL</dt><dd><code>${e(report.run.baseURL)}</code></dd><dt>Started</dt><dd>${e(report.run.startedAt)}</dd><dt>Duration</dt><dd>${e(report.run.durationMs)} ms</dd><dt>Pages</dt><dd>${e(s.pages)}</dd><dt>Findings</dt><dd>${e(s.findings)} (${e(s.gating)} gating, ${e(s.new)} new, ${e(s.baseline)} baseline, ${e(s.suppressed)} suppressed)</dd><dt>Flows</dt><dd>${e(s.flows.passed)} passed, ${e(s.flows.healed)} healed, ${e(s.flows.failed)} failed, ${e(s.flows.skipped)} skipped</dd><dt>Model</dt><dd>${e(s.modelCalls)} calls, $${e(s.costUsd)}</dd><dt>Exit code</dt><dd>${e(s.exitCode)}</dd></dl>`,
    ),
  );

  const groups = groupFindings(report.findings);
  parts.push(
    section(
      'Findings',
      report.findings.length === 0
        ? '<p>No findings.</p>'
        : `<table><caption>${e(report.findings.length)} findings in ${e(groups.length)} ${groups.length === 1 ? 'row' : 'rows'}, gating first (a defect that repeats on several routes is one row; report.json lists every finding)</caption><thead><tr><th scope="col">Severity</th><th scope="col">Status</th><th scope="col">Check</th><th scope="col">Route</th><th scope="col">Viewports</th><th scope="col">Message</th><th scope="col">Element or request</th><th scope="col">Evidence</th><th scope="col">Id</th></tr></thead><tbody>${groups.map(findingRow).join('')}</tbody></table>`,
    ),
  );

  if (report.warnings.length > 0) {
    parts.push(section('Warnings', `<ul>${report.warnings.map((w) => `<li>${e(w)}</li>`).join('')}</ul>`));
  }

  if (report.flows.length > 0) {
    const rows = report.flows
      .map(
        (f) =>
          `<tr><td><code>${e(f.route)}</code></td><td>${e(f.flowId)}</td><td>${e(f.viewport)}</td><td>${e(f.status)}</td><td><ol>${f.steps.map((st) => `<li>${e(st.text)}: ${e(st.status)}${st.resolvedBy ? ` (${e(st.resolvedBy)})` : ''}${st.error ? ` ${e(st.error)}` : ''}</li>`).join('')}</ol>${f.expect ? `<p>Expect: ${e(f.expect.text)}: ${e(f.expect.status)}</p>` : ''}${f.error ? `<p>${e(f.error)}</p>` : ''}</td></tr>`,
      )
      .join('');
    parts.push(
      section('Flows', `<table><caption>Flow results</caption><thead><tr><th scope="col">Route</th><th scope="col">Flow</th><th scope="col">Viewport</th><th scope="col">Status</th><th scope="col">Steps</th></tr></thead><tbody>${rows}</tbody></table>`),
    );
  }

  if (report.judgments.length > 0) {
    const rows = report.judgments
      .map((j) => `<tr><td><code>${e(j.route)}</code></td><td>${e(j.invariant)}</td><td>${e(j.verdict)}</td><td>${e(j.reason)}</td></tr>`)
      .join('');
    parts.push(
      section('Judgments', `<p class="muted">Advisory only; never gating.</p><table><caption>Invariant judgments</caption><thead><tr><th scope="col">Route</th><th scope="col">Invariant</th><th scope="col">Verdict</th><th scope="col">Reason</th></tr></thead><tbody>${rows}</tbody></table>`),
    );
  }

  if (report.impact) {
    const i = report.impact;
    parts.push(
      section(
        'Impact',
        `<p>${i.escalated ? 'Escalated: all specs run.' : `${e(i.affected.length)} spec(s) affected.`}</p><ul>${Object.entries(i.reason)
          .map(([spec, files]) => `<li>${e(spec)}: ${files.map((f) => `<code>${e(f)}</code>`).join(', ')}</li>`)
          .join('')}</ul>${i.escalations.length ? `<ul>${i.escalations.map((x) => `<li>${e(x.rule)}: <code>${e(x.file)}</code> ${e(x.detail)}</li>`).join('')}</ul>` : ''}`,
      ),
    );
  }

  const pageRows = report.pages
    .map(
      (p) =>
        `<tr><td><code>${e(p.route)}</code></td><td>${e(p.viewport)}</td><td>${e(p.kind)}</td><td>${p.skipped ? `skipped (${e(p.skipped)})` : e(p.status ?? 'no response')}${p.incomplete && p.incomplete.length > 0 ? `<br><strong>incomplete: ${e(p.incomplete.join(', '))}</strong>` : ''}</td><td>${e(p.durationMs)} ms</td><td>${e(Object.entries(p.metrics).map(([k, val]) => `${k}=${val ?? 'n/a'}`).join(' '))}</td><td>${p.screenshot ? `<a href="${relativeHref(p.screenshot)}">screenshot</a>` : ''}</td></tr>`,
    )
    .join('');
  parts.push(
    section('Pages', `<table><caption>${e(report.pages.length)} page passes</caption><thead><tr><th scope="col">Route</th><th scope="col">Viewport</th><th scope="col">Kind</th><th scope="col">Status</th><th scope="col">Time</th><th scope="col">Metrics</th><th scope="col">Screenshot</th></tr></thead><tbody>${pageRows}</tbody></table>`),
  );

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>smokejumper report ${e(report.run.id)}: ${v.label}</title>
<style>${CSS}</style>
</head>
<body>
<header>
<h1>smokejumper report</h1>
<p>Run <code>${e(report.run.id)}</code> <span class="verdict verdict-${v.cls}">${v.label}</span></p>
</header>
<main>
${parts.join('\n')}
</main>
<footer><p class="muted">smokejumper ${e(report.tool.version)}, report schema ${e(report.schemaVersion)}.</p></footer>
</body>
</html>
`;
}
