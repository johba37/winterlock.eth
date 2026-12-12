"""ZKNox's ML-DSA-44 signer (ETHDILITHIUM's pythonref, dilithium_py, in NIST mode), loaded from the clones given with
nothing installed: its NTT comes from ZKNoxHQ/NTT's assets/pythonref (the package its requirements.txt installs as
polyntt). The steps are those of the repository's own scripts, without their eth_abi output encoding:
  pk:   prepare_pk_for_deployment.py NIST <seed> flat   (the 21,216-byte key ZKNOX_dilithium reads)
  sign: sig_sol.py <msg> NIST <seed>                    (deterministic; cTilde ‖ z ‖ h, 2,420 bytes)

    python3 -I zknox-sign.py <ETHDILITHIUM/pythonref> <NTT/assets/pythonref> pk   <seed: 32 bytes hex>
    python3 -I zknox-sign.py <ETHDILITHIUM/pythonref> <NTT/assets/pythonref> sign <seed> <message: 32 bytes hex>"""

import sys


def main(pythonref: str, ntt: str, cmd: str, seed_hex: str, msg_hex: str = "") -> None:
    sys.path[:0] = [pythonref, ntt]
    from dilithium_py.dilithium.default_parameters import Dilithium2 as D
    from dilithium_py.shake.shake_wrapper import shake128, shake256

    xof, xof2 = shake256, shake128
    seed = bytes.fromhex(seed_hex.removeprefix("0x"))
    pk, sk = D.key_derive(seed, _xof=xof, _xof2=xof2)
    if cmd == "pk":
        rho, t1 = D._unpack_pk(pk)
        a_hat = D._expand_matrix_from_seed(rho, _xof=xof2)
        tr = D._h(pk, 64, _xof=xof)
        t1 = t1.scale(1 << D.d).to_ntt()
        a_hat_compact = a_hat.compact_256(32)
        t1_compact = [row[0] for row in t1.compact_256(32)]
        # flat_public_key: 20 polynomials (A[i][j], then t1[i]), each a length word of 32 and its 32 words, then tr
        polys = [a_hat_compact[i][j] for i in range(4) for j in range(4)] + list(t1_compact)
        out = bytearray()
        for poly in polys:
            out += (32).to_bytes(32, "big")
            for w in poly:
                out += int(w).to_bytes(32, "big")
        out += (64).to_bytes(32, "big") + tr
        assert len(out) == 21_216
        print("0x" + out.hex(), end="")
        return
    assert cmd == "sign"
    msg = bytes.fromhex(msg_hex.removeprefix("0x"))
    sig = D.sign(sk, msg, deterministic=True, _xof=xof, _xof2=xof2)
    assert D.verify(pk, msg, sig, _xof=xof, _xof2=xof2), "the signature does not verify"
    print("0x" + sig.hex(), end="")


if __name__ == "__main__":
    main(*sys.argv[1:])
