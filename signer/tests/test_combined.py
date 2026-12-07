"""The combined owner in Python (combined.py) against the core's: the pinned addresses, and the owner, tree seed and
certificate digest of the core's fixture (contracts/test/fixtures/combined-core.json, which the contracts accept)."""
import json
import os
import unittest

from winterlock_signer import combined
from winterlock_signer.abi import h2b
from winterlock_signer.keccak import keccak256

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
FIXTURE = os.path.join(ROOT, "contracts", "test", "fixtures", "combined-core.json")


class Combined(unittest.TestCase):
    def setUp(self):
        with open(FIXTURE) as f:
            self.f = json.load(f)

    def test_pins(self):
        """The addresses core/src/combined.rs and owner.rs pin, from the pinned creation codes"""
        f = self.f
        got = [combined.verifier_f_address(), combined.wots_verifier_d6_address(), combined.adapter_address(),
               combined.implementation_address(), combined.factory_address()]
        want = [f["verifier"], f["wotsVerifier"], f["adapter"], f["implementation"], f["factory"]]
        self.assertEqual([a.lower() for a in got], [a.lower() for a in want])
        self.assertEqual([a for _, _, a in combined.shared_contracts()], got)

    def test_domains(self):
        self.assertEqual(combined.CERTIFICATE_DOMAIN.hex(),
                         "99ab66a44475929ebc2cb1ed0539887274897e2c80adae8c781650b8406ba130")
        self.assertEqual(combined.TREE_SEED_DOMAIN.hex(),
                         "8e4553be6b26fb9ef4456c94f4c1644937e0fbc04951601a5bbc1f5b6048fe26")
        self.assertEqual(combined.ADAPTER_SALT, keccak256(b"Winterlock.stateless-verifier-adapter.v1"))

    def test_fixture(self):
        f = self.f
        o = combined.owner_address(h2b(f["key"]))
        self.assertEqual(o.lower(), f["owner"].lower())
        seed = combined.tree_seed(f["chain"], o, f["safe"], 1, 1, f["treeStart"])
        self.assertEqual(seed.to_bytes(16, "big"), h2b(f["treeSeed"]))
        with self.assertRaises(ValueError):
            combined.owner_address(bytes(32))


if __name__ == "__main__":
    unittest.main()
