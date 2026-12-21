#!/usr/bin/env bash
# Makes the project of this case in the current folder. See evals/README.md.
set -eu
bash "$(dirname "$0")/../files/place.sh" shop
# the runs in files/ hold no HTML (it would be megabytes); every real run has it, so draw it for the last run
SMOKEJUMPER_RUN_ID_HOST=0 node node_modules/smokejumper/dist/cli.js compare >/dev/null 2>&1
# and the copy for sharing, a picture and a trace, as a real run folder has them (stand-ins, no real content)
run=.smokejumper/runs/20261221-103725-4e22
cp "$run/report.html" "$run/smokejumper-20261221-103725-4e22.html"
mkdir -p "$run/screenshots" "$run/traces"
printf 'stand-in for a picture\n' > "$run/screenshots/checkout@375.png"
printf 'stand-in for a Playwright trace\n' > "$run/traces/checkout@375.zip"
