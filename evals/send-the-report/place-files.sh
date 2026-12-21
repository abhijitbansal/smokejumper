#!/usr/bin/env bash
# Makes the project of this case in the current folder. See evals/README.md.
set -eu
bash "$(dirname "$0")/../files/place.sh" shop
# the runs in files/ hold no HTML (it would be megabytes); every real run has it, so draw it for the last run
SMOKEJUMPER_RUN_ID_HOST=0 node node_modules/smokejumper/dist/cli.js compare >/dev/null 2>&1
