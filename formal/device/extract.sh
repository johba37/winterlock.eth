#!/bin/sh
# Translates device/ (the Rust crate) to Lean: Charon reads the crate, Aeneas writes Device/Types.lean and
# Device/Funs.lean, and Device/SOURCES.sha256 records the SHA-256 of the sources they were made from (check-proofs.py
# compares it with the sources as they are). The translation starts from the functions the proof is about, so the
# derived Debug, Clone and PartialEq code stays out of it. Run from anywhere; needs `charon` and `aeneas` on the
# PATH, at the versions in README.md ("Building").
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
(cd "$root/device" && charon cargo --preset=aeneas \
  --start-from winterlock_device::admin::decide \
  --start-from winterlock_device::admin::read \
  --start-from winterlock_device::admin::State::new \
  --start-from winterlock_device::onetime::decide \
  --start-from winterlock_device::onetime::read \
  --start-from winterlock_device::onetime::Tree::new \
  --start-from winterlock_device::stateless::decide \
  --start-from winterlock_device::stateless::read \
  --start-from winterlock_device::stateless::Budget::new \
  --dest-file "$out/device.llbc")
aeneas -backend lean "$out/device.llbc" -dest "$out/lean" -split-files
cp "$out/lean/Types.lean" "$out/lean/Funs.lean" "$here/Device/"
(cd "$root" && sha256sum device/Cargo.toml device/src/lib.rs device/src/admin.rs device/src/onetime.rs device/src/stateless.rs) > "$here/Device/SOURCES.sha256"
