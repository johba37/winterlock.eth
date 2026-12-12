#!/usr/bin/env bash
# The relayer's build for the browser specs, in e2e.yml only (push to main, schedule, by hand; pull requests don't
# start that workflow). The relayer's source is in a private repository: a shallow clone with the read-only deploy key
# in RELAYER_REPO_KEY, then `npm ci` and `npm run build` there. Its `winterlock` submodule (the shared code: the app's
# Safe code, gas table and WebAssembly) is this checkout, so the relayer is built from the code under test; a change
# here that the relayer doesn't build with fails this step. Sets RELAYER_BUILD for the later steps.
#
# Prints neither the key's path nor the remote, even with the runner's debug logging on: no tracing (set -x), git
# quiet, and the clone's error output dropped (ssh names the key's file in its errors). The key is deleted before
# anything of the relayer's runs; the relayer's npm cache is its own, so nothing of it reaches the shared caches. The
# log is public: when the build fails, only the TypeScript errors' lines are shown, not the bundler's, which quote
# the relayer's code.
set -euo pipefail
set +x
: "${RELAYER_REPO_KEY:?}" "${RUNNER_TEMP:?}" "${GITHUB_ENV:?}"
here="$(cd "$(dirname "$0")/../.." && pwd -P)"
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
rm -rf "$dir/winterlock"
ln -s "$here" "$dir/winterlock"
cd "$dir"
npm ci --no-audit --no-fund --cache "$RUNNER_TEMP/relayer-npm"
if ! npm run build > "$RUNNER_TEMP/relayer-build.log" 2>&1; then
  grep -E 'error TS[0-9]+' "$RUNNER_TEMP/relayer-build.log" | head -50 || true
  echo "::error::The relayer doesn't build with this commit's shared code (its winterlock submodule is this checkout)."
  exit 1
fi
test -f dist/relayer.js
echo "RELAYER_BUILD=$dir/dist/relayer.js" >> "$GITHUB_ENV"
echo "The relayer's build is ready."
