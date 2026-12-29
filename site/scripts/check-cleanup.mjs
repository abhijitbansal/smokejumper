// The clean-up of docs/uninstall.md (T1, T2, T9, and the slash commands of 0.4.0). The rules, by what they protect:
//  - the saved sign-ins go first, and the .gitignore lines last;
//  - what git holds is looked at before anything is removed, and the CLI is used (`skills status`) before the package goes;
//  - a command file is removed by its own `rm` line, named in full: no glob, no folder, never a file of the user's own;
//  - no `rm -rf`, and no `git checkout -- .gitignore`.

/** The only files under .claude the clean-up may name: the six commands and the agent that `skills install` writes, and their markers. */
export const COMMAND_FILES = (names) => [...names.map((n) => `.claude/commands/smokejumper-${n}.md`), '.claude/commands/.smokejumper.json', '.claude/agents/smokejumper-reader.md', '.claude/agents/.smokejumper.json'];

const stepWith = (steps, test) => steps.findIndex((s) => s.lines.some((l) => test(l.text)));

/** Every `rm` or `rmdir` line of the steps, with the index of its step. */
function removals(steps) {
  return steps.flatMap((s, step) => s.lines.map((l) => ({ step, text: l.text })).filter((l) => /^rm(dir)?\s/.test(l.text)));
}

function checkOrder(steps, problems) {
  const signIns = steps.findIndex((s) => /delete the saved sign-ins/i.test(s.label));
  const checkGit = stepWith(steps, (t) => t.startsWith('git ls-files'));
  const status = stepWith(steps, (t) => t.startsWith('npx smokejumper skills status'));
  const dropPackage = stepWith(steps, (t) => /^(npm rm|pnpm remove|yarn remove) smokejumper/.test(t));
  const removeConfig = stepWith(steps, (t) => /^rm\b.*smokejumper\.config/.test(t));
  const removeFolders = stepWith(steps, (t) => /^rm\b.*\bsmokejumper\b(?!\.config)/.test(t) && !t.includes('rm .auth'));
  const gitignore = steps.findIndex((s) => /\.gitignore/.test(s.label));
  if (signIns < 0) problems.push('clean-up: no step "Delete the saved sign-ins"');
  if (signIns >= 0 && !steps[signIns].lines.some((l) => l.text.startsWith('rm .auth/'))) {
    problems.push('clean-up: the sign-in step has no command that deletes a named file under .auth/');
  }
  if (checkGit < 0) problems.push('clean-up: no step runs "git ls-files" to see what git already holds');
  if (status < 0) problems.push('clean-up: no step runs "skills status", which says which command files are still the ones skills install wrote');
  if (gitignore < 0) problems.push('clean-up: no step edits .gitignore');
  if (signIns >= 0 && removeConfig >= 0 && signIns > removeConfig) problems.push('clean-up: the saved sign-ins are deleted after the config that names their path');
  if (signIns >= 0 && gitignore >= 0 && signIns > gitignore) problems.push('clean-up: the saved sign-ins are deleted after the .gitignore line that hides them');
  if (gitignore >= 0 && gitignore !== steps.length - 1) problems.push('clean-up: the .gitignore step is not the last step');
  if (checkGit >= 0 && [removeConfig, removeFolders].some((i) => i >= 0 && i < checkGit)) {
    problems.push('clean-up: something is removed before "git ls-files" shows what git already holds');
  }
  if (status >= 0 && dropPackage >= 0 && status > dropPackage) problems.push('clean-up: "skills status" runs after the package is removed, so it cannot run');
  return { checkGit, status };
}

function checkRemovals(steps, names, problems, { checkGit, status }) {
  const allowed = new Set(COMMAND_FILES(names));
  for (const { step, text } of removals(steps)) {
    const [cmd, ...args] = text.split(/\s+/);
    const targets = args.filter((a) => !a.startsWith('-'));
    if (targets.some((t) => /[*?[\]{}]/.test(t) || ['.', '..', '/', '~', '.claude', '.claude/'].includes(t))) {
      problems.push(`clean-up: "${text}" names more than one file: give each path its own rm line, no glob`);
    }
    for (const t of targets.filter((x) => x.startsWith('.claude/'))) {
      const isFolder = cmd === 'rmdir' && ['.claude/commands', '.claude/agents'].includes(t);
      if (!allowed.has(t) && !isFolder) problems.push(`clean-up: "${text}" removes ${t}, which is not one of the files skills install wrote`);
      if (cmd === 'rm' && args.some((a) => /^-\w*r/.test(a))) problems.push(`clean-up: "${text}" removes a folder under .claude`);
      if (checkGit >= 0 && step <= checkGit) problems.push(`clean-up: "${text}" comes before git shows what it holds`);
      if (status >= 0 && step <= status) problems.push(`clean-up: "${text}" comes before "skills status" says whether the file is still the one smokejumper wrote`);
    }
  }
  const named = new Set(removals(steps).flatMap((r) => r.text.split(/\s+/).slice(1)));
  for (const f of allowed) if (!named.has(f)) problems.push(`clean-up: the file ${f} that skills install writes has no rm line`);
}

/** The problems of the clean-up (docs/uninstall.md, read by uninstall-doc.mjs), given the names of the six slash commands and the text of the whole page. */
export function checkCleanup(remove, names, wholePage) {
  const problems = [];
  const where = checkOrder(remove.steps, problems);
  checkRemovals(remove.steps, names, problems, where);
  if (/git checkout\s+--\s+\.gitignore/.test(wholePage)) problems.push('the page tells the reader to run "git checkout -- .gitignore"');
  if (/\brm\s+-\w*r\w*f|\brm\s+-\w*f\w*r/.test(wholePage)) problems.push('the page shows an "rm -rf" command: name each path with its own rm line');
  return problems;
}
