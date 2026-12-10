# leanSphincs-f in Lean

A specification of leanSphincs-f signature verification, the scheme of the combined owner's main key and device keys
in the app and on the board, written for a proof about a verifier's bytecode.

| | Status |
|---|---|
| Specification (`LeanSphincsF/Spec.lean`) | written; core Lean only; keccak256 left abstract |
| Specification against the Rust core | agrees on every case tried (below) |
| Verifier for the proof (`contracts/src/LeanSphincsFVerifier.sol`) | prototype, not deployed; agrees with the Rust core and with the deployed adapter + `LeanSphincsFAsm` on every case tried |
| Proof about the verifier's bytecode | proved (`../lsf-evm`): every successful call is one this specification accepts (`LsfEvm.returns`), and every call it accepts, with no value and 96,703 gas or more, succeeds and uses exactly 96,703 (`LsfEvm.succeeds`) |

The specification is our statement of what verification computes; that it is the scheme rests on reading it against
`verify` in `core/src/leansphincs_f.rs` and on the tests below. Nothing about the specification itself is proved here.

## The specification

`LeanSphincsF.verify H pk m sig` follows `verify` in `core/src/leansphincs_f.rs` step by step: the message digest,
the leaf index and the 20 FORS indices, each FORS tree from its secret up to its two tops, the WOTS+C codeword over
the 40 tops and the counter, the target-sum check, the 64 chains, the one-time key's leaf, and the 26 XMSS levels to
the root. `LeanSphincsF.verifyCall H cd` reads a call as the owner makes it (`AdminOwner`): key | message |
signature, exactly 4,724 bytes.

Byte strings are lists of natural numbers and `H`, keccak256, is a parameter: a function from a byte string to its
digest read as a big-endian number. Statements proved about the specification will hold for any such function.

## Tests

`gen/` (Rust, depends on `core/` by path) makes keys and signatures with the core's signer and writes cases: calls
with the core's verdict, the valid signatures and copies with one byte changed, the counter replaced, a 160-byte
region replaced, or the signature cut or extended. `lsf-test` runs the specification, with an executable keccak256
(`LsfTest/Hash.lean`, used by no proof), on every case and reports any difference.

```
cd gen && cargo run --release -- 8 32 > ../../../contracts/test/fixtures/lsf-cases.txt   # 2,304 cases
cd .. && LEAN_NUM_THREADS=1 lake build lsf-test && .lake/build/bin/lsf-test ../../contracts/test/fixtures/lsf-cases.txt
```

Run on 8 December 2026: the specification agrees with the core on all 2,304 cases (256 valid signatures), and accepts
the 10 signatures of the contracts' fixtures (`contracts/test/fixtures/leansphincs-f-keccak-kat.json`, made by the
upstream signer, and `leansphincs-f-core.json`).

CI reruns both on every push to main: `check-proofs.py` generates the cases and runs `lsf-test` on them (its spec
check), and the contracts' job in `.github/workflows/tests.yml` generates them before `forge test`.

The same file drives the contracts' test (`contracts/test/LeanSphincsFVerifier.t.sol`, `test_rustCoreCases`, skipped
when the file is absent, except where `LSF_CASES_REQUIRED` is set, as CI sets it): `LeanSphincsFVerifier` and
the adapter in front of `LeanSphincsFAsm` both give the core's verdict on all 2,304.
