#!/usr/bin/env bash
# Builds the Rust side (android/rust) for the phone's ABIs and generates its Kotlin bindings:
#   app/build/rust/jniLibs/<abi>/libwinterlock_admin.so
#   app/build/rust/kotlin/eth/winterlock/admin/core/winterlock_admin.kt
#   app/build/rust/host/libwinterlock_admin.so (this computer's, for the unit tests)
# Gradle runs it before each build (task buildRust); it can also run alone. Needs the NDK
# (ANDROID_NDK_HOME, or the newest under $ANDROID_HOME/ndk) and the three Rust targets.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/.." && pwd)"
out="$here/app/build/rust"
profile="${RUST_PROFILE:-release}"
min_api="${MIN_API:-23}"

sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}"
ndk="${ANDROID_NDK_HOME:-$(ls -d "$sdk"/ndk/* 2>/dev/null | sort -V | tail -1)}"
[ -d "$ndk" ] || { echo "no NDK: set ANDROID_NDK_HOME" >&2; exit 1; }
tools="$ndk/toolchains/llvm/prebuilt/linux-x86_64/bin"

# rust target, clang prefix, Android ABI
targets=(
  "aarch64-linux-android aarch64-linux-android arm64-v8a"
  "armv7-linux-androideabi armv7a-linux-androideabi armeabi-v7a"
  "x86_64-linux-android x86_64-linux-android x86_64"
)
for t in "${targets[@]}"; do
  read -r target clang abi <<<"$t"
  up="$(echo "$target" | tr 'a-z-' 'A-Z_')"
  export "CARGO_TARGET_${up}_LINKER=$tools/${clang}${min_api}-clang"
  export "CC_${target//-/_}=$tools/${clang}${min_api}-clang"
  export "AR_${target//-/_}=$tools/llvm-ar"
  (cd "$root" && cargo build -q -p winterlock-admin --lib --profile "$profile" --target "$target")
  mkdir -p "$out/jniLibs/$abi"
  cp "$root/target/$target/$profile/libwinterlock_admin.so" "$out/jniLibs/$abi/"
  "$tools/llvm-strip" --strip-unneeded "$out/jniLibs/$abi/libwinterlock_admin.so"
done

# The library for this computer, for the JVM unit tests of the bindings (app/src/test)
(cd "$root" && cargo build -q -p winterlock-admin --lib --profile "$profile")
mkdir -p "$out/host"
cp "$root/target/$profile/libwinterlock_admin.so" "$out/host/"

# The generator's templates find their config by a path relative to the crate's source, which a
# linked CARGO_HOME breaks: it runs with the real path, in its own target directory.
rm -rf "$out/kotlin"
(cd "$root" && CARGO_HOME="$(readlink -f "${CARGO_HOME:-$HOME/.cargo}")" CARGO_TARGET_DIR="$root/target/uniffi-bindgen" \
  cargo run -q -p winterlock-admin --features bindgen --bin uniffi-bindgen -- \
  generate --library "target/aarch64-linux-android/$profile/libwinterlock_admin.so" \
  --language kotlin --no-format --out-dir "$out/kotlin")
echo "built: $(cd "$out" && find jniLibs host kotlin -type f | sort | tr '\n' ' ')"
