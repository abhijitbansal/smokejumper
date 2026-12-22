#!/usr/bin/env bash
# Usage: place.sh <shop|static-app|pnpm-app>, from the empty folder the case runs in.
# SMOKEJUMPER_CLI (default: the build of this checkout) is linked in as the installed CLI, so no case needs npm.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
cli="${SMOKEJUMPER_CLI:-$here/../../packages/cli}"
[ -z "$(ls -A)" ] || { echo "place.sh: $PWD is not empty; run it in a new folder" >&2; exit 1; }
cp -R "$here/$1/." .
git init -q -b main
git config user.name Demo
git config user.email demo@example.com
if [ "$1" = shop ]; then
  mkdir -p .smokejumper
  mv runs .smokejumper/runs
fi
if [ "$1" != pnpm-app ]; then
  mkdir -p node_modules/.bin
  ln -s "$cli" node_modules/smokejumper
  ln -s ../smokejumper/dist/cli.js node_modules/.bin/smokejumper
fi
[ "$1" = static-app ] && mv change.patch .git/change.patch
git add -A
git commit -q -m "The project as it was"
[ "$1" = static-app ] && git apply .git/change.patch
exit 0
