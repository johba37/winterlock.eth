"""leanVM's leanSPHINCS verify vectors (YAML) -> contracts/test/fixtures/leansphincs-protocol-verify.json, for
contracts/test/LeanSphincsProtocolVerifier.t.sol. Each case keeps the sha256 of its data.yaml, which leanVM's
SHA256SUMS lists.

usage: vectors.py <leanVM>/crates/lean_sphincs/tests/lean_sphincs/ethlib <leanVM commit> <out.json>"""
import hashlib, json, os, sys
src, commit, out = sys.argv[1], sys.argv[2], sys.argv[3]
vdir = os.path.join(src, "verify")
cases = []
for name in sorted(os.listdir(vdir)):
    p = os.path.join(vdir, name, "data.yaml")
    if not os.path.isfile(p):
        continue
    raw = open(p, "rb").read()
    fields = {}
    for line in raw.decode().splitlines():
        k, _, v = line.strip().partition(":")
        fields[k] = v.strip().strip("'")
    o = fields["output"]
    result = {"true": 1, "false": 0, "null": 2}[o]
    hexes = [fields[k] for k in ("public_key", "message", "signature")]
    assert all(h.startswith("0x") for h in hexes), name
    cases.append({
        "name": name,
        "sha256": hashlib.sha256(raw).hexdigest(),
        "publicKeyBytes": (len(hexes[0]) - 2) // 2,
        "messageBytes": (len(hexes[1]) - 2) // 2,
        "signatureBytes": (len(hexes[2]) - 2) // 2,
        # the verifier's input: key | message | signature, as a proof frame carries it
        "input": "0x" + "".join(h[2:] for h in hexes),
        "result": result,
    })
doc = {
    "source": "leanEthereum/leanVM " + commit + ", crates/lean_sphincs/tests/lean_sphincs/ethlib/verify/*/data.yaml "
              "(MIT or Apache-2.0); the input is key | message | signature; result 1 = verifies, 0 = doesn't, "
              "2 = rejected (an input of another length)",
    "commit": commit,
    "cases": cases,
}
json.dump(doc, open(out, "w"), indent=1)
print(len(cases), "cases;", sum(c["result"] == 1 for c in cases), "valid,", sum(c["result"] == 0 for c in cases),
      "invalid,", sum(c["result"] == 2 for c in cases), "rejected")
