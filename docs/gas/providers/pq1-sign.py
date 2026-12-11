"""PQ1's own SPHINCS+C10 signer (contracts/verification/scripts/independent_c10_signer.py in EthereumPhone/PQ1),
loaded from the clone given, for a key made from two seeds.

    python3 -I pq1-sign.py <signer.py> root <sk_seed: 32 bytes hex> <pk_seed: 16 bytes hex>        -> 0x pk_root (16 B)
    python3 -I pq1-sign.py <signer.py> sign <sk_seed> <pk_seed> <message: 32 bytes hex>           -> 0x signature (4,008 B)

Each signature is checked with the same file's verifier before it is printed."""

import importlib.util
import sys


def main(path: str, cmd: str, *args: str) -> None:
    spec = importlib.util.spec_from_file_location("independent_c10_signer", path)
    c10 = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(c10)
    sk_seed, pk_seed = bytes.fromhex(args[0][2:]), bytes.fromhex(args[1][2:])
    assert len(sk_seed) == 32 and len(pk_seed) == 16
    pk_root = c10.compute_pk_root(sk_seed, pk_seed)
    if cmd == "root":
        print("0x" + pk_root.hex(), end="")
        return
    assert cmd == "sign"
    msg = bytes.fromhex(args[2][2:])
    assert len(msg) == 32
    sig = c10.sign(sk_seed, pk_seed, pk_root, msg)
    assert c10.verify(pk_seed, pk_root, msg, sig), "the signature does not verify"
    print("0x" + sig.hex(), end="")


if __name__ == "__main__":
    main(*sys.argv[1:])
