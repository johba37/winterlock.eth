// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IAdminOwner} from "../../src/safe/IAdminOwner.sol";
import {Create2Deployment} from "../../script/Create2Deployment.sol";
import {AdminOwnerDeployment} from "../../script/DeployAdminOwner.s.sol";
import {WotsParams, WotsKey, WotsTree, WotsSigner} from "./WotsSigner.sol";
import {SafeTx, SafeHarness} from "./SafeHarness.sol";

/// A key verifier for tests, called as AdminOwner calls one (key | digest | signature): the signature of `digest` by
/// `key` is the 32 bytes keccak256("mock signature", key, digest). Returns the word 1, and reverts for anything else,
/// as LeanSphincsFVerifier does.
contract MockKeyVerifier {
    fallback() external {
        bytes32 key = bytes32(msg.data[0:32]);
        bytes32 digest = bytes32(msg.data[32:64]);
        require(msg.data.length == 96 && bytes32(msg.data[64:96]) == MockKeys.sign(key, digest), "bad signature");
        assembly {
            mstore(0, 1)
            return(0, 32)
        }
    }
}

library MockKeys {
    function sign(bytes32 key, bytes32 digest) internal pure returns (bytes32) {
        return keccak256(abi.encode("mock signature", key, digest));
    }
}

/// A contract that answers Safe.signedMessages, for the approved kind of signature
contract MockSafe {
    mapping(bytes32 => uint256) public signedMessages;

    function approve(bytes32 hash) external {
        signedMessages[hash] = 1;
    }
}

/// What AdminOwner's keys sign and what a Safe hands it, written in Solidity from the description in AdminOwner.sol
/// (not from its assembly), and the owner's state read from its storage words.
abstract contract AdminOwnerBase is Test {
    bytes32 internal constant SLOT_DOMAIN = keccak256("Winterlock.owner.slot.v2");
    bytes32 internal constant UPDATE_DOMAIN = keccak256("Winterlock.owner.update.v1");
    bytes32 internal constant TREE_DOMAIN = keccak256("Winterlock.owner.tree.v1");
    bytes32 internal constant MESSAGE_DOMAIN = keccak256("Winterlock.owner.message.v1");
    bytes32 internal constant SEED_DOMAIN = keccak256("Winterlock.owner.tree-seed.v1");
    bytes32 internal constant SAFE_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(uint256 chainId,address verifyingContract)");
    bytes32 internal constant SAFE_TX_TYPEHASH = keccak256(
        "SafeTx(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 nonce)"
    );
    bytes32 internal constant SAFE_MSG_TYPEHASH = keccak256("SafeMessage(bytes message)");
    bytes4 internal constant MAGIC = 0x1626ba7e;
    bytes4 internal constant LEGACY_MAGIC = 0x20c13b0b;
    /// WotsVerifierD6 through the deterministic deployment proxy: the address in AdminOwner's code
    address internal constant WOTS_D6 = 0xE26788f72565bFf28a5Cc7a34a82585203E8e6d2;
    /// Operation trees of height 4 with all 16 keys real (WotsTree): 8 nonces
    uint256 internal constant H = 4;

    function _p() internal pure returns (WotsParams memory) {
        return WotsParams(24, 431, 4, 0);
    }

    /// The deterministic deployment proxy and WotsVerifierD6 at the address AdminOwner calls
    function _deployShared() internal {
        if (Create2Deployment.DEPLOYER.code.length == 0) {
            vm.etch(Create2Deployment.DEPLOYER, Create2Deployment.DEPLOYER_CODE);
        }
        assertEq(
            AdminOwnerDeployment.deployWotsVerifierD6(), WOTS_D6, "WotsVerifierD6 is not where AdminOwner calls it"
        );
    }

    /// AdminOwner's code, unless it exists, and the owner whose first admin key is (verifier, key)
    function _deployOwner(address verifier, bytes32 key) internal returns (IAdminOwner) {
        return IAdminOwner(AdminOwnerDeployment.deploy(verifier, key));
    }

    // --- what the keys sign ---

    /// (wasVerifier, wasKey): the key the operation expects in the slot, both zero for an empty slot
    function _slotDigest(
        IAdminOwner o,
        uint256 number,
        uint256 slot,
        address wasVerifier,
        bytes32 wasKey,
        address verifier,
        bytes32 key
    ) internal pure returns (bytes32) {
        return keccak256(abi.encode(SLOT_DOMAIN, o, number, slot, wasVerifier, wasKey, verifier, key));
    }

    function _updateDigest(IAdminOwner o, uint256 number, address verifier, bytes32 key, bool reset)
        internal
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(UPDATE_DOMAIN, o, number, verifier, key, reset));
    }

    function _treeDigest(
        IAdminOwner o,
        address safe,
        uint256 slot,
        uint256 setting,
        bytes32 root,
        uint256 height,
        uint256 start
    ) internal view returns (bytes32) {
        return _treeDigestOn(block.chainid, o, safe, slot, setting, root, height, start);
    }

    /// What `_treeDigest` gives on chain `chain`
    function _treeDigestOn(
        uint256 chain,
        IAdminOwner o,
        address safe,
        uint256 slot,
        uint256 setting,
        bytes32 root,
        uint256 height,
        uint256 start
    ) internal pure returns (bytes32) {
        return keccak256(abi.encode(TREE_DOMAIN, chain, o, safe, slot, setting, root, height, start));
    }

    function _messageDigest(IAdminOwner o, address safe, uint256 slot, uint256 setting, bytes32 safeMessageHash)
        internal
        view
        returns (bytes32)
    {
        return _messageDigestOn(block.chainid, o, safe, slot, setting, safeMessageHash);
    }

    /// What `_messageDigest` gives on chain `chain`
    function _messageDigestOn(
        uint256 chain,
        IAdminOwner o,
        address safe,
        uint256 slot,
        uint256 setting,
        bytes32 safeMessageHash
    ) internal pure returns (bytes32) {
        return keccak256(abi.encode(MESSAGE_DOMAIN, chain, o, safe, slot, setting, safeMessageHash));
    }

    function _seed(IAdminOwner o, address safe, uint256 slot, uint256 setting, uint256 start)
        internal
        view
        returns (uint128)
    {
        return _seedOn(block.chainid, o, safe, slot, setting, start);
    }

    /// What `_seed` gives on chain `chain`
    function _seedOn(uint256 chain, IAdminOwner o, address safe, uint256 slot, uint256 setting, uint256 start)
        internal
        pure
        returns (uint128)
    {
        // the hash's first 16 bytes
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint128(bytes16(keccak256(abi.encode(SEED_DOMAIN, chain, o, safe, slot, setting, start))));
    }

    // --- Safe's hashes ---

    function _domainSeparator(address safe) internal view returns (bytes32) {
        return _domainSeparatorOn(block.chainid, safe);
    }

    function _domainSeparatorOn(uint256 chain, address safe) internal pure returns (bytes32) {
        return keccak256(abi.encode(SAFE_DOMAIN_TYPEHASH, chain, safe));
    }

    function _safeTxHash(address safe, SafeTx memory t) internal view returns (bytes32) {
        return _safeTxHashOn(block.chainid, safe, t);
    }

    /// What `_safeTxHash` gives on chain `chain`
    function _safeTxHashOn(uint256 chain, address safe, SafeTx memory t) internal pure returns (bytes32) {
        bytes32 structHash = keccak256(bytes.concat(SAFE_TX_TYPEHASH, SafeHarness.words(t)));
        return keccak256(abi.encodePacked(bytes2(0x1901), _domainSeparatorOn(chain, safe), structHash));
    }

    /// The 66 bytes Safe hashes, which Safe up to v1.4.1 hands an owner contract
    function _safeTxData(address safe, SafeTx memory t) internal view returns (bytes memory) {
        bytes32 structHash = keccak256(bytes.concat(SAFE_TX_TYPEHASH, SafeHarness.words(t)));
        return abi.encodePacked(bytes2(0x1901), _domainSeparator(safe), structHash);
    }

    function _safeMessageHash(address safe, bytes32 msgHash) internal view returns (bytes32) {
        return _safeMessageHashOn(block.chainid, safe, msgHash);
    }

    /// What `_safeMessageHash` gives on chain `chain`
    function _safeMessageHashOn(uint256 chain, address safe, bytes32 msgHash) internal pure returns (bytes32) {
        bytes32 structHash = keccak256(abi.encode(SAFE_MSG_TYPEHASH, msgHash));
        return keccak256(abi.encodePacked(bytes2(0x1901), _domainSeparatorOn(chain, safe), structHash));
    }

    // --- trees and Safe signatures ---

    /// The tree of `slot`, at `setting`, for `safe` from `start` on this chain: its public seed is the owner's, its
    /// secrets come from the label
    function _tree(
        IAdminOwner o,
        string memory label,
        address safe,
        uint256 slot,
        uint256 setting,
        uint256 start,
        uint256 height
    ) internal view returns (WotsKey memory) {
        bytes32 skSeed = keccak256(abi.encode(label, "safe ops", block.chainid, safe, slot, setting, start));
        return WotsTree.create(_p(), _seed(o, safe, slot, setting, start), skSeed, height, height < H ? height : H);
    }

    /// [which][slot][safe][SafeTx: ten words][one-time signature of the SafeTx hash by key `keyIndex`][path]
    function _txSigWithKey(
        WotsKey memory tree,
        uint256 keyIndex,
        uint256 which,
        uint256 slot,
        address safe,
        SafeTx memory t,
        bytes32 safeTxHash
    ) internal pure returns (bytes memory) {
        return abi.encodePacked(
            which,
            slot,
            uint256(uint160(safe)),
            SafeHarness.words(t),
            WotsSigner.sign(tree.p, tree.seed, tree.skSeed, keyIndex, safeTxHash),
            WotsTree.path(tree, keyIndex)
        );
    }

    /// The same with the key the transaction's nonce picks: (nonce - start) * 2 + which
    function _txSig(
        WotsKey memory tree,
        uint256 start,
        uint256 which,
        uint256 slot,
        address safe,
        SafeTx memory t,
        bytes32 safeTxHash
    ) internal pure returns (bytes memory) {
        return _txSigWithKey(tree, (t.nonce - start) * 2 + which, which, slot, safe, t, safeTxHash);
    }

    /// [2][slot][safe][keccak256(message)][the slot key's signature]
    function _messageSig(uint256 slot, address safe, bytes32 msgHash, bytes memory keySignature)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encodePacked(uint256(2), slot, uint256(uint160(safe)), msgHash, keySignature);
    }

    /// [3][0][safe][keccak256(message)]
    function _approvedSig(address safe, bytes32 msgHash) internal pure returns (bytes memory) {
        return abi.encodePacked(uint256(3), uint256(0), uint256(uint160(safe)), msgHash);
    }

    // --- the owner's state, from its storage words ---

    function _word(IAdminOwner o, uint256 at) internal view returns (uint256) {
        return uint256(vm.load(address(o), bytes32(at)));
    }

    function _counter(IAdminOwner o) internal view returns (uint256) {
        return _word(o, 0) & 0xffffff;
    }

    function _admin(IAdminOwner o) internal view returns (address verifier, bytes32 key) {
        return (address(uint160(_word(o, 0) >> 96)), bytes32(_word(o, 1)));
    }

    /// What a set of `slot` expects there now: its verifier and key, or both zero when it is empty (setting 0)
    function _was(IAdminOwner o, uint256 slot) internal view returns (address verifier, bytes32 key) {
        (uint256 setting, address v, bytes32 k) = _slot(o, slot);
        return setting == 0 ? (address(0), bytes32(0)) : (v, k);
    }

    function _slot(IAdminOwner o, uint256 slot) internal view returns (uint256 setting, address verifier, bytes32 key) {
        setting = _word(o, 2 * slot) & 0xffffff;
        verifier = address(uint160(_word(o, 2 * slot) >> 96));
        key = bytes32(_word(o, 2 * slot + 1));
    }

    function _treeAt(address safe, uint256 slot) internal pure returns (uint256) {
        return (1 << 255) + (uint256(uint160(safe)) << 8) + slot;
    }

    function _storedTree(IAdminOwner o, address safe, uint256 slot)
        internal
        view
        returns (bytes32 root, uint256 setting, uint256 start, uint256 height)
    {
        uint256 t = _word(o, _treeAt(safe, slot));
        root = bytes32(t & ~uint256(0xffffffffffffffff));
        setting = (t >> 40) & 0xffffff;
        start = (t >> 8) & 0xffffffff;
        height = t & 0xff;
    }
}
