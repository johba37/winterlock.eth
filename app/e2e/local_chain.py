#!/usr/bin/env python3
"""For the app's runs on a local chain (e2e/board.spec.ts): deploys owner v2's four shared contracts at their pinned
addresses (through the deterministic deployment proxy, from the Python signer's pinned code, as anvil_e2e.py does), the
leanSphincs-f verifier that standard owners call, and a Safe v1.4.1 release (SafeL2, proxy factory, fallback handler) on the anvil at RPC_URL, and prints their addresses as
JSON. Pays with anvil's first default account.

usage: signer/.venv/bin/python -I app/e2e/local_chain.py RPC_URL
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(ROOT, "signer"))
sys.path.insert(0, os.path.join(ROOT, "signer", "tools"))

import devchain  # noqa: E402
from winterlock_signer import owner  # noqa: E402
from winterlock_signer.abi import h2b  # noqa: E402
from winterlock_signer.ethtx import Account, send  # noqa: E402
from winterlock_signer.keccak import keccak256  # noqa: E402
from winterlock_signer.rpc import Rpc  # noqa: E402

SAFE_141 = os.environ.get("SAFE_141_BUILD", "/home/johba/winterlock.eth/contracts/lib/safe-smart-account-v1.4.1/build/forge-out")
QUIET = dict(log=lambda *a: None)
# the leanSphincs-f verifier (DeploySafeOwner.s.sol's VERIFIER_F_SALT; core: owner::VERIFIER_F)
VERIFIER_F_SALT = keccak256(b"Winterlock.stateless-verifier-f.v1")
VERIFIER_F = "0x12237e669217D01ab3257C641c86DadF5A273102"


def main():
    rpc = Rpc(sys.argv[1], timeout=600)
    acct = Account(devchain.ANVIL_KEY)
    for salt, init in ((owner.VERIFIER_SALT, owner.VERIFIER_CREATION),
                       (owner.WOTS_VERIFIER_SALT, owner.WOTS_VERIFIER_CREATION),
                       (owner.IMPLEMENTATION_SALT, owner.implementation_init_code()),
                       (owner.FACTORY_SALT, owner.factory_init_code())):
        send(rpc, acct, owner.PROXY, salt + init, gas=30_000_000, **QUIET)
    pinned = [owner.verifier_address(), owner.wots_verifier_address(), owner.implementation_address(),
              owner.factory_address()]
    verifier_f = h2b(owner._PINNED["LeanSphincsFAsm"]["creation_code"])
    send(rpc, acct, owner.PROXY, VERIFIER_F_SALT + verifier_f, gas=30_000_000, **QUIET)
    assert owner.create2(VERIFIER_F_SALT, verifier_f).lower() == VERIFIER_F.lower(), "the leanSphincs-f verifier moved"
    pinned.append(VERIFIER_F)
    for a in pinned:
        assert rpc.code(a), f"nothing at {a}"
    release = devchain.safe_release(rpc, acct, build=SAFE_141)
    print(json.dumps({"chainId": rpc.chain_id(), "factory": owner.factory_address(), "safe": release}))


if __name__ == "__main__":
    main()
