# Gas of two everyday transactions, measured by us

Ethereum mainnet fork at block 26,609,324 (2026-12-11 20:19 UTC), Osaka rules; anvil 1.10.1. Whole-transaction gasUsed from each receipt; median of three runs, all three in brackets when they differ. Method and caveats: README.md.

| Account | Send 0.01 ETH | Swap 100 USDC for WETH | Notes |
|---|---:|---:|---|
| EOA (reference) | 21,000 | 124,201 (124,195 / 124,201 / 124,201) | An ordinary account's own transaction; ECDSA, 65 B, in the transaction itself. |
| Safe, one ECDSA owner (reference) | 66,312 (66,324 / 66,312 / 66,312) | 165,113 (165,107 / 165,113 / 165,125) | SafeL2 v1.4.1, 1-of-1, the same release and setup as Winterlock's; ECDSA, 65 B, checked with ecrecover. The owner sends execTransaction itself, no refund. |
| Winterlock, bare | 180,739 (180,739 / 180,751 / 180,715) | 279,443 (279,437 / 279,491 / 279,443) | SafeL2 v1.4.1, 1-of-1, owner AdminOwner (second version). Hash-based one-time signature (WOTS, keccak) from a key tree of height 10: 1,832 B. A relayer sends execTransaction, no refund. |
| Winterlock, as the extension sends it | 191,278 (191,278 / 191,254 / 191,278) | 289,996 (290,026 / 289,996 / 289,996) | The same Safe and signature, with the refund fields the relayer quotes: the Safe repays the relayer's fee account in ETH. |
| safu | 336,080 (336,080 / 336,110 / 336,050) | 376,642 (376,642 / 376,636 / 376,812) | Safu 2.0.5 (Safe v1.5.0 with safu's changes), 1-of-1, one SafuOwner; its mainnet deployment. leanSPHINCS (leanVM b813e67), hash-based: 7,740 B. An account with no role sends execTransaction, no refund. |
| Ethlabs SimpleSphincsAccount | 339,850 (339,850 / 340,060 / 339,730) | 414,343 (414,273 / 414,363 / 414,343) | ERC-4337 account (EntryPoint v0.8), not a Safe. leanSPHINCS (EthLib f0e41b61), hash-based: 7,740 B plus a type byte. A bundler sends handleOps with one operation. |
| ZKNox hybrid account | 1,432,607 (1,434,757 / 1,432,607 / 1,428,002) | 1,525,524 (1,524,254 / 1,525,524 / 1,527,894) | ERC-4337 clone of ZKNOX_PQAccount7702 (EntryPoint v0.8), not a Safe. ECDSA and ML-DSA-44 (lattice) both sign: 2,420 B ML-DSA signature, carried with the 21,216 B expanded key; 24,032 B in all. A bundler sends handleOps with one operation. |
| PQ1 PQSmartWallet | 334,816 (334,816 / 334,852 / 334,768) | 432,009 (431,979 / 432,009 / 432,057) | ERC-4337 account (EntryPoint v0.6), not a Safe; its mainnet deployment. SPHINCS+ C10 (SHA-256), hash-based: 4,008 B (4,128 B wrapped). A bundler sends handleOps with one operation. |
| Safe + Ethereum Foundation leanSPHINCS signer adapter | not released | not released | no public code to measure |
| Ambire Ice | not released | not released | no public code to measure |
| Ledger | not released | not released | no public code to measure |

## Details

Signature: the bytes the account checks (for ZKNox, its signature field with the key in it). Floor: EIP-7623's minimum for the transaction's calldata, 21,000 + 10 per token (a zero byte is one token, any other byte four). A transaction pays the floor when its ordinary cost is lower.

| Account | Transaction | gasUsed (median) | Calldata | Signature | Floor | Pays the floor |
|---|---|---:|---:|---:|---:|---|
| EOA (reference) | send | 21,000 | 0 B | 65 B | 21,000 | yes |
| EOA (reference) | swap | 124,201 | 228 B | 65 B | 24,990 | no |
| Safe, one ECDSA owner (reference) | send | 66,312 | 484 B | 65 B | 28,780 to 28,810 | no |
| Safe, one ECDSA owner (reference) | swap | 165,113 | 740 B | 65 B | 32,930 to 32,960 | no |
| Winterlock, bare | send | 180,739 | 2,340 B | 1,832 B | 90,780 to 90,870 | no |
| Winterlock, bare | swap | 279,443 | 2,596 B | 1,832 B | 94,780 to 94,900 | no |
| Winterlock, as the extension sends it | send | 191,278 | 2,340 B | 1,832 B | 92,460 to 92,520 | no |
| Winterlock, as the extension sends it | swap | 289,996 | 2,596 B | 1,832 B | 96,520 to 96,610 | no |
| safu | send | 336,080 | 8,228 B | 7,740 B | 336,050 to 336,110 | yes |
| safu | swap | 376,642 | 8,484 B | 7,740 B | 340,200 to 340,410 | no |
| Ethlabs SimpleSphincsAccount | send | 339,850 | 8,452 B | 7,741 B | 339,730 to 340,060 | yes |
| Ethlabs SimpleSphincsAccount | swap | 414,343 | 8,708 B | 7,741 B | 343,970 to 344,180 | no |
| ZKNox hybrid account | send | 1,432,607 | 24,740 B | 24,032 B | 806,720 to 807,290 | no |
| ZKNox hybrid account | swap | 1,525,524 | 24,996 B | 24,032 B | 810,720 to 811,410 | no |
| PQ1 PQSmartWallet | send | 334,816 | 4,964 B | 4,128 B | 193,490 to 193,700 | no |
| PQ1 PQSmartWallet | swap | 432,009 | 5,220 B | 4,128 B | 197,610 to 197,790 | no |

- Winterlock, as the extension sends it, send: the Safe paid the fee account 200,000,000,009,694, 200,000,000,009,694, 200,000,000,009,694 wei.
- Winterlock, as the extension sends it, swap: the Safe paid the fee account 200,000,000,104,617, 200,000,000,104,623, 200,000,000,104,623 wei.
