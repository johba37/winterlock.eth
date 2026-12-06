# The protocol key type's vectors

`LeanSphincsProtocolVerifier` (`src/protocol/`) checks leanVM's leanSPHINCS, the key type of EIP-8141's protocol
verifier. Its tests (`test/LeanSphincsProtocolVerifier.t.sol`) give it two sets of cases, both from leanVM at
`f26be5b12a353776deca4bd44c5834c9bc773691`:

- `test/fixtures/leansphincs-protocol-verify.json`: leanVM's own verify vectors, converted by `vectors.py`.
- `test/fixtures/leansphincs-protocol-diff.json`: signatures of leanVM's `sign`, as they are and with one bit of the
  input flipped, each with leanVM's `verify` verdict, written by `signer/`.

To make them again (Rust, Python 3; `signer/` fetches leanVM at that commit):

```
git clone https://github.com/leanEthereum/leanVM && git -C leanVM checkout f26be5b12a353776deca4bd44c5834c9bc773691
python3 vectors.py leanVM/crates/lean_sphincs/tests/lean_sphincs/ethlib f26be5b12a353776deca4bd44c5834c9bc773691 \
  ../../test/fixtures/leansphincs-protocol-verify.json
cd signer && cargo run --release -- diff 2 4 8 ../../../test/fixtures/leansphincs-protocol-diff.json
```

The arguments are keys, messages per key and flipped bits per signature. A larger set runs the same test without
being committed: write it into `test/fixtures/` under another name and name it in `LEANSPHINCS_PROTOCOL_DIFF`
(4 keys x 64 messages x 8 flips takes about a minute to sign and about as long to test).

## The owner's signatures

`ProtocolKeyOwner` (`src/protocol/`) is tested with keys of that type (`test/ProtocolKeyOwner.t.sol`,
`test/integration/SafeProtocolKeyOwner.t.sol`), and so is `CombinedOwner` (`src/safe/`), whose main key moves to that
type (`test/CombinedOwner.t.sol`, `test/integration/SafeCombinedOwner.t.sol`). Forge can't sign with them, so the
signatures come from
`test/fixtures/leansphincs-protocol-owner.json`, which `owner-fixture.sh` writes with `signer/` ("owner" mode). A
digest binds the owner's address, which depends only on the order of the tests' deployments; a test that lacks a
signature logs `SIGN <key>:<digest>` and fails. After a change to a digest or to that order:

```
./owner-fixture.sh    # runs the owner tests, signs what they ask for, until they ask for nothing new
```

## Keys for a live trial

`bench/protocol/trial.py` runs the owner on Sepolia with keys that must not follow from public labels, and
`bench/combined/trial.py` the combined owner, whose main key moves to protocol key 0 of the same tag. The signer's
`tagged` mode derives key i from a secret tag, which it reads from `LEANSPHINCS_KEY_TAG` and never from its arguments,
and prints the public key and its signatures of the given digests as JSON:

```
LEANSPHINCS_KEY_TAG=0x<32 bytes> signer/target/release/leansphincs-protocol-signer tagged <i> [<digest> ...]
```
