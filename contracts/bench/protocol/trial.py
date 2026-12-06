#!/usr/bin/env python3
"""Sepolia trial of the owner for the protocol's key type (docs/decisions.md, "an owner for the protocol's key type"):
a 1-of-1 Safe v1.4.1 (SafeL2) whose owner is a ProtocolKeyOwner with a leanVM leanSPHINCS key.

  keys      owner keys 0 and 1 of the trial's secret tag
  deploy    the contract verifier, the owner's implementation and factory, the trial's checker
            (bench/protocol/TransientClaimChecker.sol) and the owner of key 0
  safe      the Safe, funded with 0.001 ETH
  transfer  nonce 0, signed by key 0 through the contract verifier; the same signatures refused at nonce 1
  message   an app's message through the Safe's fallback handler (eth_call)
  checker   key 0 names the trial's checker
  claim     nonce 1 with the one-byte claim: refused alone, executed when the checker proves the signature first in
            the same transaction (proveAndCall), as a proof frame would after EIP-8141's fork
  replace   keys 0 and 1 sign one update: key 1 replaces key 0, at the same owner address
  after     nonce 2: key 0's signature refused, key 1's executed
  balance   balances and what the trial spent
Each transfer sends 0.0001 ETH back to the deployer.

Keys: owner key i's secret is keccak256("leansphincs protocol vectors, tagged key" | PROTOCOL_KEY_TAG | BE32(i)), from
leanVM's signer (tools/leansphincs-protocol/signer, `tagged` mode), which gets the tag through its environment.
PROTOCOL_KEY_TAG is in bench/bundlers/.env (git-ignored), with the deployer's key and the Alchemy key; none of them is
ever printed: every message from cast or a node is redacted first (bench/safe/live.py, whose helpers this uses).

usage (from contracts/, after `forge build`, `cargo build --release` in tools/leansphincs-protocol/signer, and
`set -a; . bench/bundlers/.env; set +a`):
  python3 bench/protocol/trial.py [STEP ...]
State and results go to bench/protocol/results-sepolia.json (git-ignored); a step that ran is skipped.
"""
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "safe"))
import live as L  # noqa: E402  bench/safe/live.py: encoding, JSON-RPC, cast send, receipts
from keccak import keccak256  # noqa: E402

ROOT = L.ROOT
L.RESULTS = os.environ.get("TRIAL_RESULTS") or os.path.join(HERE, "results-sepolia.json")
SIGNER = os.path.join(ROOT, "tools/leansphincs-protocol/signer/target/release/leansphincs-protocol-signer")
TAG = os.environ.get("PROTOCOL_KEY_TAG")
if TAG:
    L.SECRETS.append(TAG)

SALT = {name: keccak256(f"Winterlock.protocol-trial.{name}.v1".encode())
        for name in ("verifier", "implementation", "factory", "checker")}
EXEC_SIG = "execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)"
EXEC_TYPES = ["address", "uint256", "bytes", "uint256", "uint256", "uint256", "uint256", "address", "address", "bytes"]
GS024 = "4753303234"  # "GS024", Safe's "invalid contract signature", as hex in a revert's data
VALUE = 10**14  # 0.0001 ETH a transfer
FUND = 10**15  # 0.001 ETH


def log(*a):
    L.log(*a)


def artifact(path, name):
    return L.h2b(json.load(open(os.path.join(ROOT, "out", path, f"{name}.json")))["bytecode"]["object"])


def sign(index, digests):
    """Owner key `index`'s public key and its leanSPHINCS signatures of `digests` (bytes), from leanVM's signer"""
    if not TAG:
        raise SystemExit("PROTOCOL_KEY_TAG missing: source bench/bundlers/.env first")
    out = subprocess.run([SIGNER, "tagged", str(index)] + [L.b2h(d) for d in digests], capture_output=True, text=True,
                         env={**os.environ, "LEANSPHINCS_KEY_TAG": TAG})
    if out.returncode != 0:
        raise RuntimeError(L.redact(f"signer failed: {out.stderr.strip()[-400:]}"))
    doc = json.loads(out.stdout)
    sigs = [L.h2b(s["signature"]) for s in doc["signatures"]]
    assert all(len(s) == 7740 for s in sigs)
    return doc["key"], sigs


def signer_of(owner):
    ret = L.call(owner, "signer()")
    return dict(verifier=L.dec_addr(ret, 0), key=L.b2h(L.dec_word(ret, 1)), checker=L.dec_addr(ret, 2),
                updates=L.dec_uint(ret, 3))


def message_digest(owner, h):
    return L.dec_word(L.call(owner, "messageDigest(bytes32)", ["bytes32"], [h]))


def update_digest(owner, updates, verifier, key, checker):
    return L.dec_word(L.call(owner, "updateDigest(uint64,address,bytes32,address)",
                             ["uint256", "address", "bytes32", "address"], [updates, verifier, key, checker]))


def exec_calldata(t, blob):
    return L.calldata(EXEC_SIG, EXEC_TYPES, [t["to"], t["value"], L.h2b(t["data"]), t["operation"], t["safeTxGas"],
                                             t["baseGas"], t["gasPrice"], t["gasToken"], t["refundReceiver"], blob])


def refused(to, data, what):
    """eth_call that must revert with GS024; returns the node's message, redacted"""
    try:
        L.eth_call(to, data, sender=L.env("DEPLOYER_ADDRESS"))
    except L.RpcError as e:
        msg = str(e)
        assert GS024 in msg or "GS024" in msg, f"{what}: reverted, but not with GS024: {msg[:300]}"
        log(f"  {what}: refused (GS024)")
        return "GS024"
    raise AssertionError(f"{what}: accepted")


def transact(st, name, to, data, value=0, **extra):
    est = L.estimate(to, data, value)
    r = L.send(to, data, min(int(est * 1.2), L.MAX_TX_GAS), value)
    st["onchain"][name] = L.receipt_row(r, estimate=est, calldata_bytes=len(data), **extra)
    L.save(st)
    log(f"  {name}: gas {st['onchain'][name]['gas_used']}, tx {r['transactionHash']}")
    return r


def executed(r, safe):
    topic = L.b2h(keccak256(b"ExecutionSuccess(bytes32,uint256)"))
    return any(lg["topics"][0] == topic for lg in r["logs"] if lg["address"].lower() == safe.lower())


def transfer_tx(st, nonce):
    return L.safe_tx(L.env("DEPLOYER_ADDRESS"), value=VALUE, nonce=nonce)


# --- steps ---

def step_keys(st):
    st["keys"] = [sign(i, [])[0] for i in (0, 1)]
    log(f"  key 0 {st['keys'][0]}, key 1 {st['keys'][1]}")


def step_deploy(st):
    verifier = L.create2(SALT["verifier"], artifact("LeanSphincsProtocolVerifier.sol", "LeanSphincsProtocolVerifier"))
    implementation = L.create2(SALT["implementation"], artifact("ProtocolKeyOwner.sol", "ProtocolKeyOwner"))
    factory_init = artifact("ProtocolKeyOwnerFactory.sol", "ProtocolKeyOwnerFactory") + L.word(implementation)
    checker_init = artifact("TransientClaimChecker.sol", "TransientClaimChecker") + L.word(verifier)
    L._deploy(st, "deploy_verifier", SALT["verifier"], artifact("LeanSphincsProtocolVerifier.sol",
                                                                 "LeanSphincsProtocolVerifier"))
    L._deploy(st, "deploy_implementation", SALT["implementation"], artifact("ProtocolKeyOwner.sol", "ProtocolKeyOwner"))
    L._deploy(st, "deploy_factory", SALT["factory"], factory_init)
    L._deploy(st, "deploy_checker", SALT["checker"], checker_init)
    factory = L.create2(SALT["factory"], factory_init)
    checker = L.create2(SALT["checker"], checker_init)
    key0 = st["keys"][0]
    owner = L.dec_addr(L.call(factory, "predict(address,bytes32)", ["address", "bytes32"], [verifier, key0]))
    if not L.code_size(owner):
        transact(st, "deploy_owner", factory, L.calldata("deploy(address,bytes32)", ["address", "bytes32"],
                                                         [verifier, key0]), address=owner)
    st["contracts"] = dict(verifier=verifier, implementation=implementation, factory=factory, checker=checker,
                           owner=owner)
    s = signer_of(owner)
    assert (s["verifier"], s["key"], s["checker"], s["updates"]) == (verifier, key0, L.ZERO, 0), s
    st["contracts"]["owner_signer"] = s
    log(f"  contracts: {st['contracts']}")


def step_safe(st):
    owner = st["contracts"]["owner"]
    setup = L.selector("setup(address[],uint256,address,bytes,address,address,uint256,address)")
    head = (L.word(32 * 8) + L.word(1) + L.word(L.ZERO) + L.word(32 * 8 + 32 + 32) + L.word(L.FALLBACK_HANDLER)
            + L.word(L.ZERO) + L.word(0) + L.word(L.ZERO))
    initializer = setup + head + L.word(1) + L.word(owner) + L.word(0)
    salt_nonce = st.get("safe", {}).get("salt_nonce") or int.from_bytes(keccak256(L.h2b(owner)), "big") % 2**64
    cd = L.calldata("createProxyWithNonce(address,bytes,uint256)", ["address", "bytes", "uint256"],
                    [L.SAFE_L2, initializer, salt_nonce])
    safe = L.dec_addr(L.eth_call(L.SAFE_FACTORY, cd, sender=L.env("DEPLOYER_ADDRESS")))
    st["safe"] = dict(address=safe, salt_nonce=salt_nonce, singleton=L.SAFE_L2, version="1.4.1 (SafeL2)",
                      fallback_handler=L.FALLBACK_HANDLER, threshold=1, owners=[owner])
    L.save(st)
    if not L.code_size(safe):
        transact(st, "create_safe", L.SAFE_FACTORY, cd, address=safe)
    owners = L.call(safe, "getOwners()")
    assert L.dec_uint(owners, 1) == 1 and L.dec_addr(owners, 2) == owner
    assert L.dec_uint(L.call(safe, "getThreshold()")) == 1
    if "fund" not in st["onchain"]:
        transact(st, "fund", safe, b"", FUND, value_wei=FUND)
    log(f"  Safe {safe}, 1-of-1, owner {owner}")


def step_transfer(st):
    safe, owner = st["safe"]["address"], st["contracts"]["owner"]
    t = transfer_tx(st, 0)
    h = L.safe_tx_hash_onchain(safe, t)
    d = message_digest(owner, h)
    _, (sig,) = sign(0, [d])
    data = b"\x01" + sig
    ok = L.call(owner, "isValidSignature(bytes32,bytes)", ["bytes32", "bytes"], [h, data])[:4].hex()
    assert ok == L.MAGIC, f"the owner refuses key 0's signature: {ok}"
    blob = L.pack([(owner, data)])
    r = transact(st, "exec_transfer_signature", safe, exec_calldata(t, blob), safe_tx_hash=L.b2h(h),
                 owner_digest=L.b2h(d), signatures_bytes=len(blob))
    st["onchain"]["exec_transfer_signature"]["execution_success"] = executed(r, safe)
    assert executed(r, safe)
    t1 = transfer_tx(st, 1)
    st["checks"]["replay_at_nonce_1"] = refused(safe, exec_calldata(t1, blob), "the same signatures at nonce 1")


def step_message(st):
    safe, owner = st["safe"]["address"], st["contracts"]["owner"]
    text = b"Winterlock trial on Sepolia: a message signed by a leanSPHINCS key of the protocol's type"
    app_hash = keccak256(b"\x19Ethereum Signed Message:\n" + str(len(text)).encode() + text)
    safe_msg_hash = L.dec_word(L.call(L.FALLBACK_HANDLER, "getMessageHashForSafe(address,bytes)",
                                      ["address", "bytes"], [safe, app_hash]))
    d = message_digest(owner, safe_msg_hash)
    _, (sig,) = sign(0, [d])
    blob = L.pack([(owner, b"\x01" + sig)])
    got = L.call(safe, "isValidSignature(bytes32,bytes)", ["bytes32", "bytes"], [app_hash, blob])[:4].hex()
    assert got == L.MAGIC, got
    other = keccak256(b"another message")
    try:
        L.call(safe, "isValidSignature(bytes32,bytes)", ["bytes32", "bytes"], [other, blob])
        raise AssertionError("another message accepted")
    except L.RpcError as e:
        assert GS024 in str(e) or "GS024" in str(e), str(e)[:300]
    st["checks"]["message"] = dict(text=text.decode(), eip191_hash=L.b2h(app_hash), safe_message_hash=L.b2h(
        safe_msg_hash), safe_isValidSignature="0x" + got, another_message="GS024")
    log(f"  the Safe answers 0x{got} for the app's message (eth_call); another message: GS024")


def step_checker(st):
    c = st["contracts"]
    key0 = st["keys"][0]
    u = update_digest(c["owner"], 0, c["verifier"], key0, c["checker"])
    _, (sig,) = sign(0, [u])
    cd = L.calldata("update(address,bytes32,address,bytes,bytes)", ["address", "bytes32", "address", "bytes", "bytes"],
                    [c["verifier"], key0, c["checker"], b"\x01" + sig, b""])
    transact(st, "update_name_checker", c["owner"], cd, update_digest=L.b2h(u))
    s = signer_of(c["owner"])
    assert (s["key"], s["checker"], s["updates"]) == (key0, c["checker"], 1), s


def step_claim(st):
    safe, c = st["safe"]["address"], st["contracts"]
    key0 = st["keys"][0]
    t = transfer_tx(st, 1)
    h = L.safe_tx_hash_onchain(safe, t)
    d = message_digest(c["owner"], h)
    blob = L.pack([(c["owner"], b"\x02")])
    st["checks"]["claim_without_proof"] = refused(safe, exec_calldata(t, blob), "the claim without a proof")
    _, (sig,) = sign(0, [d])
    cd = L.calldata("proveAndCall(bytes32,bytes32,bytes,address,bytes)",
                    ["bytes32", "bytes32", "bytes", "address", "bytes"], [key0, d, sig, safe, exec_calldata(t, blob)])
    r = transact(st, "exec_transfer_claim", c["checker"], cd, safe_tx_hash=L.b2h(h), owner_digest=L.b2h(d),
                 signatures_bytes=len(blob))
    st["onchain"]["exec_transfer_claim"]["execution_success"] = executed(r, safe)
    assert executed(r, safe)


def step_replace(st):
    c = st["contracts"]
    key0, key1 = st["keys"]
    u = update_digest(c["owner"], 1, c["verifier"], key1, c["checker"])
    _, (by_old,) = sign(0, [u])
    _, (by_new,) = sign(1, [u])
    cd = L.calldata("update(address,bytes32,address,bytes,bytes)", ["address", "bytes32", "address", "bytes", "bytes"],
                    [c["verifier"], key1, c["checker"], b"\x01" + by_old, b"\x01" + by_new])
    transact(st, "update_replace_key", c["owner"], cd, update_digest=L.b2h(u))
    s = signer_of(c["owner"])
    assert (s["key"], s["checker"], s["updates"]) == (key1, c["checker"], 2), s
    predicted = L.dec_addr(L.call(c["factory"], "predict(address,bytes32)", ["address", "bytes32"],
                                  [c["verifier"], key0]))
    assert predicted == c["owner"]
    owners = L.call(st["safe"]["address"], "getOwners()")
    assert L.dec_addr(owners, 2) == c["owner"]
    log(f"  key 1 signs for {c['owner']}, still the Safe's owner")


def step_after(st):
    safe, owner = st["safe"]["address"], st["contracts"]["owner"]
    t = transfer_tx(st, 2)
    h = L.safe_tx_hash_onchain(safe, t)
    d = message_digest(owner, h)
    _, (old,) = sign(0, [d])
    st["checks"]["old_key_after_replacement"] = refused(safe, exec_calldata(t, L.pack([(owner, b"\x01" + old)])),
                                                        "key 0's signature after the replacement")
    _, (new,) = sign(1, [d])
    blob = L.pack([(owner, b"\x01" + new)])
    r = transact(st, "exec_transfer_new_key", safe, exec_calldata(t, blob), safe_tx_hash=L.b2h(h),
                 owner_digest=L.b2h(d), signatures_bytes=len(blob))
    st["onchain"]["exec_transfer_new_key"]["execution_success"] = executed(r, safe)
    assert executed(r, safe)


def step_balance(st):
    safe = st["safe"]["address"]
    st["balances_wei"] = {"deployer": L.balance(L.env("DEPLOYER_ADDRESS")), "safe": L.balance(safe)}
    st["safe"]["nonce_now"] = L.dec_uint(L.call(safe, "nonce()"))
    gas = sum(v.get("cost_wei", 0) for v in st["onchain"].values() if isinstance(v, dict))
    st["gas_cost_wei"] = gas
    log(f"  deployer {st['balances_wei']['deployer'] / 1e18:.6f} ETH, Safe {st['balances_wei']['safe'] / 1e18:.6f} "
        f"ETH, Safe nonce {st['safe']['nonce_now']}, gas paid {gas / 1e18:.9f} ETH")


STEPS = {"keys": step_keys, "deploy": step_deploy, "safe": step_safe, "transfer": step_transfer,
         "message": step_message, "checker": step_checker, "claim": step_claim, "replace": step_replace,
         "after": step_after, "balance": step_balance}
REPEATABLE = {"keys", "deploy", "safe", "message", "balance"}


def main():
    names = sys.argv[1:] or list(STEPS)
    st = L.load()
    st.setdefault("steps_done", [])
    st.setdefault("checks", {})
    st.pop("service", None)
    st.pop("keys_used", None)
    try:
        for name in names:
            if name in st["steps_done"] and name not in REPEATABLE:
                log(f"{name}: already done, skipped")
                continue
            log(f"{name}:")
            STEPS[name](st)
            if name not in st["steps_done"]:
                st["steps_done"].append(name)
            L.save(st)
    except Exception as e:  # never let a secret reach the terminal through a traceback message
        L.save(st)
        raise SystemExit(L.redact(f"{type(e).__name__}: {e}"))


if __name__ == "__main__":
    main()
