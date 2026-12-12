"""results.md from raw/measurements.tsv and raw/fork.txt: per account and transaction, the median gasUsed of the runs
(all runs listed when they differ), then the details. Usage: python3 -I summarize.py RAW_DIR > results.md"""

import datetime
import statistics
import sys
from collections import defaultdict

# account id -> (name in the table, notes)
ACCOUNTS = {
    "eoa": (
        "EOA (reference)",
        "An ordinary account's own transaction; ECDSA, 65 B, in the transaction itself.",
    ),
    "safe_ecdsa": (
        "Safe, one ECDSA owner (reference)",
        "SafeL2 v1.4.1, 1-of-1, the same release and setup as Winterlock's; ECDSA, 65 B, checked with ecrecover. "
        "The owner sends execTransaction itself, no refund.",
    ),
    "winterlock_bare": (
        "Winterlock, bare",
        "SafeL2 v1.4.1, 1-of-1, owner AdminOwner (second version). Hash-based one-time signature (WOTS, keccak) from "
        "a key tree of height 10: 1,832 B. A relayer sends execTransaction, no refund.",
    ),
    "winterlock_ext": (
        "Winterlock, as the extension sends it",
        "The same Safe and signature, with the refund fields the relayer quotes: the Safe repays the relayer's fee "
        "account in ETH.",
    ),
    "safu": (
        "safu",
        "Safu 2.0.5 (Safe v1.5.0 with safu's changes), 1-of-1, one SafuOwner; its mainnet deployment. leanSPHINCS "
        "(leanVM b813e67), hash-based: 7,740 B. An account with no role sends execTransaction, no refund.",
    ),
    "ethlabs": (
        "Ethlabs SimpleSphincsAccount",
        "ERC-4337 account (EntryPoint v0.8), not a Safe. leanSPHINCS (EthLib f0e41b61), hash-based: 7,740 B plus a "
        "type byte. A bundler sends handleOps with one operation.",
    ),
    "zknox": (
        "ZKNox hybrid account",
        "ERC-4337 clone of ZKNOX_PQAccount7702 (EntryPoint v0.8), not a Safe. ECDSA and ML-DSA-44 (lattice) both "
        "sign: 2,420 B ML-DSA signature, carried with the 21,216 B expanded key; 24,032 B in all. A bundler sends "
        "handleOps with one operation.",
    ),
    "pq1": (
        "PQ1 PQSmartWallet",
        "ERC-4337 account (EntryPoint v0.6), not a Safe; its mainnet deployment. SPHINCS+ C10 (SHA-256), hash-based: "
        "4,008 B (4,128 B wrapped). A bundler sends handleOps with one operation.",
    ),
}

NOT_RELEASED = [
    "Safe + Ethereum Foundation leanSPHINCS signer adapter",
    "Ambire Ice",
    "Ledger",
]


def main(raw: str) -> None:
    fork = dict(line.rstrip("\n").split("=", 1) for line in open(f"{raw}/fork.txt") if "=" in line)
    runs = defaultdict(list)
    order = []
    for line in open(f"{raw}/measurements.tsv"):
        acct, name, rep, gas, status, ok, cd, sig, refund, txh, zeros, floor = line.rstrip("\n").split("\t")
        if acct not in order:
            order.append(acct)
        runs[(acct, name)].append(
            dict(
                gas=int(gas),
                status=int(status),
                ok=ok == "1",
                cd=int(cd),
                sig=sig,
                refund=int(refund),
                zeros=int(zeros),
                floor=int(floor),
            )
        )

    def median(acct, name):
        rs = runs[(acct, name)]
        return int(statistics.median(r["gas"] for r in rs))

    def cell(acct, name):
        rs = runs.get((acct, name))
        if not rs:
            return "not measured"
        if not all(r["status"] == 1 and r["ok"] for r in rs):
            return "FAILED"
        gs = [r["gas"] for r in rs]
        s = f"{median(acct, name):,}"
        if len(set(gs)) > 1:
            s += " (" + " / ".join(f"{g:,}" for g in gs) + ")"
        return s

    when = datetime.datetime.fromtimestamp(int(fork["block_time"]), datetime.timezone.utc)
    print("# Gas of two everyday transactions, measured by us")
    print()
    print(
        f"Ethereum mainnet fork at block {int(fork['block']):,} ({when:%Y-%m-%d %H:%M} UTC), "
        f"{fork['hardfork']} rules; {fork['anvil'].replace(' Version:', '')}. Whole-transaction gasUsed from each receipt; median of "
        "three runs, all three in brackets when they differ. Method and caveats: README.md."
    )
    print()
    print("| Account | Send 0.01 ETH | Swap 100 USDC for WETH | Notes |")
    print("|---|---:|---:|---|")
    for acct in order:
        title, notes = ACCOUNTS.get(acct, (acct, ""))
        print(f"| {title} | {cell(acct, 'send')} | {cell(acct, 'swap')} | {notes} |")
    for title in NOT_RELEASED:
        print(f"| {title} | not released | not released | no public code to measure |")
    print()
    print("## Details")
    print()
    print(
        "Signature: the bytes the account checks (for ZKNox, its signature field with the key in it). "
        "Floor: EIP-7623's minimum for the transaction's calldata, 21,000 + 10 per token (a zero byte is one "
        "token, any other byte four). A transaction pays the floor when its ordinary cost is lower."
    )
    print()
    print("| Account | Transaction | gasUsed (median) | Calldata | Signature | Floor | Pays the floor |")
    print("|---|---|---:|---:|---:|---:|---|")
    for acct in order:
        title, _ = ACCOUNTS.get(acct, (acct, ""))
        for name in ("send", "swap"):
            rs = runs.get((acct, name))
            if not rs:
                continue
            m = median(acct, name)
            r = rs[0]
            floors = {x["floor"] for x in rs}
            fl = f"{r['floor']:,}" if len(floors) == 1 else f"{min(floors):,} to {max(floors):,}"
            pays = all(x["gas"] == x["floor"] for x in rs)
            sig = f"{int(r['sig']):,} B" if r["sig"] else ""
            print(f"| {title} | {name} | {m:,} | {r['cd']:,} B | {sig} | {fl} | {'yes' if pays else 'no'} |")
    refunds = [(a, n) for (a, n), rs in runs.items() if any(x["refund"] for x in rs)]
    if refunds:
        print()
        for a, n in refunds:
            title, _ = ACCOUNTS.get(a, (a, ""))
            paid = ", ".join(f"{x['refund']:,}" for x in runs[(a, n)])
            print(f"- {title}, {n}: the Safe paid the fee account {paid} wei.")


if __name__ == "__main__":
    main(sys.argv[1])
