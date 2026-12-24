# Going public

What protects the repository, what the owner still has to do, and in which order. The owner makes the repository
public; an agent never changes its visibility.

## What is in force on `main` (set 2026-12-17)

Read it back with `gh api repos/abhijitbansal/smokejumper/branches/main/protection`.

| Setting | Value | Effect |
| --- | --- | --- |
| Pull request required | yes | Nobody pushes to `main` directly. |
| Approvals | 1, from a code owner | Another person's pull request waits for the owner. `.github/CODEOWNERS` names the owner for every file. |
| Stale approvals dismissed | yes | A push after the approval needs a new one. |
| Conversations resolved | required | |
| Linear history | required | Squash or rebase only. |
| Force pushes, deletion | blocked | |
| Admins included | no | The owner cannot approve their own pull request, so they merge it with `gh pr merge <n> --squash --admin`. |
| Required status checks | `verify` (the last job of `ci`) | A pull request merges only when every job that its changes need has passed on Linux: the unit tests always, and typecheck, build, browser tests and the fixture eval for a change of code ([CONTRIBUTING.md](../CONTRIBUTING.md#continuous-integration)). |

Three limits to know:

- `CODEOWNERS` is read from the base branch. It does nothing until the pull request that adds it is merged to `main`.
- Only the owner may hold the admin role: any other admin gets the same bypass.
- A pull request from a fork runs `ci` with a read-only token and no secrets. `real-targets` never runs on a pull request.

## Order

1. **CI green on the release pull request.** The `verify` job must pass on Linux, not only the gate on a Mac.
2. **Merge and publish in one sitting** ([releasing.md](releasing.md)): the skill on `main` pins the CLI version, so `main` must not sit unreleased.
3. **The check is required already.** `verify` passed on the release pull request on 2026-12-17 (run 50175151333) and is a required check on `main`.
4. **Last look before the flip.**
   - Secrets: `gitleaks git --log-opts="--all"` over every ref. On 2026-12-17 it reported 15 hits in 274 commits, all made-up values in test files and one checklist key. GitHub's own scanner may still flag the made-up Stripe, Slack and GitHub tokens in `packages/core/test/redact-pairs.test.ts`; mark those alerts as "used in tests".
   - Names: `.github/workflows/real-targets.yml` and `CONTRIBUTING.md` name the private repository `abhijitbansal/foundry`. The name becomes public; its content does not.
   - Old branches and closed pull requests become public with the repository.
5. **Make it public** (the owner, in Settings, or `gh repo edit abhijitbansal/smokejumper --visibility public --accept-visibility-change-consequences`).
6. **Turn on what only a public repository gets for free** (the owner; not run yet, so read each answer):
   - Secret scanning and push protection:
     `gh api -X PATCH repos/abhijitbansal/smokejumper -f "security_and_analysis[secret_scanning][status]=enabled" -f "security_and_analysis[secret_scanning_push_protection][status]=enabled"`.
   - Private vulnerability reporting, which [SECURITY.md](../SECURITY.md) relies on:
     `gh api -X PUT repos/abhijitbansal/smokejumper/private-vulnerability-reporting`.
   - Dependabot alerts: `gh api -X PUT repos/abhijitbansal/smokejumper/vulnerability-alerts`.
   - In Settings, Actions, General: keep "Require approval for first-time contributors" (or stricter) for fork pull requests.
7. **Make it findable.** Topics and the link:
   `gh repo edit abhijitbansal/smokejumper --homepage https://www.npmjs.com/package/smokejumper --add-topic qa --add-topic testing --add-topic playwright --add-topic ai-agents --add-topic claude-code --add-topic accessibility --add-topic web-performance --add-topic cli --add-topic e2e-testing`.
   Upload `site/public/captures/report-overview.png` (the 0.3.0 report; the 0.2 picture is `docs/launch/promo/assets/overview.png`) as the social preview image in Settings. The showcase site, `https://abhijitbansal.github.io/smokejumper/`, goes live with the 0.3.0 merge once Pages is switched on (Settings, Pages, source: GitHub Actions, [releasing.md](releasing.md)); it is another candidate for `--homepage`, the owner's choice.
8. **List the skill.** From an empty temporary folder, run `npx skills add abhijitbansal/smokejumper` once: the first install is what creates the skills.sh page. Read every provider's audit on that page, then remove the "planned" wording from [quickstart.md](quickstart.md#start-from-the-agent-skill) and [the docs index](README.md).
9. **Announce.** Drafts are in [launch/launch-posts.md](launch/launch-posts.md).

## Status (2026-12-18)

The owner asked an agent session to make the repository public, and it did, after the checks below. That one flip was the owner's decision; the rule above still stands.

- Step 4: gitleaks over 315 commits found 18 hits, all made-up values in test files and one checklist key. The `real-targets` run log is safe to make public: its `foundry` job was skipped because `FOUNDRY_REPO_TOKEN` is not set. Its one artifact comes from the public books.toscrape.com target.
- Step 5: the repository is public.
- Step 6: secret scanning, push protection, private vulnerability reporting and Dependabot alerts are on. Fork pull requests need approval for first-time contributors. GitHub raised 3 secret-scanning alerts on `redact-pairs.test.ts` (Stripe, Slack, Google); all 3 are resolved as "used in tests". Dependabot reports 4 moderate alerts, not triaged yet.
- Step 7: topics and homepage are set. The social preview image is not uploaded yet.
- Step 8: `npx skills add abhijitbansal/smokejumper --skill smokejumper` installed the skill into an empty project. On skills.sh, only Snyk had reported so far: Warn, MEDIUM. Its two findings are W011 (the review reads page text and screenshots of every crawled route, so user-generated content reaches the model) and W013 (`skills install` writes agent files in the project or home folder). Other providers had not reported yet.
- Step 9 (announce) is open.

## After the flip

- The README's picture and its `ci` badge load from public URLs, so they show only from this point on.
- Protect release tags if a tag is ever moved by mistake: a ruleset on `v*` and `smokejumper@*` that blocks deletion and update.
