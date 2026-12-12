#!/usr/bin/env bash
# The relayer's build for the browser specs, in e2e.yml only (push to main, schedule, by hand; pull requests don't
# start that workflow). The relayer's source is in a private repository: a shallow clone of its main with the read-only
# deploy key in RELAYER_REPO_KEY; its `winterlock` submodule (this public repository, for the shared code: the app's
# Safe code and gas table, the exposure check's known contracts) at the commit it pins, as the relayer is released;
# then `npm ci` and its bundle (`vite build`, the second half of its `npm run build`). The first half, `tsc --noEmit`,
# also checks the relayer's tests, which import the app's WebAssembly at the pinned commit, not built here; the
# relayer's own workflow runs it. Sets RELAYER_BUILD for the later steps.
#
# Prints neither the key's path nor the remote, even with the runner's debug logging on: no tracing (set -x), git
# quiet, and the clone's error output dropped (ssh names the key's file in its errors). The key is deleted before
# anything of the relayer's runs; the relayer's npm cache is its own, so nothing of it reaches the shared caches. The
# log is public: when the bundle fails, only its error lines are shown, not the code it quotes around them.
set -euo pipefail
set +x
: "${RELAYER_REPO_KEY:?}" "${RUNNER_TEMP:?}" "${GITHUB_ENV:?}"
dir="$RUNNER_TEMP/relayer"
umask 077
ssh="$(mktemp -d -p "$RUNNER_TEMP")"
trap 'rm -rf "$ssh"' EXIT
printf '%s\n' "$RELAYER_REPO_KEY" > "$ssh/key"
unset RELAYER_REPO_KEY
# GitHub's published host key (api.github.com/meta)
printf '%s\n' 'github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl' > "$ssh/known_hosts"
ok=1
GIT_SSH_COMMAND="ssh -i $ssh/key -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$ssh/known_hosts -o LogLevel=QUIET" \
  git clone --quiet --depth 1 --no-tags git@github.com:winterlock-eth/relayer.git "$dir" > /dev/null 2>&1 || ok=0
rm -rf "$ssh"
if [ "$ok" != 1 ]; then
  echo "::error::The relayer's repository couldn't be cloned with RELAYER_REPO_KEY (a deploy key with read access)."
  exit 1
fi
git -C "$dir" remote remove origin
# the public submodule, over HTTPS without a key
git -C "$dir" submodule --quiet update --init --depth 1 winterlock
echo "The relayer's shared code: this repository at $(git -C "$dir/winterlock" rev-parse --short=12 HEAD)."
cd "$dir"
npm ci --no-audit --no-fund --cache "$RUNNER_TEMP/relayer-npm"
if ! npx --no-install vite build > "$RUNNER_TEMP/relayer-build.log" 2>&1; then
  grep -iE 'error' "$RUNNER_TEMP/relayer-build.log" | grep -vE '^[[:space:]]*[0-9]*[[:space:]]*[|:]' | head -20 || true
  echo "::error::The relayer's bundle didn't build."
  exit 1
fi
test -f dist/relayer.js
echo "RELAYER_BUILD=$dir/dist/relayer.js" >> "$GITHUB_ENV"
echo "The relayer's build is ready."
