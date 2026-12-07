# The two stateless key types on an ESP32

A firmware for a classic ESP32 that times `winterlock-core`'s two stateless key types in one run on one chip: leanSphincs-f at b = 13, the second key type ([D16](../../docs/decisions.md)), and leanSphincs at b = 10, the first. It answers one question: what do a key and a signature of each type cost a hardware signer? It holds no secret: the seeds are public test values. On the chip, one core: a leanSphincs-f key in 3.1 minutes and a signature in 3.9 s on average; a leanSphincs key in 23 s and a signature in 10 s ([Runs](#runs)).

| | leanSphincs-f | leanSphincs |
|---|---|---|
| The key type with these parameters | `winterlock.eth/leanSPHINCS-f-keccak/b13` | `winterlock.eth/leanSPHINCS-keccak/b10` |
| FORS | k = 20, a = 9 | k = 24, a = 10 |
| WOTS+C target sum | 122 | 120 |
| Signature | 4,660 B | 5,684 B |
| Verification | 290 permutations | 355 permutations |
| Kept leaves; what a signer stores | 2^13; the 1,024 nodes of level 3, 16 KiB | 2^10; the leaves, 16 KiB |

## What it measures

On one core, for each key type:

- **Making the key:** its 1,024 stored nodes or leaves in 16 parts, with a dot on the serial line after each, then the levels above them. The time is the sum of the parts. The work is that of the core's `Key::new`.
- **The key again from what a signer stores,** as after a restart.
- **Eight signatures and one verification.** Both key types sign the same eight messages.

Each step is printed with its time and its Keccak-f permutations (the core's `count` feature). Before the keys comes the bare hash rate. The image builds the core as the board's signer does, with tiny-keccak's Keccak-f.

Every result is compared with what the same code gives on a PC (`src/expected.rs`): both public keys, the keccak256 of each signature, each permutation count, and the end of a chain of 1,000 hashes. A line that differs says `FAIL`.

## Counts on a PC

`core/examples/esp32_stateless_bench.rs` runs the same code over 1,000 messages and writes `src/expected.rs`. From the repository's root:

```sh
cargo run --release -p winterlock-core --example esp32_stateless_bench --features count
```

| Keccak-f permutations | leanSphincs-f, b = 13 | leanSphincs, b = 10 |
|---|---|---|
| Key generation | 1,908,762 | 238,624 |
| The key from what is stored | 1,050 | 1,056 |
| Signature: mean of 1,000 | 37,083 | 125,995 |
| median | 34,908 | 107,223 |
| 95th percentile | 52,714 | 251,142 |
| largest of 1,000 | 86,193 | 498,742 |
| Of which the search for a randomizer: mean | 7,967 | 63,589 |
| The board's eight messages: mean | 39,800 | 104,067 |

A signature searches for a randomizer whose leaf is kept, one permutation for each candidate: 2^13 candidates on average for leanSphincs-f and 2^16 for leanSphincs. That search is why the count varies.

Eight messages are a small sample, so the firmware also prints the mean over the 1,000 messages at the rate it measured.

The seeds are S[i] = 41 i + 7 for leanSphincs-f and S[i] = 37 i + 11 for leanSphincs: one seed must never serve both schemes (D16). Message j is m[i] = 7 i + 3, with its first 8 bytes replaced by j (little endian) for j > 0.

## Flashing and reading the result

The image is one file, `winterlock-esp32-stateless-bench.bin` (about 235 KB), written at address 0x0, as for [esp32-core-check](../esp32-core-check/README.md#flashing). With the board connected by USB:

```sh
esptool --chip esp32 --baud 460800 write-flash 0x0 winterlock-esp32-stateless-bench.bin
python -m serial.tools.miniterm --rts 0 --dtr 0 /dev/ttyUSB0 115200 | tee esp32-stateless-bench.log
```

The run starts 10 s after a reset (EN). It needs no display and no button. From the counts above and the rates of earlier runs on this chip, it should take about 7 minutes, more than 3 of them for the leanSphincs-f key: that line fills with 16 dots, one every 12 s or so. If the terminal opened after the run began, press EN to start it again. Ctrl+] ends miniterm.

The lines to keep are everything from the firmware's name to `done.`; the `RESULT` lines at the end have the summary. The log belongs in `runs/`, named by its date and the chip's silicon revision, as `runs/2026-12-05-esp32-v1.0.log`.

The image writes nothing to flash. On a board that holds the signer, it replaces the signer's app and leaves its storage (from 0x110000) alone; write the signer's image at 0x0 again afterwards.

## Building

```sh
# from the repository's root: the counts, and src/expected.rs
cargo run --release -p winterlock-core --example esp32_stateless_bench --features count
cd hardware/esp32-stateless-bench
. ~/export-esp.sh
cargo build --release
espflash save-image --chip esp32 --merge --skip-padding --flash-size 4mb \
  target/xtensa-esp32-none-elf/release/winterlock-esp32-stateless-bench winterlock-esp32-stateless-bench.bin
```

Toolchain as for esp32-core-check (Xtensa Rust 1.97.0.0, esp-hal 1.2.2, espflash 4.7.0). In Espressif's QEMU the image needs padding to 4 MB (leave out `--skip-padding`):

```sh
qemu-system-xtensa -machine esp32 -display none -monitor none -serial file:qemu.log \
  -drive file=winterlock-esp32-stateless-bench.bin,if=mtd,format=raw
```

QEMU's times say nothing about the chip.

## Runs

**On the chip, 2026-12-07** ([log](runs/2026-12-07-esp32-v1.0.log)): an ESP32-D0WDQ6, silicon revision v1.0, 240 MHz measured, one core. Every check passes: the chip gives the PC's keys, signatures and permutation counts for both key types. The run took 326 s.

| | leanSphincs-f, b = 13 | leanSphincs, b = 10 |
|---|---|---|
| Key generation | 186.6 s | 23.3 s |
| The key from what is stored | 104 ms | 105 ms |
| Eight signatures: mean | 3.9 s | 10.2 s |
| slowest | 5.2 s | 15.9 s |
| Rate while signing, permutations per second | 10,138 | 10,160 |
| At that rate, the mean count of 1,000 messages | 3.7 s | 12.4 s |
| Verification | 29 ms | 36 ms |

- **leanSphincs-f takes eight times as long to make a key and about a third of the time to sign.** The board signer makes its key on both cores, which should take about half of the 186.6 s; that isn't measured here.
- **The core's signer runs at 10,138 to 10,160 permutations per second,** above the bare hash chain's 9,940 and above the 8,400 to 8,630 of leanVM's signer in [esp32-leansphincs-bench](../esp32-leansphincs-bench/README.md#runs).
- **Memory:** heap peak 55,076 of 180,224 bytes, stack peak 5,340 of 112,360, as in QEMU.
- **Not measured:** both cores, the board signer's own times.

The log is the serial output from the firmware's name to `done.`, as a script read it from the port.

**QEMU, 2026-12-04** ([log](runs/2026-12-04-qemu.log)): every check passes. The emulated chip gives the PC's keys, signatures and permutation counts for both key types. Heap peak 55,076 of 180,224 bytes, stack peak 5,340 of 112,360.
