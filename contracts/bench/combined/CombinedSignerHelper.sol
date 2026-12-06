// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {WotsParams, WotsKey, WotsSigner, WotsTree} from "../../test/utils/WotsSigner.sol";
import {StatelessKey, StatelessSigner} from "../../test/utils/StatelessSigner.sol";
import {StatelessSignerF} from "../../test/utils/StatelessSignerF.sol";

/// @notice Signer for the combined owner's Sepolia trial (bench/combined/trial.py), called through eth_call on a LOCAL
///         anvil only. Every key derives from a secret tag that the caller passes in: never call it on a remote node,
///         since the tag would leave the machine.
///         Per label ("main", "board"): a leanSphincs-f key (kept subtree of height 10), and per device, generation,
///         Safe, chain and start an operation tree of WOTS keys of height 10 whose first 16 keys are real (nonces 0 to
///         7, both slots), built like the tests' trees (WotsTree). The trees' public seeds and the digests the keys
///         sign come from the CombinedOwner on the target chain, passed in by the caller.
/// @dev    Costly in gas: call it with a high gas limit on a node without an eth_call gas cap or time limit.
contract CombinedSignerHelper {
    uint256 internal constant HEIGHT = 10;
    uint256 internal constant REAL = 4;
    uint256 internal constant KEPT = 10;
    uint256 internal constant SLOTS = 2;

    bytes32 internal constant SAFE_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(uint256 chainId,address verifyingContract)");
    bytes32 internal constant SAFE_TX_TYPEHASH = keccak256(
        "SafeTx(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 nonce)"
    );

    function _p() internal pure returns (WotsParams memory) {
        return WotsParams(24, 431, 4, 0); // D6
    }

    function _key(bytes32 tag, string calldata label) internal pure returns (StatelessKey memory) {
        return StatelessSignerF.key(keccak256(abi.encode("winterlock.combined-trial.f", tag, label)), KEPT);
    }

    function _tree(
        bytes32 tag,
        string calldata label,
        uint8 device,
        uint16 generation,
        uint256 chainId,
        address safe,
        uint64 start,
        uint128 seed
    ) internal pure returns (WotsKey memory) {
        bytes32 skSeed = keccak256(
            abi.encode("winterlock.combined-trial.ops", tag, label, device, generation, chainId, safe, start)
        );
        return WotsTree.create(_p(), seed, skSeed, HEIGHT, REAL);
    }

    /// The label's leanSphincs-f public key (root ‖ P)
    function publicKey(bytes32 tag, string calldata label) external pure returns (bytes32) {
        return StatelessSigner.publicKey(_key(tag, label));
    }

    /// The label's leanSphincs-f signature of `digest`, as the owner takes it: [0x01][signature]
    function sign(bytes32 tag, string calldata label, bytes32 digest) external pure returns (bytes memory) {
        return abi.encodePacked(uint8(0x01), StatelessSigner.sign(_key(tag, label), digest));
    }

    /// Root and height of an operation tree; `seed` is CombinedOwner.treeSeed(safe, device, generation, start)
    function tree(
        bytes32 tag,
        string calldata label,
        uint8 device,
        uint16 generation,
        uint256 chainId,
        address safe,
        uint64 start,
        uint128 seed
    ) external pure returns (bytes32 root, uint8 height) {
        WotsKey memory t = _tree(tag, label, device, generation, chainId, safe, start, seed);
        // forge-lint: disable-next-line(unsafe-typecast)
        return (t.root, uint8(t.height));
    }

    /// Safe's transaction hash on `chainId` for the ten SafeTx words (Safe.getTransactionHash)
    function safeTxHash(uint256 chainId, address safe, bytes32[10] calldata words) public pure returns (bytes32) {
        bytes32 domain = keccak256(abi.encode(SAFE_DOMAIN_TYPEHASH, chainId, safe));
        return keccak256(abi.encodePacked(bytes2(0x1901), domain, keccak256(abi.encode(SAFE_TX_TYPEHASH, words))));
    }

    /// CombinedOwner transaction signature: [slot][device][safe][SafeTx words][WOTS signature of the SafeTx hash by
    /// key (nonce - start) * 2 + slot][path]. Each (tree, nonce, slot) key must sign one SafeTx only: the caller keeps
    /// track.
    function txSignature(
        bytes32 tag,
        string calldata label,
        uint8 device,
        uint16 generation,
        uint256 chainId,
        address safe,
        uint64 start,
        uint128 seed,
        uint256 slot,
        bytes32[10] calldata words
    ) external pure returns (bytes memory data, bytes32 hash) {
        require(slot < SLOTS, "slot");
        uint256 nonce = uint256(words[9]);
        require(nonce >= start, "nonce before tree");
        hash = safeTxHash(chainId, safe, words);
        WotsKey memory t = _tree(tag, label, device, generation, chainId, safe, start, seed);
        uint256 keyIndex = (nonce - start) * SLOTS + slot;
        // the signature's bytes, not hashed; the WOTS signature and the path have lengths the parameters fix
        // forge-lint: disable-next-item(encode-packed-collision)
        data = abi.encodePacked(
            // forge-lint: disable-next-line(unsafe-typecast)
            uint8(slot),
            device,
            safe,
            abi.encode(words),
            WotsSigner.sign(t.p, t.seed, t.skSeed, keyIndex, hash),
            WotsTree.path(t, keyIndex)
        );
    }
}
