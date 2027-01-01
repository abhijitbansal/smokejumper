---
"smokejumper": minor
---

An app with a login is checked signed in by `smokejumper ci`, with the login in GitHub secrets.

- **Changed: a run that used a sign-in of the config is not uploaded by the GitHub Action,** unless the repository is private or the new input `upload-signed-in` is `'true'`. Its screenshots show the account, and other GitHub users can download the artifact of a public repository. The page of the job and the comment are written all the same.
- **New: `auth.<name>.env` names the variables that a sign-in script reads.** Their values are masked in the report, the saved page text, the logs and the comment. One that is not set ends the command with exit 2 and its name, before the browser starts. Before, the script waited for half a minute and the run ended with "unexpected failure".
- **New: a pull request without secrets (a fork, Dependabot) gets its public pages checked.** What needs the sign-in is left out, and the report says so. This needs the `env` line in the config.
- **New: `init --ci` writes every `ci` setting with its default,** the inputs of the Action that the config does not know, and the lines that pass the login to the Action. For a config that has no `ci` block it prints the whole block to add.
- **New in the docs and the skill:** how to set up CI for an app with a login, and on which runners the Action was tested.
- **Changed: a sign-in script that fails is named,** with the first line of its error and the page where the browser stood. A crawl that is sent to the login page says which `crawl.auth` to set.
- **Changed: with `ci.test: both` a run is no longer compared with the other run of its job,** and a `cache.dir` that holds the runs or a saved sign-in ends a job on GitHub with exit 2.
- **Fixed: a runner without the system libraries of Chromium is told how to install them.** Before, it was told to install the browser, which was there.
