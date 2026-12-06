// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IClaimChecker} from "./IClaimChecker.sol";
import {ProofCheck} from "./ProofCheck.sol";

/// @title ProtocolKeyOwner
/// @notice A Safe owner (an EIP-1271 contract owner, signature type v = 0) whose key is of a protocol key type, such
///         as the leanSPHINCS of EIP-8141's LEANSPHINCS_VERIFIER: one key and one address, before the fork and after.
///
///         The signer is a key with its verifier, as a proof frame's claim names them, and optionally a checker:
///         - Before the fork, a contract verifier checks the key's signature (LeanSphincsProtocolVerifier for
///           leanVM's leanSPHINCS). That path stays after the fork, for checks outside a transaction (a login, an
///           order a website checks), which no claim answers.
///         - After the fork, the key can name a checker (IClaimChecker), a contract deployed then that asks HASCLAIM
///           whether the transaction's proof frames proved the key's signature. A signature then needs no bytes in
///           the Safe's signatures: the protocol checked it before any code ran. This contract holds neither the
///           opcode nor the protocol verifier's address, both provisional (2026-12-05).
///         - The key can be replaced, with its verifier, if the scheme's parameters change before the fork: the new
///           key comes from the same words, the owner keeps its address and its place in every Safe.
///         Each change is one `update`, which anyone may send and only the current key's signature authorizes.
///
/// What the key signs:
///   - For EIP-1271, messageDigest(hash): the hash a Safe or an app asks about, bound to this owner and this chain.
///     Any hash, as an ECDSA owner would: what it stands for is the signer's to check.
///   - For an update, updateDigest(updates, verifier, key, checker): bound to this owner, this chain and the number of
///     updates so far, so a signed update counts once.
///   The two domains keep a signature of one kind from passing as the other.
///
/// Signatures (the first byte is the kind):
///   Signature: [0x01][proof]  The verifier is called as a proof frame calls a contract verifier, on
///                             key | digest | proof, and must succeed and return the word 1 (ProofCheck). With
///                             leanVM's leanSPHINCS the proof is the 7,740-byte signature.
///   Claim:     [0x02]         The checker must answer true for (key, digest): the transaction's proof frames proved
///                             the key's signature of the digest. No checker, no claim. EIP-1271 only.
///
/// Updates take signatures only, never claims, and a new key or verifier must sign the same updateDigest too:
///   - A checker that answers wrongly (the opcode or the protocol verifier's address changed, say) could approve
///     what the Safe is asked, but not take the owner: the key can still name another checker, or none. Name a
///     checker only once HASCLAIM and the protocol verifier's address are final on that network.
///   - A key that can't sign through its verifier would leave the owner without a signer, and the Safe without this
///     seat for good. The new pair signs before it takes over.
///   - Updates are per chain, as everything this owner checks: a key replaced on one chain still signs on the others,
///     and on a chain where the owner isn't deployed yet anyone can deploy it with its first signer. A key replaced
///     because it leaked has to be replaced on every chain, and the owner deployed first where it isn't.
///
/// Deployment: an ERC-1167 minimal proxy per member, with the first verifier and key appended to its code (Solady
///   LibClone, clone with immutable args: [45-byte proxy][verifier: 20][key: 32]), created by ProtocolKeyOwnerFactory
///   with CREATE2. Its address follows from the factory, this implementation and the first signer. After the first
///   update the signer is in the proxy's storage; called directly, this implementation has no signer and accepts
///   nothing.
///
/// @dev Status: research prototype. Unaudited. Not for real funds. Testnet only. The protocol half (the checker)
///      can't be tried until a network runs EIP-8141's proof frames.
contract ProtocolKeyOwner {
    bytes32 public constant MESSAGE_DOMAIN = keccak256("Winterlock.protocol-key-owner.message.v1");
    bytes32 public constant UPDATE_DOMAIN = keccak256("Winterlock.protocol-key-owner.update.v1");

    /// isValidSignature(bytes32,bytes): asked by Safe v1.5.0, by the Transaction Service, and by apps
    bytes4 internal constant MAGIC_VALUE = 0x1626ba7e;
    /// isValidSignature(bytes,bytes): asked by Safe up to v1.4.1 (legacy EIP-1271)
    bytes4 internal constant LEGACY_MAGIC_VALUE = 0x20c13b0b;
    bytes4 internal constant INVALID = 0xffffffff;

    uint8 internal constant KIND_SIGNATURE = 0x01;
    uint8 internal constant KIND_CLAIM = 0x02;
    /// Where a proxy keeps its first signer: right after the 45-byte ERC-1167 proxy code
    uint256 internal constant ARGS_OFFSET = 0x2d;
    /// Gas for the checker: HASCLAIM costs 3. A checker that halts, as HASCLAIM might outside a frame transaction,
    /// burns what it was given, so it gets this much and not the rest of the transaction's gas.
    uint256 internal constant CHECKER_GAS = 50_000;

    /// This implementation's own address. In a member's proxy, which runs this code by DELEGATECALL, address(this) is
    /// the proxy's instead.
    address public immutable IMPLEMENTATION;

    /// The signer after the first update: the verifier and the number of updates in one word, the checker, the key.
    /// Before it, `_updates` is 0 and the proxy's code holds the first verifier and key, with no checker.
    address internal _verifier;
    uint64 internal _updates;
    address internal _checker;
    bytes32 internal _key;

    /// The verifier and key, and the number of updates so far; the checker is read only for a claim
    struct Signer {
        address verifier;
        bytes32 key;
        uint64 updates;
    }

    event Updated(uint64 indexed updates, address verifier, bytes32 key, address checker);

    error InvalidUpdate();

    constructor() {
        IMPLEMENTATION = address(this);
    }

    // --- views ---

    /// The current signer and the number of updates so far. All zero on the implementation itself.
    function signer() external view returns (address verifier, bytes32 key, address checker, uint64 updates) {
        Signer memory s = _signer();
        return (s.verifier, s.key, _checkerOf(s), s.updates);
    }

    /// What the key signs for EIP-1271's `hash`, on this owner and chain
    function messageDigest(bytes32 hash) public view returns (bytes32) {
        return keccak256(abi.encode(MESSAGE_DOMAIN, block.chainid, address(this), hash));
    }

    /// What the current key signs to make (verifier, key, checker) the signer after `updates` updates, on this owner and
    /// chain
    function updateDigest(uint64 updates, address verifier, bytes32 key, address checker)
        public
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(UPDATE_DOMAIN, block.chainid, address(this), updates, verifier, key, checker));
    }

    // --- update ---

    /// Makes (verifier, key, checker) the signer: names a checker (the same verifier and key), replaces the key, or
    /// both. Anyone may send it. The current key signs updateDigest(updates so far, ...), as a signature, not a claim;
    /// a new key or verifier signs the same digest, so a pair that can't sign never takes over.
    /// @param verifier a contract verifier of the new key's type (it must have code)
    /// @param key the new key, not zero; the same key to keep it
    /// @param checker the checker to ask about claims, or zero for none
    /// @param signature the current key's signature, [0x01][proof]
    /// @param newSignature the new key's signature through the new verifier, [0x01][proof]; empty when neither changes
    // the zero address has no code, so it is no verifier; a zero checker means none
    // forge-lint: disable-next-item(missing-zero-check)
    function update(
        address verifier,
        bytes32 key,
        address checker,
        bytes calldata signature,
        bytes calldata newSignature
    ) external {
        if (verifier.code.length == 0 || key == 0 || (checker != address(0) && checker.code.length == 0)) {
            revert InvalidUpdate();
        }
        Signer memory s = _signer();
        bytes32 digest = updateDigest(s.updates, verifier, key, checker);
        if (!_signed(s.verifier, s.key, digest, signature)) revert InvalidUpdate();
        if (verifier != s.verifier || key != s.key) {
            if (!_signed(verifier, key, digest, newSignature)) revert InvalidUpdate();
        } else if (newSignature.length != 0) {
            revert InvalidUpdate();
        }
        uint64 updates = s.updates + 1;
        _verifier = verifier;
        _updates = updates;
        _checker = checker;
        _key = key;
        // the only external calls above are staticcalls (the verifier or the checker)
        // forge-lint: disable-next-line(reentrancy-events)
        emit Updated(updates, verifier, key, checker);
    }

    // --- EIP-1271 ---

    /// EIP-1271 as Safe v1.5.0, the Transaction Service and apps ask it
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        return _authorized(_signer(), messageDigest(hash), signature) ? MAGIC_VALUE : INVALID;
    }

    /// Legacy EIP-1271 as Safe up to v1.4.1 asks it: `data` is the EIP-712 preimage of the hash
    /// (0x1901 ‖ domain separator ‖ struct hash)
    function isValidSignature(bytes calldata data, bytes calldata signature) external view returns (bytes4) {
        return _authorized(_signer(), messageDigest(keccak256(data)), signature) ? LEGACY_MAGIC_VALUE : INVALID;
    }

    // --- internals ---

    /// Whether `signature` is the signer's signature or claim of `digest`. False without a key (the implementation),
    /// for an unknown kind, and for a claim without a checker.
    function _authorized(Signer memory s, bytes32 digest, bytes calldata signature) internal view returns (bool) {
        if (_signed(s.verifier, s.key, digest, signature)) return true;
        if (s.key != 0 && signature.length == 1 && uint8(signature[0]) == KIND_CLAIM) {
            address checker = _checkerOf(s);
            if (checker != address(0)) return _claimed(checker, s.key, digest);
        }
        return false;
    }

    /// Whether `signature` is [0x01][proof] and `verifier` accepts the proof for `key` and `digest`; false without a key
    function _signed(address verifier, bytes32 key, bytes32 digest, bytes calldata signature)
        internal
        view
        returns (bool)
    {
        if (key == 0 || signature.length == 0 || uint8(signature[0]) != KIND_SIGNATURE) return false;
        return ProofCheck.check(verifier, key, digest, signature[1:]);
    }

    /// The checker named, or zero: there is none before the first update
    function _checkerOf(Signer memory s) internal view returns (address) {
        return s.updates == 0 ? address(0) : _checker;
    }

    /// The checker's answer: true only for a call that succeeds and returns the word 1
    function _claimed(address checker, bytes32 key, bytes32 digest) internal view returns (bool claimed) {
        bytes4 selector = IClaimChecker.hasClaim.selector;
        assembly ("memory-safe") {
            // hasClaim(key, digest), beyond the free memory pointer
            let m := mload(0x40)
            mstore(m, selector)
            mstore(add(m, 0x04), key)
            mstore(add(m, 0x24), digest)
            mstore(0x00, 0)
            let ok := staticcall(CHECKER_GAS, checker, m, 0x44, 0x00, 0x20)
            claimed := and(ok, and(eq(returndatasize(), 0x20), eq(mload(0x00), 1)))
        }
    }

    /// The current signer: from storage after the first update, before it from the proxy's code; none on the
    /// implementation itself.
    function _signer() internal view returns (Signer memory s) {
        s.updates = _updates;
        if (s.updates != 0) {
            s.verifier = _verifier;
            s.key = _key;
        } else if (address(this) != IMPLEMENTATION) {
            address verifier;
            bytes32 key;
            assembly ("memory-safe") {
                // [verifier: 20][key: 32] after the proxy code, in scratch space; a shorter code reads as zeros
                extcodecopy(address(), 0x00, ARGS_OFFSET, 0x34)
                verifier := shr(96, mload(0x00))
                key := mload(0x14)
            }
            s.verifier = verifier;
            s.key = key;
        }
    }
}
