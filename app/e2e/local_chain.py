#!/usr/bin/env python3
"""For the app's runs on a local chain (e2e/local.ts): deploys the combined owner's shared contracts at their pinned
addresses (core: combined.rs) through the deterministic deployment proxy, from the pinned creation code
(signer/winterlock_signer/contracts.json): the leanSphincs-f key verifier (LeanSphincsFVerifier), the D6 WOTS
verifier, the CombinedOwner implementation and its factory; then a Safe v1.4.1 release (SafeL2, proxy factory, fallback
handler) on the anvil at RPC_URL. Prints their addresses as JSON. Pays with anvil's first default account.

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
from winterlock_signer import owner, wots  # noqa: E402
from winterlock_signer.abi import h2b  # noqa: E402
from winterlock_signer.ethtx import Account, send  # noqa: E402
from winterlock_signer.keccak import keccak256  # noqa: E402
from winterlock_signer.rpc import Rpc  # noqa: E402

SAFE_141 = os.environ.get("SAFE_141_BUILD", "/home/johba/winterlock.eth/contracts/lib/safe-smart-account-v1.4.1/build/forge-out")
QUIET = dict(log=lambda *a: None)
# the salts and addresses the core pins (core/src/combined.rs), and DeployCombinedOwner.s.sol's salts
KEY_VERIFIER_F_SALT = keccak256(b"Winterlock.leansphincs-f-verifier.v1")
WOTS_VERIFIER_D6_SALT = keccak256(b"Winterlock.wots-verifier-d6.v3")
IMPLEMENTATION_SALT = keccak256(b"Winterlock.combined-owner.implementation.v1")
FACTORY_SALT = keccak256(b"Winterlock.combined-owner.factory.v1")
PINNED = {
    "key_verifier": "0x065259C4799A415065184B1e4d622517859A2adf",
    "wots_verifier": "0xE26788f72565bFf28a5Cc7a34a82585203E8e6d2",
    "implementation": "0xCD9685C872d2a9BBB66d45177504f0e7F4dA1106",
    "factory": "0xAac3ef1FA8e9F5bCd2Ec9B781A40688dbE2eC9c9",
}


def creation(name):
    return h2b(owner._PINNED[name]["creation_code"])


def word(v):
    return (int(v, 16) if isinstance(v, str) else v).to_bytes(32, "big")


def main():
    rpc = Rpc(sys.argv[1], timeout=600)
    acct = Account(devchain.ANVIL_KEY)
    deploys = (
        ("key_verifier", KEY_VERIFIER_F_SALT, creation("LeanSphincsFVerifier")),
        ("wots_verifier", WOTS_VERIFIER_D6_SALT, creation("WotsVerifierD6")),
        ("implementation", IMPLEMENTATION_SALT,
         creation("CombinedOwner") + word(wots.PARAMS) + word(PINNED["wots_verifier"])),
        ("factory", FACTORY_SALT, creation("CombinedOwnerFactory") + word(PINNED["implementation"])),
    )
    for name, salt, init in deploys:
        assert owner.create2(salt, init).lower() == PINNED[name].lower(), f"the {name} moved: re-pin the core"
        send(rpc, acct, owner.PROXY, salt + init, gas=30_000_000, **QUIET)
        assert rpc.code(PINNED[name]), f"nothing at {name} {PINNED[name]}"
    release = devchain.safe_release(rpc, acct, build=SAFE_141)
    # Safe's SimulateTxAccessor, at its canonical address with its canonical code: the app measures a
    # call's gas with it for the Safe's refund (src/lib/refund.ts)
    with open(os.path.join(HERE, "simulate_tx_accessor.json")) as f:
        sim = json.load(f)
    assert "0x" + keccak256(h2b(sim["code"])).hex() == sim["codeHash"], "SimulateTxAccessor's code"
    rpc.call("anvil_setCode", [sim["address"], sim["code"]])
    print(json.dumps({"chainId": rpc.chain_id(), "factory": PINNED["factory"], "keyVerifier": PINNED["key_verifier"],
                      "safe": release}))


if __name__ == "__main__":
    main()
