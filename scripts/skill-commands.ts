// Renders skills/smokejumper/references/commands.md from the CLI's own --help text.
// Pure on purpose: scripts run under plain node, which cannot import packages/cli/src (its imports have no extension),
// so the writer (gen-skill-commands.ts) asks the built CLI for the help text and this file only formats it (D242).

export interface CommandHelp {
  path: string;
  help: string;
}

/** One line of advice per leaf command path ('run', 'skills install'), in the order of the file. A new command needs a line here. */
export const SKILL_COMMAND_GUIDANCE: Readonly<Record<string, string>> = {
  init: 'Once per project, from the app folder: writes the config and overwrites no file; `--ci` adds a workflow and the `ci` block ([ci.md](ci.md)). Below a project with a config it writes nothing (`--cwd .` does). `--print-config` prints it only.',
  'auth from-chrome':
    "Copies the user's Chrome sign-in to an auth state file; Chrome shows an Allow dialog. Only on the user's yes (a credential), also for `--origin` (a host the CLI names), `--default-port` and `--endpoint` (no dialog may show).",
  'auth login':
    'Opens a browser window for the user to sign in by hand and saves the state when they close it. For sites that refuse copied cookies. Needs a display: it exits 2 in CI.',
  crawl:
    "For a page with no spec. `--dev-server`: dev server. Another origin than `baseURL`: anonymous, by its robots.txt; `--ignore-robots` only on the user's yes. `--auth <name>`: ask first (Signed-in crawl, in [SKILL.md](../SKILL.md)).",
  impact: 'Run it first on a change: no browser, and with `--json` it prints the affected spec ids and the routes that have no spec.',
  routes:
    'Lists every route the CLI can find and the spec that covers each; no browser unless `--crawl`. When `adapterCoverage` is `none`, read the router source and pass the routes to `plan --pack --routes-file`.',
  run: 'The main check. `--changed --base <ref>` for a change, `--spec <id>` for one spec, `--tag <tag>` for tagged specs. No `--json`: read `report.json` in the run directory. `SMOKEJUMPER_RUN_ID_HOST=0` drops the user name from the run id.',
  ci: 'A whole CI job from the `ci` block of the config: starts the app, runs the specs or a crawl, stops the app. `--print` shows the settings and does nothing else; without it the start command of the config runs, so read it first.',
  baseline: "Only when the user asks: it records today's findings as known, so later runs fail only on new ones.",
  ignore:
    "Only when the user asks: `smokejumper ignore <id> --reason <why>` keeps a finding from failing runs (`--everywhere <id>`: on every page). Ids are `findings[].id`. `--list` shows them, `--undo <id>` takes one back.",
  report: 'Opens `report.html` for the user; `--print` prints its path only. `--zip` writes one zip to send, without traces: only when the user asks. Never run `--live`: it serves until Ctrl-C. Tell the user the command.',
  runs: 'Lists the runs on disk, newest first; `--json` is for you. A run filed under a run name is `<name>` (its latest) or `<name>/<run id>` to `report` and `review`.',
  'logs list':
    "Lists the run logs in the user's home folder, newest first; `--json` is for you. A log is written by `run`, `crawl`, `baseline`, `plan`, `review`, `analyze` and `auth`.",
  'logs show':
    'Shows the passes of one run with their times: `--slowest <n>` for the slow pages, `--route <glob>` for one route. It reads a log; the findings are in `report.json`.',
  review:
    'No browser or model call: writes a pack and prints the cost of each level; show that and ask first (levels.md). `--level economy`; `--skip-unchanged`; `--judge-only`: invariants; `--ingest <file>` (`--check`: test); `--not-run <reason>`.',
  analyze:
    'No browser or model call: it computes network and performance statistics for a run, compared with the previous run. `--print` lists the flags; without it, it also writes a pack for your own model, and `--ingest <file>` attaches your answer.',
  compare:
    'No browser, model call or gate: it compares a run with an earlier one (findings new, fixed or still there, pages slower or faster) and redraws the report. `--with <run>` picks any past run and the choice is kept.',
  history:
    "Lists the runs of the latest run's group over time (`--limit <n>`, at most 200); `--route <route>` shows LCP, CLS, INP and transfer per screen size. It reads files only and never gates.",
  plan: 'Drafts specs for routes with none. No model API key: `--pack <routes...>` or `--pack --routes-file <file>`, draft from the pack, then `--ingest <answer>`. `--refresh [routes...]` packs existing specs the same way; `--tag <tag>` picks specs.',
  'spec proposals':
    'Lists the spec edits a review proposed (an approved spec, a field the user wrote, a flow change) as now and proposed. It writes nothing. Show every one to the user.',
  'spec accept':
    'Applies one proposal, only after the user said yes to what `spec proposals` showed; pass the digest from its `accept:` line as `--proposal`. A spec that changed since is refused, and `status` never changes.',
  comment:
    'For CI: creates or updates the pull request comment from a `report.json`, and needs `GITHUB_TOKEN`. Run it only when the user asks.',
  'skills install':
    'Only this project\'s `.claude/skills`, `.agents/skills`, `.claude/commands`, `.claude/agents` (`--dry-run`); no system setting, service or shell profile. Never add `--global` (home directory) or `--force` (replaces edits): the user runs those.',
  'skills status': 'Says whether the installed copy of this skill, its commands and its reader agent is current, outdated, modified or missing. Run it after the package is upgraded.',
};

const FENCE = '```';

/** The anchor Markdown viewers give a heading: lowercase, spaces to hyphens, other signs dropped. */
const anchor = (heading: string): string => heading.toLowerCase().replace(/[^a-z0-9 -]/g, '').replace(/ /g, '-');

/**
 * The text of references/commands.md. `helps` holds the program (path '') and every command; a group (a path that
 * prefixes another) gets no section. Throws an Error that names every leaf with no guidance line and every guidance
 * key that is no leaf.
 */
export function renderSkillCommands(helps: readonly CommandHelp[], guidance: Readonly<Record<string, string>> = SKILL_COMMAND_GUIDANCE): string {
  const program = helps.find((h) => h.path === '');
  if (program === undefined) throw new Error("no help for the program (path '')");
  const commands = helps.filter((h) => h.path !== '');
  const leaves = commands.filter((h) => !commands.some((other) => other.path.startsWith(`${h.path} `)));

  const missing = leaves.filter((h) => !Object.hasOwn(guidance, h.path)).map((h) => h.path);
  const unknown = Object.keys(guidance).filter((key) => !leaves.some((h) => h.path === key));
  const problems = [
    ...(missing.length > 0 ? [`no guidance line for: ${missing.join(', ')}`] : []),
    ...(unknown.length > 0 ? [`guidance for unknown command: ${unknown.join(', ')}`] : []),
  ];
  if (problems.length > 0) throw new Error(`${problems.join('; ')} (scripts/skill-commands.ts SKILL_COMMAND_GUIDANCE)`);

  const block = (help: string): string => `${FENCE}text\n${help.trimEnd()}\n${FENCE}`;
  const sections = leaves.map((h) => `## ${h.path}\n\n${guidance[h.path]}\n\n${block(h.help)}`);
  // the file is long, so it opens with its sections: a reader of the first lines sees every command there is
  const contents = ['Global options', ...leaves.map((h) => h.path)].map((heading) => `- [${heading}](#${anchor(heading)})`).join('\n');
  return [
    '# Smokejumper commands',
    "<!-- Generated from the CLI's own --help by scripts/gen-skill-commands.ts. Do not edit by hand. -->",
    'Run every command as `npx --no-install smokejumper <command>`, from the project (the folder of its config or one below it). A flag that is not listed here does not exist: the CLI exits 2 and lists the accepted ones.',
    `## Contents\n\n${contents}`,
    `## Global options\n\n${block(program.help)}`,
    ...sections,
  ].join('\n\n') + '\n';
}
