#!/usr/bin/env bash
# Trigger a reviewed main revision in a dedicated checkout on a trusted Linux host.
set -euo pipefail
if (( $# != 1 )) || [[ ! $1 =~ ^[0-9a-f]{40}$ ]]; then
  echo 'usage: scripts/regression-main.sh <reviewed full commit ID on main>' >&2
  exit 2
fi
cd "$(dirname "$0")/../.."
exec 9>"$(git rev-parse --git-path regression.lock)"
flock -n 9 || { echo 'A regression run already owns this checkout.' >&2; exit 1; }
if [[ $(git branch --show-current) != main || -n $(git status --porcelain) ]]; then
  echo 'Use a clean dedicated checkout on main.' >&2
  exit 1
fi
git fetch --no-tags origin refs/heads/main
if ! git merge-base --is-ancestor "$1" FETCH_HEAD || ! git merge-base --is-ancestor HEAD "$1"; then
  echo 'Requested revision must be on origin/main and a fast-forward from this checkout.' >&2
  exit 1
fi
git merge --ff-only "$1"
test "$(git rev-parse HEAD)" = "$1"
unset REGRESSION_PREPARED
exec app/scripts/regression.sh full
