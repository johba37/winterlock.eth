#!/usr/bin/env python3
"""Sepolia trial of the combined owner (docs/notes/combined-owner.md): a 1-of-1 Safe v1.4.1 (SafeL2) whose owner is a
CombinedOwner with a leanSphincs-f main key, a device, the main key's move to the protocol key type, and the resets.

  keys       the leanSphincs-f main key and two device keys, and protocol keys 0 and 1, of the trial's secret tag
  deploy     the adapter for the leanSphincs-f verifier, the owner's implementation and factory, the protocol key type's
             verifier (the protocol trial's, if deployed), and the owner of the main key
  safe       the Safe, funded with 0.001 ETH
  enrol      the main key's tree for the Safe (device 0, generation 0)
  transfer   nonce 0, by the main key's tree; the same signature refused at nonce 1
  device     the main key certifies the board's key as device 1; the board enrols its tree
  board      nonce 1, by the board's tree
  message    an app's message through the Safe's fallback handler, signed by the board's key (eth_call)
  keep       the main key moves to protocol key 0 and keeps what it certified: two signatures
  kept       nonce 2 by the board's tree and nonce 3 by the main key's tree, both made before the update
  reset      protocol key 0 resets (the same key): the main key's generation becomes 1, the board is revoked; a
             certificate of a second device that the key signed before the reset is refused after it (eth_call)
  ended      nonce 4: refused by the board's tree and by the main key's old tree (eth_call)
  renew      protocol key 0 enrols a tree of generation 1; nonce 4 by it
  leak       the case of a leaked main key: a reset to protocol key 1, which signs too; generation 2
  recover    nonce 5: refused by the main key's tree of generation 1 (eth_call); protocol key 1 enrols a tree of
             generation 2, and nonce 5 by it
  balance    balances and what the trial spent
Each transfer sends 0.0001 ETH back to the deployer. Each one-time key signs one SafeTx only (keys_used).

Keys: the leanSphincs-f keys and the trees derive from keccak256("winterlock.combined-trial" | PROTOCOL_KEY_TAG) in
CombinedSignerHelper on a LOCAL anvil; protocol keys 0 and 1 are the protocol trial's (bench/protocol/trial.py), from
leanVM's signer with the tag in its environment. PROTOCOL_KEY_TAG, the deployer's key and the Alchemy key are in
bench/bundlers/.env (git-ignored); none is printed, and none is put on a command line: transactions are signed in this
process (rawtx.py).

usage (from contracts/, after `forge build`, `forge build bench/combined/CombinedSignerHelper.sol`,
`cargo build --release` in tools/leansphincs-protocol/signer, and `set -a; . bench/bundlers/.env; set +a`):
  python3 bench/combined/trial.py [STEP ...]
State and results go to bench/combined/results-sepolia.json (git-ignored); a step that ran is skipped.
"""
import json
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "safe"))
sys.path.insert(0, HERE)
import live as L  # noqa: E402  bench/safe/live.py: encoding, JSON-RPC, receipts
import rawtx  # noqa: E402
from keccak import keccak256  # noqa: E402

ROOT = L.ROOT
L.RESULTS = os.environ.get("TRIAL_RESULTS") or os.path.join(HERE, "results-sepolia.json")
SIGNER = os.path.join(ROOT, "tools/leansphincs-protocol/signer/target/release/leansphincs-protocol-signer")
TAG = os.environ.get("PROTOCOL_KEY_TAG")
F_TAG = keccak256(b"winterlock.combined-trial" + TAG.encode()) if TAG else None
if TAG:
    L.SECRETS += [TAG, L.b2h(F_TAG)]

# Sepolia addresses of what this trial builds on (docs/decisions.md, "owners for leanSphincs-f")
F_VERIFIER = "0x12237e669217D01ab3257C641c86DadF5A273102"
# the D6 WOTS verifier (WotsVerifierD6) since 2026-12-07; Saturday's run used the shared one, 0x2721…410D
WOTS_PARAMS_D6 = 0x1AF00000418
SALT = dict(
    wots_d6=keccak256(b"Winterlock.wots-verifier-d6.v3"),
    adapter=keccak256(b"Winterlock.stateless-verifier-adapter.v1"),
    implementation=keccak256(b"Winterlock.combined-owner.implementation.v1"),
    factory=keccak256(b"Winterlock.combined-owner.factory.v1"),
    protocol_verifier=keccak256(b"Winterlock.protocol-trial.verifier.v1"),
)
EXEC_SIG = "execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)"
EXEC_TYPES = ["address", "uint256", "bytes", "uint256", "uint256", "uint256", "uint256", "address", "address", "bytes"]
UPDATE_SIG = "update(address,bytes32,address,bool,bytes,bytes)"
UPDATE_TYPES = ["address", "bytes32", "address", "uint256", "bytes", "bytes"]
ENROLL_SIG = "enroll(address,uint8,bytes32,uint8,uint64,bytes)"
ENROLL_TYPES = ["address", "uint256", "bytes32", "uint256", "uint256", "bytes"]
GS024 = "4753303234"  # "GS024", Safe's "invalid contract signature", as hex in a revert's data
INVALID_CERTIFICATE = keccak256(b"InvalidCertificate()")[:4].hex()
VALUE = 10**14  # 0.0001 ETH a transfer
FUND = 10**15  # 0.001 ETH
ANVIL_PORT = 8553
BOARD = 1
LAPTOP = 2


def log(*a):
    L.log(*a)


def artifact(path, name):
    return L.h2b(json.load(open(os.path.join(ROOT, "out", path, f"{name}.json")))["bytecode"]["object"])


# --- the local signer (anvil) and leanVM's signer ---

class Helper:
    """CombinedSignerHelper on a local anvil; the tag goes in eth_call data to 127.0.0.1 only"""

    def __init__(self):
        self.url = f"http://127.0.0.1:{ANVIL_PORT}"
        self.proc = subprocess.Popen(["anvil", "--port", str(ANVIL_PORT), "--disable-block-gas-limit",
                                      "--disable-code-size-limit", "--silent"],
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            for _ in range(100):
                try:
                    L.rpc(self.url, "eth_chainId", [], timeout=2)
                    break
                except Exception:
                    time.sleep(0.2)
            acct = L.rpc(self.url, "eth_accounts", [])[0]
            code = json.load(open(os.path.join(ROOT, "out/CombinedSignerHelper.sol/CombinedSignerHelper.json")))
            txh = L.rpc(self.url, "eth_sendTransaction", [{"from": acct, "data": code["bytecode"]["object"],
                                                           "gas": hex(30_000_000)}])
            receipt = None
            for _ in range(100):
                receipt = L.rpc(self.url, "eth_getTransactionReceipt", [txh])
                if receipt:
                    break
                time.sleep(0.2)
            assert receipt and int(receipt["status"], 16) == 1, "helper deployment failed"
            self.helper = receipt["contractAddress"]
        except BaseException:
            self.close()
            raise

    def close(self):
        self.proc.terminate()
        self.proc.wait()

    def _call(self, sig, types, values):
        return L.eth_call(self.helper, L.calldata(sig, ["bytes32"] + types, [F_TAG] + values), url=self.url,
                          gas=L.HELPER_GAS)

    def public_key(self, label):
        return L.b2h(L.dec_word(self._call("publicKey(bytes32,string)", ["bytes"], [label.encode()])))

    def sign(self, label, digest):
        return L.dec_bytes(self._call("sign(bytes32,string,bytes32)", ["bytes", "bytes32"], [label.encode(), digest]))

    def tree(self, label, device, generation, safe, start, seed):
        ret = self._call("tree(bytes32,string,uint8,uint16,uint256,address,uint64,uint128)",
                         ["bytes", "uint256", "uint256", "uint256", "address", "uint256", "uint256"],
                         [label.encode(), device, generation, L.CHAIN_ID, safe, start, seed])
        return L.dec_word(ret, 0), L.dec_uint(ret, 1)

    def tx_signature(self, label, device, generation, safe, start, seed, slot, words):
        ret = self._call(
            "txSignature(bytes32,string,uint8,uint16,uint256,address,uint64,uint128,uint256,bytes32[10])",
            ["bytes", "uint256", "uint256", "uint256", "address", "uint256", "uint256", "uint256", "bytes32[10]"],
            [label.encode(), device, generation, L.CHAIN_ID, safe, start, seed, slot, words])
        return L.dec_bytes(ret, 0), L.dec_word(ret, 1)


_helper = None


def helper():
    global _helper
    if _helper is None:
        if not TAG:
            raise SystemExit("PROTOCOL_KEY_TAG missing: source bench/bundlers/.env first")
        log("  starting the local signer (anvil)")
        _helper = Helper()
    return _helper


def protocol_sign(digests, index=0):
    """Protocol key `index`'s public key and its signatures of `digests` as the owner takes them: [0x01][signature]"""
    if not TAG:
        raise SystemExit("PROTOCOL_KEY_TAG missing: source bench/bundlers/.env first")
    out = subprocess.run([SIGNER, "tagged", str(index)] + [L.b2h(d) for d in digests], capture_output=True, text=True,
                         env={**os.environ, "LEANSPHINCS_KEY_TAG": TAG})
    if out.returncode != 0:
        raise RuntimeError(L.redact(f"signer failed: {out.stderr.strip()[-400:]}"))
    doc = json.loads(out.stdout)
    sigs = [b"\x01" + L.h2b(s["signature"]) for s in doc["signatures"]]
    assert all(len(s) == 7741 for s in sigs)
    return doc["key"], sigs


# --- the owner, the Safe ---

def main_key(owner):
    ret = L.call(owner, "mainKey()")
    return dict(verifier=L.dec_addr(ret, 0), key=L.b2h(L.dec_word(ret, 1)), checker=L.dec_addr(ret, 2),
                updates=L.dec_uint(ret, 3), generation=L.dec_uint(ret, 4))


def device_of(owner, device):
    ret = L.call(owner, "devices(uint8)", ["uint256"], [device])
    return dict(verifier=L.dec_addr(ret, 0), key=L.b2h(L.dec_word(ret, 1)), generation=L.dec_uint(ret, 2),
                active=bool(L.dec_uint(ret, 3)))


def digest_of(owner, sig, types, values):
    return L.dec_word(L.call(owner, sig, types, values))


def update_digest(owner, verifier, key, checker, reset):
    updates = main_key(owner)["updates"]
    return digest_of(owner, "updateDigest(uint64,address,bytes32,address,bool)",
                     ["uint256", "address", "bytes32", "address", "uint256"],
                     [updates, verifier, key, checker, int(reset)])


def device_digest(owner, device, generation, verifier, key):
    """What the main key, at its current generation, signs to certify a device key"""
    return digest_of(owner, "deviceDigest(uint16,uint8,uint16,address,bytes32)",
                     ["uint256", "uint256", "uint256", "address", "bytes32"],
                     [main_key(owner)["generation"], device, generation, verifier, key])


def certify_calldata(device, generation, verifier, key, signature):
    return L.calldata("certifyDevice(uint8,uint16,address,bytes32,bytes)",
                      ["uint256", "uint256", "address", "bytes32", "bytes"],
                      [device, generation, verifier, key, signature])


def tree_seed(owner, safe, device, generation, start=0):
    return L.dec_uint(L.call(owner, "treeSeed(address,uint8,uint16,uint64)",
                             ["address", "uint256", "uint256", "uint256"], [safe, device, generation, start]))


def exec_calldata(t, blob):
    return L.calldata(EXEC_SIG, EXEC_TYPES, [t["to"], t["value"], L.h2b(t["data"]), t["operation"], t["safeTxGas"],
                                             t["baseGas"], t["gasPrice"], t["gasToken"], t["refundReceiver"], blob])


def transact(st, name, to, data, value=0, **extra):
    est = L.estimate(to, data, value)
    r = rawtx.send(to, data, min(int(est * 1.2), L.MAX_TX_GAS), value)
    st["onchain"][name] = L.receipt_row(r, estimate=est, calldata_bytes=len(data), **extra)
    L.save(st)
    log(f"  {name}: gas {st['onchain'][name]['gas_used']}, calldata {len(data)} bytes, tx {r['transactionHash']}")
    return r


def deploy(st, name, salt, init):
    """Through the deterministic deployment proxy, as bench/safe/live.py's _deploy, but signed here"""
    addr = L.create2(salt, init)
    if L.code_size(addr):
        log(f"  {name}: already deployed at {addr}")
        st["onchain"].setdefault(name, {"address": addr, "note": "already deployed"})
        return addr
    data = salt + init
    est = L.estimate(L.PROXY, data)
    gas = min(int(est * 1.05), L.MAX_TX_GAS)
    log(f"  {name}: estimate {est}, gas limit {gas}")
    r = rawtx.send(L.PROXY, data, gas)
    assert L.code_size(addr), f"{name}: no code at {addr} after deployment"
    st["onchain"][name] = L.receipt_row(r, address=addr, estimate=est, runtime_bytes=L.code_size(addr))
    L.save(st)
    log(f"  {name}: deployed at {addr}, gas {st['onchain'][name]['gas_used']}, tx {r['transactionHash']}")
    return addr


def executed(r, safe):
    topic = L.b2h(keccak256(b"ExecutionSuccess(bytes32,uint256)"))
    return any(lg["topics"][0] == topic for lg in r["logs"] if lg["address"].lower() == safe.lower())


def refused(to, data, what):
    """eth_call that must revert with GS024"""
    try:
        L.eth_call(to, data, sender=L.env("DEPLOYER_ADDRESS"))
    except L.RpcError as e:
        msg = str(e)
        assert GS024 in msg or "GS024" in msg, f"{what}: reverted, but not with GS024: {msg[:300]}"
        log(f"  {what}: refused (GS024)")
        return "GS024"
    raise AssertionError(f"{what}: accepted")


def rejected(to, data, selector, what):
    """eth_call that must revert with the owner's error `selector` (hex, 4 bytes)"""
    try:
        L.eth_call(to, data, sender=L.env("DEPLOYER_ADDRESS"))
    except L.RpcError as e:
        msg = str(e)
        assert selector in msg, f"{what}: reverted, but not with 0x{selector}: {msg[:300]}"
        log(f"  {what}: refused (0x{selector})")
        return "0x" + selector
    raise AssertionError(f"{what}: accepted")


def sign_transfer(st, tree_name, nonce):
    """A transfer at `nonce` signed by the tree `tree_name` (st["trees"]), slot 0; each key signs one SafeTx only"""
    safe, owner = st["safe"]["address"], st["contracts"]["owner"]
    tr = st["trees"][tree_name]
    t = L.safe_tx(L.env("DEPLOYER_ADDRESS"), value=VALUE, nonce=nonce)
    expected = L.safe_tx_hash_onchain(safe, t)
    key = f"{tree_name}:n{nonce}:s0"
    used = st["keys_used"].get(key)
    if used and used != L.b2h(expected):
        raise SystemExit(f"refused: key {key} already signed {used}; signing {L.b2h(expected)} would reuse it (D4)")
    st["keys_used"][key] = L.b2h(expected)
    L.save(st)
    data, h = helper().tx_signature(tr["label"], tr["device"], tr["generation"], safe, 0, int(tr["seed"]), 0,
                                    L.tx_words(t))
    assert h == expected, "helper's SafeTx hash differs from the Safe's"
    return t, h, L.pack([(owner, data)])


def run_transfer(st, name, tree_name, nonce):
    t, h, blob = sign_transfer(st, tree_name, nonce)
    r = transact(st, name, st["safe"]["address"], exec_calldata(t, blob), safe_tx_hash=L.b2h(h),
                 signatures_bytes=len(blob))
    st["onchain"][name]["execution_success"] = executed(r, st["safe"]["address"])
    assert executed(r, st["safe"]["address"])


def enrol(st, name, tree_name, label, device, generation, sign):
    """Builds the tree `tree_name`, has `sign` (digest -> key signature) certify it, and enrols it"""
    safe, owner = st["safe"]["address"], st["contracts"]["owner"]
    seed = tree_seed(owner, safe, device, generation)
    root, height = helper().tree(label, device, generation, safe, 0, seed)
    st.setdefault("trees", {})[tree_name] = dict(label=label, device=device, generation=generation, seed=str(seed),
                                                 root=L.b2h(root), height=height)
    d = digest_of(owner, "certificateDigest(address,uint8,uint16,bytes32,uint8,uint64)",
                  ["address", "uint256", "uint256", "bytes32", "uint256", "uint256"],
                  [safe, device, generation, root, height, 0])
    cd = L.calldata(ENROLL_SIG, ENROLL_TYPES, [safe, device, root, height, 0, sign(d)])
    transact(st, name, owner, cd, certificate_digest=L.b2h(d))
    ret = L.call(owner, "tree(address,uint8)", ["address", "uint256"], [safe, device])
    assert L.dec_word(ret, 0) == root and L.dec_uint(ret, 4) == generation


# --- steps ---

def step_keys(st):
    h = helper()
    pk, _ = protocol_sign([])
    pk1, _ = protocol_sign([], 1)
    st["keys"] = dict(main=h.public_key("main"), board=h.public_key("board"), laptop=h.public_key("laptop"),
                      protocol=pk, protocol1=pk1)
    log(f"  main {st['keys']['main']}, board {st['keys']['board']}, laptop {st['keys']['laptop']}, protocol key 0 "
        f"{pk}, protocol key 1 {pk1}")


def step_deploy(st):
    assert L.code_size(F_VERIFIER), f"no code at {F_VERIFIER}"
    params = WOTS_PARAMS_D6
    wots_verifier = deploy(st, "deploy_wots_d6", SALT["wots_d6"], artifact("WotsVerifierD6.sol", "WotsVerifierD6"))
    adapter = deploy(st, "deploy_adapter", SALT["adapter"],
                     artifact("StatelessVerifierAdapter.sol", "StatelessVerifierAdapter") + L.word(F_VERIFIER))
    impl_init = artifact("CombinedOwner.sol", "CombinedOwner") + L.encode(["uint256", "address"],
                                                                          [params, wots_verifier])
    implementation = deploy(st, "deploy_implementation", SALT["implementation"], impl_init)
    factory = deploy(st, "deploy_factory", SALT["factory"],
                     artifact("CombinedOwnerFactory.sol", "CombinedOwnerFactory") + L.word(implementation))
    protocol_verifier = deploy(st, "deploy_protocol_verifier", SALT["protocol_verifier"],
                               artifact("LeanSphincsProtocolVerifier.sol", "LeanSphincsProtocolVerifier"))
    main = st["keys"]["main"]
    owner = L.dec_addr(L.call(factory, "predict(address,bytes32)", ["address", "bytes32"], [adapter, main]))
    if not L.code_size(owner):
        transact(st, "deploy_owner", factory, L.calldata("deploy(address,bytes32)", ["address", "bytes32"],
                                                         [adapter, main]), address=owner)
    st["contracts"] = dict(wots_verifier=wots_verifier, adapter=adapter, implementation=implementation,
                           factory=factory, protocol_verifier=protocol_verifier, owner=owner, wots_params=str(params))
    m = main_key(owner)
    assert (m["verifier"], m["key"], m["updates"], m["generation"]) == (adapter, main, 0, 0), m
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
    if "fund" not in st["onchain"]:
        transact(st, "fund", safe, b"", FUND, value_wei=FUND)
    log(f"  Safe {safe}, 1-of-1, owner {owner}")


def step_enrol(st):
    enrol(st, "enrol_main", "main0", "main", 0, 0, lambda d: helper().sign("main", d))


def step_transfer(st):
    run_transfer(st, "transfer_main_tree", "main0", 0)
    t, h, blob = sign_transfer(st, "main0", 0)
    t1 = dict(t, nonce=1)
    st["checks"]["replay_at_nonce_1"] = refused(st["safe"]["address"], exec_calldata(t1, blob),
                                                "the same signature at nonce 1")


def step_device(st):
    owner = st["contracts"]["owner"]
    adapter, board = st["contracts"]["adapter"], st["keys"]["board"]
    d = device_digest(owner, BOARD, 1, adapter, board)
    transact(st, "certify_board", owner, certify_calldata(BOARD, 1, adapter, board, helper().sign("main", d)),
             device_digest=L.b2h(d))
    dev = device_of(owner, BOARD)
    assert (dev["verifier"], dev["key"], dev["generation"], dev["active"]) == (adapter, board, 1, True), dev
    enrol(st, "enrol_board", "board1", "board", BOARD, 1, lambda dg: helper().sign("board", dg))


def step_board(st):
    run_transfer(st, "transfer_board_tree", "board1", 1)


def step_message(st):
    safe, owner = st["safe"]["address"], st["contracts"]["owner"]
    text = b"Winterlock trial on Sepolia: a message signed by a device key of a combined owner"
    app_hash = keccak256(b"\x19Ethereum Signed Message:\n" + str(len(text)).encode() + text)
    safe_msg_hash = L.dec_word(L.call(L.FALLBACK_HANDLER, "getMessageHashForSafe(address,bytes)",
                                      ["address", "bytes"], [safe, app_hash]))
    generation = device_of(owner, BOARD)["generation"]
    d = digest_of(owner, "messageDigest(address,uint8,uint16,bytes32)", ["address", "uint256", "uint256", "bytes32"],
                  [safe, BOARD, generation, safe_msg_hash])
    data = b"\x02" + bytes([BOARD]) + L.h2b(safe) + keccak256(app_hash) + helper().sign("board", d)
    blob = L.pack([(owner, data)])
    got = L.call(safe, "isValidSignature(bytes32,bytes)", ["bytes32", "bytes"], [app_hash, blob])[:4].hex()
    assert got == L.MAGIC, got
    st["checks"]["message"] = dict(text=text.decode(), eip191_hash=L.b2h(app_hash),
                                   safe_message_hash=L.b2h(safe_msg_hash), signature_bytes=len(data),
                                   safe_isValidSignature="0x" + got)
    log(f"  the Safe answers 0x{got} for the app's message (eth_call), signed by the board's key ({len(data)} bytes)")


def step_keep(st):
    c = st["contracts"]
    pk = st["keys"]["protocol"]
    d = update_digest(c["owner"], c["protocol_verifier"], pk, L.ZERO, False)
    _, (new,) = protocol_sign([d])
    cd = L.calldata(UPDATE_SIG, UPDATE_TYPES, [c["protocol_verifier"], pk, L.ZERO, 0, helper().sign("main", d), new])
    transact(st, "update_keep", c["owner"], cd, update_digest=L.b2h(d))
    m = main_key(c["owner"])
    assert (m["verifier"], m["key"], m["updates"], m["generation"]) == (c["protocol_verifier"], pk, 1, 0), m
    assert device_of(c["owner"], BOARD)["active"]
    owners = L.call(st["safe"]["address"], "getOwners()")
    assert L.dec_addr(owners, 2) == c["owner"]
    log(f"  protocol key 0 is the main key of {c['owner']}, still the Safe's owner; the board is still active")


def step_kept(st):
    run_transfer(st, "transfer_board_tree_after_keep", "board1", 2)
    run_transfer(st, "transfer_main_tree_after_keep", "main0", 3)


def step_reset(st):
    c = st["contracts"]
    pk = st["keys"]["protocol"]
    d = update_digest(c["owner"], c["protocol_verifier"], pk, L.ZERO, True)
    # signed before the reset and never sent: a certificate of a second device
    laptop = st["keys"]["laptop"]
    unsent = device_digest(c["owner"], LAPTOP, 1, c["adapter"], laptop)
    _, (sig, unsent_sig) = protocol_sign([d, unsent])
    unsent_cd = certify_calldata(LAPTOP, 1, c["adapter"], laptop, unsent_sig)
    L.eth_call(c["owner"], unsent_cd, sender=L.env("DEPLOYER_ADDRESS"))  # it would count before the reset
    cd = L.calldata(UPDATE_SIG, UPDATE_TYPES, [c["protocol_verifier"], pk, L.ZERO, 1, sig, b""])
    transact(st, "update_reset", c["owner"], cd, update_digest=L.b2h(d))
    m = main_key(c["owner"])
    assert (m["key"], m["updates"], m["generation"]) == (pk, 2, 1), m
    dev = device_of(c["owner"], BOARD)
    assert not dev["active"] and dev["generation"] == 1, dev
    log("  the main key is at generation 1; the board is revoked")
    st["checks"]["unsent_certificate_after_reset"] = rejected(
        c["owner"], unsent_cd, INVALID_CERTIFICATE, "a device certificate signed before the reset, sent after it")


def step_ended(st):
    safe = st["safe"]["address"]
    for tree_name, what in (("board1", "the board's tree"), ("main0", "the main key's tree of generation 0")):
        t, _, blob = sign_transfer(st, tree_name, 4)
        st["checks"][f"{tree_name}_after_reset"] = refused(safe, exec_calldata(t, blob), f"nonce 4 by {what}")


def step_renew(st):
    pk_sign = lambda d: protocol_sign([d])[1][0]  # noqa: E731
    enrol(st, "enrol_main_protocol_key", "main1", "main", 0, 1, pk_sign)
    run_transfer(st, "transfer_main_tree_generation_1", "main1", 4)


def step_leak(st):
    c = st["contracts"]
    pk, pk1 = st["keys"]["protocol"], st["keys"]["protocol1"]
    d = update_digest(c["owner"], c["protocol_verifier"], pk1, L.ZERO, True)
    _, (old,) = protocol_sign([d])
    _, (new,) = protocol_sign([d], 1)
    cd = L.calldata(UPDATE_SIG, UPDATE_TYPES, [c["protocol_verifier"], pk1, L.ZERO, 1, old, new])
    transact(st, "update_reset_new_key", c["owner"], cd, update_digest=L.b2h(d))
    m = main_key(c["owner"])
    assert (m["key"], m["updates"], m["generation"]) == (pk1, 3, 2), m
    assert m["key"] != pk
    log("  protocol key 1 is the main key, at generation 2")


def step_recover(st):
    safe = st["safe"]["address"]
    t, _, blob = sign_transfer(st, "main1", 5)
    st["checks"]["main1_after_leak"] = refused(safe, exec_calldata(t, blob),
                                               "nonce 5 by the main key's tree of generation 1")
    enrol(st, "enrol_main_protocol_key_1", "main2", "main", 0, 2, lambda d: protocol_sign([d], 1)[1][0])
    run_transfer(st, "transfer_main_tree_generation_2", "main2", 5)


def step_balance(st):
    safe = st["safe"]["address"]
    st["balances_wei"] = {"deployer": L.balance(L.env("DEPLOYER_ADDRESS")), "safe": L.balance(safe)}
    st["safe"]["nonce_now"] = L.dec_uint(L.call(safe, "nonce()"))
    gas = sum(v.get("cost_wei", 0) for v in st["onchain"].values() if isinstance(v, dict))
    st["gas_cost_wei"] = gas
    log(f"  deployer {st['balances_wei']['deployer'] / 1e18:.6f} ETH, Safe {st['balances_wei']['safe'] / 1e18:.6f} "
        f"ETH, Safe nonce {st['safe']['nonce_now']}, gas paid {gas / 1e18:.9f} ETH")


STEPS = {"keys": step_keys, "deploy": step_deploy, "safe": step_safe, "enrol": step_enrol, "transfer": step_transfer,
         "device": step_device, "board": step_board, "message": step_message, "keep": step_keep, "kept": step_kept,
         "reset": step_reset, "ended": step_ended, "renew": step_renew, "leak": step_leak, "recover": step_recover,
         "balance": step_balance}
REPEATABLE = {"keys", "deploy", "safe", "message", "balance"}


def main():
    names = sys.argv[1:] or list(STEPS)
    st = L.load()
    st.setdefault("steps_done", [])
    st.setdefault("checks", {})
    st.setdefault("keys_used", {})
    st.pop("service", None)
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
    finally:
        if _helper is not None:
            _helper.close()


if __name__ == "__main__":
    main()
