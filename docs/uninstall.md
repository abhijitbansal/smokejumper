# Remove smokejumper

Do the steps in this order: the saved sign-ins first, the `.gitignore` lines last. No step removes a folder or a file you may have had before smokejumper: step 2 shows what your repository holds and what `skills install` wrote, and steps 3 and 5 name each path and what it holds. The CLI is still installed until step 4, so use it before then.

## 1. Delete the saved sign-ins

If you ran `auth from-chrome` or `auth login`, a live session sits in the file named by `storageState` of each entry of `auth` in `smokejumper.config.yaml`, by default `.auth/<name>.json`. Delete each of those files, and any `.tmp` file beside it (a killed copy can leave `user.json.<id>.tmp`). Look in the folder first: other tools, such as Playwright setups, use `.auth/` too. Turn remote debugging off again in Chrome after the copy.

```sh
ls .auth
rm .auth/user.json
```

Replace `user` with each sign-in name you saved, and with the path from `storageState` if you changed it.

## 2. Check what git and the disk hold

```sh
git ls-files smokejumper .smokejumper smokejumper.config.yaml .claude/commands .claude/agents
ls smokejumper
ls .smokejumper
npx smokejumper skills status
```

If the first command prints anything, your team committed those files: leave them in place, and steps 3 and 5 say what to do instead. A file it prints under `.claude/commands` or `.claude/agents` that is not `smokejumper-<name>.md` or `.smokejumper.json` is yours. `ls smokejumper` shows the specs folder: copy any spec you want to keep first. `skills status` is the last use of the CLI: it counts the slash commands that are `current` or `missing` and names each one that is `modified`. Git cannot bring back a file that was never committed or is ignored.

## 3. Remove the slash commands and the reader agent

Only if you ran `skills install`: `npx skills add` writes no commands. `skills status` counts the commands that are `current` and does not name them, so run every line below except the one for a command or an agent it names as `modified`, which holds your edit, and any path that git printed in step 2. A line for a `missing` file only says that it is not there.

```sh
rm .claude/commands/smokejumper-setup.md
rm .claude/commands/smokejumper-qa.md
rm .claude/commands/smokejumper-crawl.md
rm .claude/commands/smokejumper-ai-review.md
rm .claude/commands/smokejumper-compare.md
rm .claude/commands/smokejumper-specs.md
rm .claude/commands/.smokejumper.json
rmdir .claude/commands
rm .claude/agents/smokejumper-reader.md
rm .claude/agents/.smokejumper.json
rmdir .claude/agents
```

Each line names one file. None matches a name of your own. `.smokejumper.json` is the marker that `skills install` keeps there. `rmdir` removes the folder only when it is empty: it fails, and that is the right result, when you have commands or agents of your own in it.

## 4. Remove the skill and the package

```sh
npx skills remove -a claude-code -y --skill smokejumper
npm rm smokejumper
```

The first removes the skill and empties its entry in `skills-lock.json`; the file stays, so delete it if you had none before. If you used the fallback or ran `skills install`, `.agents/skills/smokejumper` is there too: delete it, and delete `.claude/skills/smokejumper` if the first command left it. With pnpm or Yarn, use `pnpm remove smokejumper` or `yarn remove smokejumper`.

## 5. Remove what Smokejumper made

Skip a line when git printed that path, or anything under it, in step 2, or when it was there before smokejumper. If git printed anything under `.smokejumper/`, run `rm -r .smokejumper/runs` in place of the first line: the runs hold your session cookie. If you set `runsDir` in the config, they are in that folder. `smokejumper/` may hold specs you wrote.

```sh
rm -r .smokejumper
rm smokejumper.config.yaml
rm -r smokejumper
```

`.smokejumper/` holds the runs: reports, screenshots, page text and traces, and the traces hold the session cookie. `smokejumper.config.yaml` is the config. `smokejumper/` holds `init`’s `specs.yaml`, its sign-in script, and every spec you or the agent added.

## 6. Edit .gitignore last, by hand

Do this only when `.smokejumper/runs/` is gone and `.auth/` holds no saved sign-in: the lines below keep session cookies out of git. Open `.gitignore` and delete the block `init` added, or the line you added yourself: `# smokejumper`, `**/.smokejumper/runs/` and `.auth/`. Keep a line that was there before smokejumper. If `init` created the file and it holds nothing else, delete the file. Edit it by hand: restoring it with git also drops your other unsaved edits, fails when `init` created the file, and does nothing once the change is committed.

## What stays

Chromium stays in Playwright’s shared cache, and other projects may use it: leave it unless you know none does. Run logs sit in `~/.smokejumper/logs`. They hold no cookies or headers, and their names carry your user name. Delete that folder too if you like.
