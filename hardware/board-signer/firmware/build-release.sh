#!/usr/bin/env bash
# The release images, reproducibly: one commit and the same tools give the same bytes, whatever the
# checkout's folder or the user's home. Three things put a machine's paths into an image:
#   - cargo hashes the absolute path of a path dependency outside the building workspace into its
#     symbol names, which LTO's code order follows: logic/ and core/ are outside firmware/'s own
#     workspace. So the commit is exported (git archive) to one fixed folder and built there.
#   - debug info and panic locations name source files: the cargo and rustup homes and the fixed
#     folder are remapped to /cargo, /rustup and /winterlock.
#   - the image's descriptor holds the ELF's SHA-256, debug info included. rustc's remapping
#     doesn't reach every directory in .debug_line (the cargo home's stayed in it), so the image is
#     made from a copy of the ELF without its debug sections: the same code, and no paths.
# And one thing puts the moment of the build into it: the descriptor's build date and time, which
# esp-bootloader-esp-idf takes from SOURCE_DATE_EPOCH when it is set: the commit's time here.
# The tools must be the same too: the script prints the toolchain, objcopy and espflash.
#
# Two images, both release builds (no test hooks, nothing printed on the port), flashed at 0x0:
#   winterlock-board-<version>.bin         push buttons to GND (the default build)
#   winterlock-board-<version>-touch.bin   touch modules, high while touched (touch-buttons)
# and SHA256SUMS. Both end below the signer partition (0x110000), so writing one keeps the storage.
#
# Run check-release.sh first (it builds the push-button image from the checkout and checks it);
# this script builds the ones to publish.
#
# usage: firmware/build-release.sh [COMMIT] [OUT_DIR]     (default: HEAD, firmware/target/release-image)
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
repo=$(git -C "$here" rev-parse --show-toplevel)
commit=$(git -C "$repo" rev-parse --verify "${1:-HEAD}^{commit}")
out=$(realpath -m "${2:-$here/target/release-image}")
FIXED=/tmp/winterlock-firmware-build
MARKER=.winterlock-firmware-build

# The fixed folder is in /tmp, which other users share: use it only if this user made it.
if [ -e "$FIXED" ] || [ -L "$FIXED" ]; then
  if [ -L "$FIXED" ] || [ ! -O "$FIXED" ] || [ ! -e "$FIXED/$MARKER" ]; then
    echo "$FIXED exists and isn't this script's: move it away first" >&2
    exit 1
  fi
  rm -rf "$FIXED"
fi
mkdir -m 700 "$FIXED"    # fails if another user made it in the meantime
touch "$FIXED/$MARKER"
if [ -f "$HOME/export-esp.sh" ]; then
  # shellcheck disable=SC1091
  . "$HOME/export-esp.sh"
fi
cargo_home=$(realpath -m "${CARGO_HOME:-$HOME/.cargo}")
rustup_home=$(realpath -m "${RUSTUP_HOME:-$HOME/.rustup}")

mkdir -p "$out"
git -C "$repo" archive "$commit" | tar -x -C "$FIXED"
cd "$FIXED/hardware/board-signer/firmware"
version=$(sed -n 's/^version *= *"\(.*\)"/\1/p' Cargo.toml | head -1)
export SOURCE_DATE_EPOCH
SOURCE_DATE_EPOCH=$(git -C "$repo" log -1 --format=%ct "$commit")
flags="[\"--remap-path-prefix=$cargo_home=/cargo\", \"--remap-path-prefix=$rustup_home=/rustup\", \"--remap-path-prefix=$FIXED=/winterlock\"]"
elf="$FIXED/target/xtensa-esp32-none-elf/release/winterlock-board"
names=()
for variant in push touch; do
  features=release-image
  name="winterlock-board-$version.bin"
  if [ "$variant" = touch ]; then
    features=release-image,touch-buttons
    name="winterlock-board-$version-touch.bin"
  fi
  CARGO_TARGET_DIR="$FIXED/target" cargo build --locked --quiet --release --features "$features" --config "build.rustflags=$flags"
  if grep -q WINTERLOCK-TEST-HOOKS "$elf"; then echo "FAIL: the release ELF has the test hooks" >&2; exit 1; fi
  xtensa-esp32-elf-objcopy --strip-debug "$elf" "$elf.nodebug"
  espflash save-image --chip esp32 --merge --flash-size 4mb --partition-table partitions.csv \
    --partition-table-offset 0x8000 --skip-padding "$elf.nodebug" "$out/$name" >/dev/null 2>&1
  if grep -q -e "$cargo_home" -e "$rustup_home" -e "$FIXED" "$out/$name" "$elf.nodebug"; then
    echo "FAIL: a local path is in $name" >&2; exit 1
  fi
  if [ "$(stat -c %s "$out/$name")" -gt $((0x110000)) ]; then echo "FAIL: $name reaches the signer partition" >&2; exit 1; fi
  names+=("$name")
done
(cd "$out" && sha256sum "${names[@]}" > SHA256SUMS)
echo "commit    $commit (SOURCE_DATE_EPOCH $SOURCE_DATE_EPOCH)"
echo "toolchain $(rustc -V)"
echo "objcopy   $(xtensa-esp32-elf-objcopy --version | head -1)"
echo "espflash  $(espflash --version)"
for name in "${names[@]}"; do echo "image     $out/$name ($(stat -c %s "$out/$name") bytes, flash at 0x0)"; done
sed 's/^/sha256    /' "$out/SHA256SUMS"
