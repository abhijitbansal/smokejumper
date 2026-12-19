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
| Required status checks | `verify` (the `ci` job) | A pull request merges only when typecheck, tests, build and the fixture eval pass on Linux. |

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
   Upload `docs/launch/promo/assets/overview.png` as the social preview image in Settings.
8. **List the skill.** From an empty temporary folder, run `npx skills add abhijitbansal/smokejumper` once: the first install is what creates the skills.sh page. Read every provider's audit on that page, then remove the "planned" wording from [quickstart.md](quickstart.md#start-from-the-agent-skill) and [the docs index](README.md).
9. **Announce.** Drafts are in [launch/launch-posts.md](launch/launch-posts.md).

## Status (2026-12-18)

Steps 4 to 8 are done. A gitleaks run over 315 commits found 18 hits: all are made-up values in test files and one checklist key. The repository is public. Secret scanning, push protection, private vulnerability reporting and Dependabot alerts are on. The topics and the homepage are set. `npx skills add abhijitbansal/smokejumper --skill smokejumper` installed the skill into an empty project. The skills.sh audits for the first install were still pending: read them on the skill's skills.sh page. Still open: the social preview image (step 7) and the announcement (step 9).

## After the flip

- The README's picture and its `ci` badge load from public URLs, so they show only from this point on.
- Protect release tags if a tag is ever moved by mistake: a ruleset on `v*` and `smokejumper@*` that blocks deletion and update.
