#!/bin/sh
# Translates device/ (the Rust crate) to Lean: Charon reads the crate, Aeneas writes Device/Code.lean.
# The translation starts from the functions the proof is about, so the derived Debug, Clone and PartialEq
# code stays out of it. Run from anywhere; needs `charon` and `aeneas` on the PATH, at the versions
# in README.md ("Tools").
set -eu
here=$(cd "$(dirname "$0")" && pwd)
crate="$here/../../device"
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
(cd "$crate" && charon cargo --preset=aeneas \
  --start-from winterlock_device::admin::decide \
  --start-from winterlock_device::admin::read \
  --start-from winterlock_device::admin::switched \
  --start-from winterlock_device::admin::State::new \
  --dest-file "$out/device.llbc")
aeneas -backend lean "$out/device.llbc" -dest "$out/lean" -split-files
cp "$out/lean/Types.lean" "$out/lean/Funs.lean" "$here/Device/"
