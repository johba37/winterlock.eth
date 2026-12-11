// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title AdminOwner
/// @notice A Safe owner with one admin key and three device slots, as the model in formal/owner defines it
///         (`Owner.Model`): the admin key only manages keys, the keys in the slots sign for Safes, and one counter
///         numbers every admin operation. Written so that a proof about its bytecode stays small: one block of
///         assembly, no internal functions, no loops, memory at fixed addresses, storage at keys built by addition
///         (no hashed mapping slots), every check its own branch, and STATICCALL as its only call.
///
///         The admin key comes from the member's recovery words. It signs nothing for a Safe. Its operations name
///         the owner's address and the operation's number, and no chain, so one signature applies on every chain
///         where the owner has the same address. Operation numbers start at 1; the first one is signed for number 1.
///
///         A device slot holds a device's key, or nothing. Its *setting* is the number of the admin operation that
///         filled it. A tree, a device's message and a transaction count only while the slot holds the setting they
///         were made under, so emptying or refilling a slot ends everything signed under its earlier setting.
///         An operation on a slot names the key it expects there, or none for an empty slot. When the slot holds
///         anything else, the operation uses up its number and changes nothing, so a device's screen can say "into
///         an empty slot" or "replaces key K" from the signed bytes alone and be right on every chain.
///
/// Storage. Every key is a number, not a hash, and a word holds at most one address or root and a few small numbers:
///     0  the admin key's verifier (high 20 bytes) and the counter: how many admin operations have been applied
///     1  the admin key
///     slot s = 1, 2, 3:    2s  its key's verifier (high 20 bytes) and its setting (0: empty)      2s + 1  its key
///     the tree of (safe, s), at 2^255 + 2^8 · safe + s:
///         root (high 24 bytes) | the setting it was enrolled under (3 bytes) | first nonce (4 bytes) | height (1 byte)
///   The counter stops at 2^24 - 1, so a setting fits in three bytes.
///
/// What the keys sign, each keccak256 over ABI words (`abi.encode`):
///     slot setting   SLOT_DOMAIN,    owner, number, slot, wasVerifier, wasKey, verifier, key     the admin key
///     update         UPDATE_DOMAIN,  owner, number, verifier, key, reset         the admin key, and a new key with it
///     tree           TREE_DOMAIN,    chainid, owner, safe, slot, setting, root, height, start     the slot's key
///     message        MESSAGE_DOMAIN, chainid, owner, safe, slot, setting, SafeMessage hash        the slot's key
///   A tree's public seed is the first 16 bytes of keccak256 over SEED_DOMAIN, chainid, owner, safe, slot, setting,
///   start. The domains are keccak256 of "Winterlock.owner.slot.v2", ".update.v1", ".tree.v1", ".message.v1" and
///   ".tree-seed.v1" (the slot's is v2 since it names the key expected in the slot).
///
/// A key's verifier is called with key | digest | signature, raw, and must return the word 1 (as
///   LeanSphincsFVerifier does, and as EIP-8141 calls a contract verifier). One-time signatures go to WotsVerifierD6
///   at its deterministic address.
///
/// Functions. The calldata is standard ABI; a `bytes` argument is read through its offset word. Every failure is a
///   revert without data. A key signature's length and the offset of a Safe signature are read as 32-bit numbers
///   (their higher bits are ignored), so no sum of positions wraps around; a transaction's signature has one exact
///   length. The Safe's word in a Safe signature must be an address: its high 12 bytes zero.
///     setSlot(uint256 slot, address wasVerifier, bytes32 wasKey, address verifier, bytes32 key, bytes signature)
///                                                               an admin operation: if the slot holds (wasVerifier,
///                                                               wasKey), or is empty and both are zero, it then holds
///                                                               the key, or with the zero key and verifier is empty;
///                                                               otherwise nothing changes
///     update(address verifier, bytes32 key, bool reset, bytes signature, bytes newSignature)
///                                                               an admin operation: another admin key (which signs the
///                                                               same digest as `newSignature`), and with `reset` every
///                                                               slot empty
///     enroll(address safe, uint256 slot, bytes32 root, uint256 height, uint256 start, bytes signature)
///                                                               the slot's key enrols a tree for a Safe: a root of 24
///                                                               bytes, 1 to 40 levels, a first nonce below 2^32
///     isValidSignature(bytes32 hash, bytes signature)           EIP-1271, as Safe v1.5.0 asks it
///     isValidSignature(bytes data, bytes signature)             as Safe up to v1.4.1 asks it: `data` is the 66 bytes
///                                                               Safe hashes, and hash = keccak256(data)
///   Both forms of isValidSignature return their own selector when the signature counts and revert otherwise.
///
/// A Safe signature, in words of 32 bytes:
///     transaction   [which: 0 or 1][slot][safe][SafeTx: ten words][one-time signature: 1,176 bytes][path: 24 · height]
///     message       [2][slot][safe][keccak256(message)][the slot key's signature]
///     approved      [3][any][safe][keccak256(message)]      counts when Safe.signedMessages(hash) is not zero
///   A transaction's nonce picks its one-time key: index (nonce - start) · 2 + which.
///
/// Deployment: one copy of this code per chain, and an ERC-1167 minimal proxy per member, whose creation code first
///   stores the first admin key and its verifier (words 0 and 1). With CREATE2 the proxy's address follows from that
///   key and is the same on every chain (script/DeployAdminOwner.s.sol). This code runs in the proxy's storage by
///   DELEGATECALL; called directly it has no admin key and accepts nothing. There is no other way to set the admin
///   key than `update`.
///
/// Reading the state: there are no view functions; read the storage words above (eth_getStorageAt).
///
/// @dev Status: second version. Since the first: an operation on a slot names the key it expects; the length of
///      a slot key's signature of a Safe message is read as a 32-bit number (issue #45); the Safe's word in a Safe
///      signature must be an address. formal/owner-evm proves in Lean that every successful call of these bytes is a
///      step of the model in formal/owner, or a query that counts in it, on Prague to BPO2 (not Amsterdam), assuming
///      the model accepts what the verifier contracts accept; see its README for the exact statement and what it
///      leaves out. On Sepolia for tests, not on mainnet. Unaudited.
contract AdminOwner {
    fallback() external {
        assembly {
            // ---- setSlot(uint256 slot, address wasVerifier, bytes32 wasKey, address verifier, bytes32 key, bytes sig) ----
            if eq(shr(224, calldataload(0)), 0x8acdb3b6) {
                let slot := calldataload(4)
                if iszero(lt(sub(slot, 1), 3)) { revert(0, 0) }
                // the key the operation expects in the slot, and the key it puts there. "Empty" is the zero key with
                // the zero verifier
                let wasVerifier := and(calldataload(36), 0xffffffffffffffffffffffffffffffffffffffff)
                let wasKey := calldataload(68)
                if lt(wasKey, iszero(iszero(wasVerifier))) { revert(0, 0) }
                let verifier := and(calldataload(100), 0xffffffffffffffffffffffffffffffffffffffff)
                let key := calldataload(132)
                if lt(key, iszero(iszero(verifier))) { revert(0, 0) }
                // word 0: the admin key's verifier and the counter
                let w := sload(0)
                let num := add(and(w, 0xffffff), 1)
                if gt(num, 0xffffff) { revert(0, 0) }

                // the digest: SLOT_DOMAIN, owner, number, slot, wasVerifier, wasKey, verifier, key
                mstore(0x00, 0xe08121938a3990a04d2dcd90d2c7926d8a0c03277465ab70f93c6d2b17d682e4)
                mstore(0x20, address())
                mstore(0x40, num)
                mstore(0x60, slot)
                mstore(0x80, wasVerifier)
                mstore(0xa0, wasKey)
                mstore(0xc0, verifier)
                mstore(0xe0, key)
                // to the admin key's verifier: key | digest | signature
                mstore(0x120, keccak256(0x00, 0x100))
                mstore(0x100, sload(1))
                let p := add(calldataload(164), 4)
                let n := and(calldataload(p), 0xffffffff)
                calldatacopy(0x140, add(p, 0x20), n)
                let ok := staticcall(gas(), shr(96, w), 0x100, add(n, 0x40), 0x00, 0x20)
                if iszero(ok) { revert(0, 0) }
                if iszero(eq(returndatasize(), 0x20)) { revert(0, 0) }
                if iszero(eq(mload(0x00), 1)) { revert(0, 0) }

                // the counter is the low three bytes of word 0, and below 2^24 - 1 here
                sstore(0, add(w, 1))
                // the slot's word: its key's verifier and its setting. The slot is empty when the setting is 0, and
                // its key word counts only when it is not (a reset clears the setting alone)
                let a := sload(shl(1, slot))
                let held := iszero(iszero(and(a, 0xffffff)))
                // as expected: empty for the zero key; otherwise not empty, with that verifier and key
                if iszero(
                    and(
                        eq(held, iszero(iszero(wasKey))),
                        or(iszero(held), and(eq(shr(96, a), wasVerifier), eq(sload(add(shl(1, slot), 1)), wasKey)))
                    )
                ) {
                    // the number is used, nothing else changes.
                    // SlotUnchanged(uint256 indexed number, uint256 indexed slot, address wasVerifier, bytes32 wasKey)
                    mstore(0x00, wasVerifier)
                    mstore(0x20, wasKey)
                    log3(0x00, 0x40, 0x5cbf6422d0c78faaafac8da94003dcb54f8309868b583dd17b60dfb0f338b9af, num, slot)
                    stop()
                }
                // the slot: its verifier and its setting (this operation's number, or 0 for empty), and its key
                sstore(shl(1, slot), add(shl(96, verifier), mul(num, iszero(iszero(key)))))
                sstore(add(shl(1, slot), 1), key)
                // SlotSet(uint256 indexed number, uint256 indexed slot, address verifier, bytes32 key)
                mstore(0x00, verifier)
                mstore(0x20, key)
                log3(0x00, 0x40, 0x3b83d71d7d43ed9435505c54e41c15e4ba73d990d12dcbc0c30067e048c2e946, num, slot)
                stop()
            }

            // -------- update(address verifier, bytes32 key, bool reset, bytes signature, bytes newSignature) --------
            if eq(shr(224, calldataload(0)), 0xa272d2cb) {
                let verifier := and(calldataload(4), 0xffffffffffffffffffffffffffffffffffffffff)
                let key := calldataload(36)
                let reset := iszero(iszero(calldataload(68)))
                // word 0: the admin key's verifier and the counter; word 1: the admin key
                let w := sload(0)
                let adminKey := sload(1)
                let num := add(and(w, 0xffffff), 1)
                if gt(num, 0xffffff) { revert(0, 0) }

                // the digest: UPDATE_DOMAIN, owner, number, verifier, key, reset
                mstore(0x00, 0x063e6325ca3bcc3aa2243aab7d437c235d02f6987f2aaa720d0c12cc17633a00)
                mstore(0x20, address())
                mstore(0x40, num)
                mstore(0x60, verifier)
                mstore(0x80, key)
                mstore(0xa0, reset)
                // to the admin key's verifier: key | digest | signature
                mstore(0xe0, keccak256(0x00, 0xc0))
                mstore(0xc0, adminKey)
                let p := add(calldataload(100), 4)
                let n := and(calldataload(p), 0xffffffff)
                calldatacopy(0x100, add(p, 0x20), n)
                let ok := staticcall(gas(), shr(96, w), 0xc0, add(n, 0x40), 0x00, 0x20)
                if iszero(ok) { revert(0, 0) }
                if iszero(eq(returndatasize(), 0x20)) { revert(0, 0) }
                if iszero(eq(mload(0x00), 1)) { revert(0, 0) }

                // another key signs the same digest, through its own verifier
                if iszero(and(eq(verifier, shr(96, w)), eq(key, adminKey))) {
                    mstore(0xc0, key)
                    p := add(calldataload(132), 4)
                    n := and(calldataload(p), 0xffffffff)
                    calldatacopy(0x100, add(p, 0x20), n)
                    ok := staticcall(gas(), verifier, 0xc0, add(n, 0x40), 0x00, 0x20)
                    if iszero(ok) { revert(0, 0) }
                    if iszero(eq(returndatasize(), 0x20)) { revert(0, 0) }
                    if iszero(eq(mload(0x00), 1)) { revert(0, 0) }
                }

                sstore(0, add(shl(96, verifier), num))
                sstore(1, key)
                // a reset empties every slot
                if reset {
                    sstore(2, 0)
                    sstore(4, 0)
                    sstore(6, 0)
                }
                // Updated(uint256 indexed number, address verifier, bytes32 key, bool reset)
                mstore(0x00, verifier)
                mstore(0x20, key)
                mstore(0x40, reset)
                log2(0x00, 0x60, 0x1a8a478ecd77da4ea05157bbce807308bdcef52507bae5d7af9403d7a876619a, num)
                stop()
            }

            // -- enroll(address safe, uint256 slot, bytes32 root, uint256 height, uint256 start, bytes signature) --
            if eq(shr(224, calldataload(0)), 0x811adf4f) {
                let safe := and(calldataload(4), 0xffffffffffffffffffffffffffffffffffffffff)
                let slot := calldataload(36)
                if iszero(lt(sub(slot, 1), 3)) { revert(0, 0) }
                // what a tree's word holds: a root of 24 bytes, 1 to 40 levels (the one-time verifier puts no bound on
                // a path's length), a first nonce below 2^32
                if and(calldataload(68), 0xffffffffffffffff) { revert(0, 0) }
                if iszero(lt(sub(calldataload(100), 1), 40)) { revert(0, 0) }
                if shr(32, calldataload(132)) { revert(0, 0) }
                // the slot's word: its key's verifier and its setting
                let a := sload(shl(1, slot))
                let setting := and(a, 0xffffff)
                if iszero(setting) { revert(0, 0) }
                let t := add(add(shl(255, 1), shl(8, safe)), slot)
                // within one setting a tree's first nonce only grows
                let old := sload(t)
                if eq(and(shr(40, old), 0xffffff), setting) {
                    if iszero(gt(calldataload(132), and(shr(8, old), 0xffffffff))) { revert(0, 0) }
                }

                // the digest: TREE_DOMAIN, chainid, owner, safe, slot, setting, root, height, start
                mstore(0x00, 0x30af24ad8fc6629885e3754df8208ea74d61a763c4c53ddf7a188ca391b7ded4)
                mstore(0x20, chainid())
                mstore(0x40, address())
                mstore(0x60, safe)
                mstore(0x80, slot)
                mstore(0xa0, setting)
                mstore(0xc0, calldataload(68))
                mstore(0xe0, calldataload(100))
                mstore(0x100, calldataload(132))
                // to the slot key's verifier: key | digest | signature
                mstore(0x140, keccak256(0x00, 0x120))
                mstore(0x120, sload(add(shl(1, slot), 1)))
                let p := add(calldataload(164), 4)
                let n := and(calldataload(p), 0xffffffff)
                calldatacopy(0x160, add(p, 0x20), n)
                let ok := staticcall(gas(), shr(96, a), 0x120, add(n, 0x40), 0x00, 0x20)
                if iszero(ok) { revert(0, 0) }
                if iszero(eq(returndatasize(), 0x20)) { revert(0, 0) }
                if iszero(eq(mload(0x00), 1)) { revert(0, 0) }

                // the tree's word: root | setting | start | height
                sstore(
                    t,
                    add(calldataload(68), add(shl(40, setting), add(shl(8, calldataload(132)), calldataload(100))))
                )
                // Enrolled(address indexed safe, uint256 indexed slot, uint256 setting, bytes32 root, uint256 height,
                // uint256 start)
                mstore(0x00, setting)
                mstore(0x20, calldataload(68))
                mstore(0x40, calldataload(100))
                mstore(0x60, calldataload(132))
                log3(0x00, 0x80, 0x6b9723aa1855fcd5770278737a4404a9c39f911b778d64622b89874340bc73ac, safe, slot)
                stop()
            }

            // ---- isValidSignature(bytes32 hash, bytes signature), isValidSignature(bytes data, bytes signature) ----
            let hash := calldataload(4)
            if iszero(eq(shr(224, calldataload(0)), 0x1626ba7e)) {
                if iszero(eq(shr(224, calldataload(0)), 0x20c13b0b)) { revert(0, 0) }
                // the legacy form: `hash` is where `data` starts. Safe passes the 66 bytes it hashes
                if iszero(eq(calldataload(add(hash, 4)), 0x42)) { revert(0, 0) }
                calldatacopy(0x00, add(hash, 0x24), 0x42)
                hash := keccak256(0x00, 0x42)
            }
            // b: where the signature's bytes start; their length is the word before. Its words: kind, slot, safe, ...
            // The offset is cut to 32 bits, so no position below wraps around
            let b := add(and(calldataload(36), 0xffffffff), 0x24)
            // the Safe: an address, its word's high 12 bytes zero
            let safe := calldataload(add(b, 0x40))
            if shr(160, safe) { revert(0, 0) }

            // ---- a SafeMessage: [2 or 3][slot][safe][keccak256(message)], then for 2 the slot key's signature ----
            if gt(calldataload(b), 1) {
                if gt(calldataload(b), 3) { revert(0, 0) }
                // `hash` is Safe's hash of SafeMessage(message): keccak256(0x1901 | domain separator | struct hash)
                mstore(0x00, 0x60b3cbf8b4a223d68d641b3b6ddf9a298e7f33710cf3d3a9d1146b5a6150fbca)
                mstore(0x20, calldataload(add(b, 0x60)))
                mstore(0x80, keccak256(0x00, 0x40))
                mstore(0x00, 0x47e79534a245952e8b16893a336b85a3d9ea9fa8c573f3d803afb92a79469218)
                mstore(0x20, chainid())
                mstore(0x40, safe)
                mstore(0x60, keccak256(0x00, 0x60))
                mstore(0x40, 0x1901)
                if iszero(eq(keccak256(0x5e, 0x42), hash)) { revert(0, 0) }

                if eq(calldataload(b), 3) {
                    // approved on-chain: Safe.signedMessages(hash) is not zero
                    mstore(0x00, 0x5ae6bd37)
                    mstore(0x20, hash)
                    let ok := staticcall(gas(), safe, 0x1c, 0x24, 0x00, 0x20)
                    if iszero(ok) { revert(0, 0) }
                    if iszero(eq(returndatasize(), 0x20)) { revert(0, 0) }
                    if iszero(mload(0x00)) { revert(0, 0) }
                    mstore(0x00, and(calldataload(0), shl(224, 0xffffffff)))
                    return(0x00, 0x20)
                }

                // signed by the slot's key, for the slot's setting
                let slot := calldataload(add(b, 0x20))
                if iszero(lt(sub(slot, 1), 3)) { revert(0, 0) }
                // the slot's word: its key's verifier and its setting
                let a := sload(shl(1, slot))
                if iszero(and(a, 0xffffff)) { revert(0, 0) }
                // the signature's length, as a 32-bit number: four words, then the slot key's signature
                let n := and(calldataload(sub(b, 0x20)), 0xffffffff)
                if lt(n, 0x80) { revert(0, 0) }
                // the digest: MESSAGE_DOMAIN, chainid, owner, safe, slot, setting, hash
                mstore(0x00, 0x8160f159f7e9b3a2b056683d91123182ba9a8aaad7545487da29f367ce66e11a)
                mstore(0x20, chainid())
                mstore(0x40, address())
                mstore(0x60, safe)
                mstore(0x80, slot)
                mstore(0xa0, and(a, 0xffffff))
                mstore(0xc0, hash)
                // to the slot key's verifier: key | digest | signature
                mstore(0x100, keccak256(0x00, 0xe0))
                mstore(0xe0, sload(add(shl(1, slot), 1)))
                calldatacopy(0x120, add(b, 0x80), sub(n, 0x80))
                let ok := staticcall(gas(), shr(96, a), 0xe0, sub(n, 0x40), 0x00, 0x20)
                if iszero(ok) { revert(0, 0) }
                if iszero(eq(returndatasize(), 0x20)) { revert(0, 0) }
                if iszero(eq(mload(0x00), 1)) { revert(0, 0) }
                mstore(0x00, and(calldataload(0), shl(224, 0xffffffff)))
                return(0x00, 0x20)
            }

            // ---- a transaction: [which][slot][safe][SafeTx: ten words][one-time signature][path] ----
            let slot := calldataload(add(b, 0x20))
            if iszero(lt(sub(slot, 1), 3)) { revert(0, 0) }
            let setting := and(sload(shl(1, slot)), 0xffffff)
            if iszero(setting) { revert(0, 0) }
            // the tree's word: root | setting | start | height
            let tree := sload(add(add(shl(255, 1), shl(8, safe)), slot))
            // the Safe's tree for this slot was enrolled under the setting the slot holds
            if iszero(eq(and(shr(40, tree), 0xffffff), setting)) { revert(0, 0) }
            let height := and(tree, 0xff)
            // 13 words, 1,176 bytes of one-time signature, 24 bytes of path a level
            if iszero(eq(calldataload(sub(b, 0x20)), add(1592, mul(24, height)))) { revert(0, 0) }

            // `hash` is Safe's hash of the transaction: keccak256(0x1901 | domain separator | struct hash)
            mstore(0x00, 0xbb8310d486368db6bd6f849402fdd73ad53d316b5a4b2644ad6efe0f941286d8)
            calldatacopy(0x20, add(b, 0x60), 0x140)
            mstore(0x80, keccak256(0x00, 0x160))
            mstore(0x00, 0x47e79534a245952e8b16893a336b85a3d9ea9fa8c573f3d803afb92a79469218)
            mstore(0x20, chainid())
            mstore(0x40, safe)
            mstore(0x60, keccak256(0x00, 0x60))
            mstore(0x40, 0x1901)
            if iszero(eq(keccak256(0x5e, 0x42), hash)) { revert(0, 0) }

            // the tree covers the transaction's nonce (the SafeTx's tenth word): 2^(height - 1) nonces from start
            let start := and(shr(8, tree), 0xffffffff)
            if lt(calldataload(add(b, 0x180)), start) { revert(0, 0) }
            let rel := sub(calldataload(add(b, 0x180)), start)
            // a height of 0 covers nothing: the shift is then 2^256 - 1 and gives 0
            if iszero(lt(rel, shl(sub(height, 1), 1))) { revert(0, 0) }

            // the tree's public seed: SEED_DOMAIN, chainid, owner, safe, slot, setting, start; its first 16 bytes
            mstore(0x00, 0xba0d94f19c4cc5429620f39e1db22c4fb0319ee24dace11b05e78316fb092eeb)
            mstore(0x20, chainid())
            mstore(0x40, address())
            mstore(0x60, safe)
            mstore(0x80, slot)
            mstore(0xa0, setting)
            mstore(0xc0, start)
            // computeRoot(params, seed, keyIndex, message, signature), from 0x1c
            mstore(0x40, shr(128, keccak256(0x00, 0xe0)))
            mstore(0x00, 0x1a926dff)
            // WOTS parameter set D6
            mstore(0x20, 0x1af00000418)
            mstore(0x60, add(shl(1, rel), calldataload(b)))
            mstore(0x80, hash)
            mstore(0xa0, 0xa0)
            mstore(0xc0, sub(calldataload(sub(b, 0x20)), 0x1a0))
            calldatacopy(0xe0, add(b, 0x1a0), sub(calldataload(sub(b, 0x20)), 0x1a0))
            // WotsVerifierD6, at its address through the deterministic deployment proxy
            let ok :=
                staticcall(
                    gas(),
                    0xE26788f72565bFf28a5Cc7a34a82585203E8e6d2,
                    0x1c,
                    sub(calldataload(sub(b, 0x20)), 0xdc),
                    0x00,
                    0x20
                )
            if iszero(ok) { revert(0, 0) }
            if iszero(eq(returndatasize(), 0x20)) { revert(0, 0) }
            // the verifier returns 0 for a signature that misses its target sum
            if iszero(mload(0x00)) { revert(0, 0) }
            if iszero(eq(mload(0x00), and(tree, not(0xffffffffffffffff)))) { revert(0, 0) }
            mstore(0x00, and(calldataload(0), shl(224, 0xffffffff)))
            return(0x00, 0x20)
        }
    }
}
