// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IClaimChecker} from "../protocol/IClaimChecker.sol";
import {ProofCheck} from "../protocol/ProofCheck.sol";
import {IWotsVerifier} from "../interfaces/IWotsVerifier.sol";
import {WotsVerifier} from "../WotsVerifier.sol";
import {ICombinedOwner} from "./ICombinedOwner.sol";

/// The one Safe function the approved kind reads (Safe v1.3.0 to v1.5.0): set by SignMessageLib.signMessage
interface ISafeSignedMessages {
    function signedMessages(bytes32 messageHash) external view returns (uint256);
}

/// @title CombinedOwner
/// @notice A Safe owner for one member (an EIP-1271 contract owner, signature type v = 0) with a main key that can be
///         replaced at the same address, and devices with one-time keys under it: ProtocolKeyOwner's replaceable key
///         with WinterlockOwner v2's devices and operation trees (docs/notes/combined-owner.md).
///
///         Keys of the member:
///         - The main key, from the member's recovery phrase: a key with its verifier, as an EIP-8141 claim names them,
///           and optionally a checker for such claims. It is device 0: it signs everything a device key signs, and it
///           alone certifies and revokes device keys and updates itself. The first main key is in the proxy's code, so
///           the owner's address follows from it; an update replaces it in storage and the address stays.
///         - Up to three device keys, devices 1 to 3: keys that a member's devices make from their own seeds, without
///           the phrase. Each has the verifier its certificate names. A device key certifies its device's operation
///           trees and signs SafeMessages for it.
///         - Per Safe, chain and device, an operation tree of one-time (WOTS) keys that signs Safe transactions, bound to
///           the Safe's nonce, exactly as in WinterlockOwner v2.
///
/// Calling a key. Every key, main or device, is called through its verifier as EIP-8141's proof frames call a contract
///   verifier: key | digest | proof, which must succeed and return the word 1 (ProofCheck). A verifier with SPHINCs-'
///   interface is called through StatelessVerifierAdapter. A key's signature, wherever a function or a Safe signature
///   takes one, is [0x01][proof]. The main key's can instead be a claim, [0x02], once an update has named a checker:
///   the checker must answer true for (key, digest), meaning the transaction's proof frames proved the key's signature
///   of the digest. Updates take signatures only.
///
/// Updates. update(verifier, key, checker, reset, signature, newSignature) makes (verifier, key, checker) the main key.
///   Anyone may send it. The current main key signs updateDigest, which binds this owner, the chain, the number of
///   updates so far and `reset`, and a new key or verifier signs the same digest, so a pair that can't sign never takes
///   over. What survives:
///   - reset = false, for new parameters of the key's scheme, a key from the same words, or naming a checker: the
///     devices, their trees and the main key's trees stay, and so do confirmations they gave for transactions not
///     executed yet. Messages the old main key signed stop verifying, since they are checked against the current key.
///   - reset = true, after a leak: everything the old key certified ends. The main key's generation grows by one, which
///     ends its trees and messages, and every device is revoked, which ends theirs; a device comes back with a new
///     certificate at its next generation.
///   Updates are per chain, as everything this owner checks. A leaked main key is a race: whoever updates first holds
///   the owner, and the member who loses it needs the Safe's other owners.
///
/// Devices. certifyDevice(device, generation, verifier, key, signature) and revokeDevice(device, generation, signature),
///   signed by the main key, as in v2 with the device's verifier added: the generation of a certificate is the stored
///   one plus one, so an old certificate can't come back; what a device signed or certified counts only while it is
///   active at the generation it was signed under. The main key is device 0, at its own generation. Certificates and
///   revocations also bind the main key's generation, so a reset ends those signed but not yet sent, even when it
///   keeps the key.
///
/// Nonce binding (D2, D4), signatures and enrolment as in WinterlockOwner v2 (its notice), with the key signatures in
///   the form above:
///   Transaction, WOTS:      [slot: 1][device: 1][safe: 20][SafeTx: 10 x 32][WOTS signature][path: N x height]
///   SafeMessage, by a key:  [0x02][device: 1][safe: 20][keccak256(message): 32][key signature]
///   SafeMessage, approved:  [0x03][safe: 20][keccak256(message): 32]
///
/// Deployment: one implementation per chain and WOTS parameter set, and an ERC-1167 minimal proxy per member with the
///   first main key appended to its code (Solady LibClone, clone with immutable args: [45-byte proxy][verifier: 20]
///   [key: 32]), created by CombinedOwnerFactory with CREATE2. Called directly, this implementation has no main key and
///   accepts nothing.
///
/// @dev Status: research prototype. Unaudited. Not for real funds. Testnet only. Hash sizes up to 24 bytes (one slot
///      per tree). Supports Safe v1.3.0 and later (EIP-712 domain with chain id); checked against v1.4.1 and v1.5.0.
contract CombinedOwner is ICombinedOwner {
    /// Keys per nonce: slot 0 signs, slot 1 is reserved for a replacement or cancellation (D4).
    uint256 public constant SLOTS = 2;
    /// Largest operation tree.
    uint256 public constant MAX_HEIGHT = 40;
    /// A tree's start nonce must fit in 40 bits (packed storage).
    uint256 public constant MAX_START = (1 << 40) - 1;
    /// Devices: 0 is the main key, 1 to MAX_DEVICE are device keys.
    uint256 public constant MAX_DEVICE = 3;
    /// Domains of what the keys sign, and of a tree's public seed. Distinct from WinterlockOwner's and
    /// ProtocolKeyOwner's.
    bytes32 public constant UPDATE_DOMAIN = keccak256("Winterlock.combined-owner.update.v1");
    bytes32 public constant DEVICE_DOMAIN = keccak256("Winterlock.combined-owner.device.v1");
    bytes32 public constant REVOCATION_DOMAIN = keccak256("Winterlock.combined-owner.revocation.v1");
    bytes32 public constant CERTIFICATE_DOMAIN = keccak256("Winterlock.combined-owner.certificate.v1");
    bytes32 public constant MESSAGE_DOMAIN = keccak256("Winterlock.combined-owner.message.v1");
    bytes32 public constant TREE_SEED_DOMAIN = keccak256("Winterlock.combined-owner.tree-seed.v1");

    /// Safe's EIP-712 types (Safe.sol and CompatibilityFallbackHandler.sol, unchanged from v1.3.0 to v1.5.0)
    bytes32 internal constant SAFE_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(uint256 chainId,address verifyingContract)");
    bytes32 internal constant SAFE_TX_TYPEHASH = keccak256(
        "SafeTx(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 nonce)"
    );
    bytes32 internal constant SAFE_MSG_TYPEHASH = keccak256("SafeMessage(bytes message)");

    /// isValidSignature(bytes32,bytes): asked by Safe v1.5.0, by the Transaction Service, and by apps
    bytes4 internal constant MAGIC_VALUE = 0x1626ba7e;
    /// isValidSignature(bytes,bytes): asked by Safe up to v1.4.1 (legacy EIP-1271)
    bytes4 internal constant LEGACY_MAGIC_VALUE = 0x20c13b0b;
    bytes4 internal constant INVALID = 0xffffffff;

    /// Kinds of a Safe signature (the first byte; 0 and 1 are a transaction's slot)
    uint256 internal constant KIND_MESSAGE = 0x02;
    uint256 internal constant KIND_APPROVED = 0x03;
    /// Kinds of a key's signature (its first byte)
    uint256 internal constant KEY_SIGNATURE = 0x01;
    uint256 internal constant KEY_CLAIM = 0x02;
    /// The ten SafeTx words
    uint256 internal constant SAFE_TX_LEN = 320;
    /// Transaction and SafeMessage signatures begin with kind, device and safe
    uint256 internal constant PREFIX = 1 + 1 + 20;
    /// Transaction signature before the WOTS signature: slot, device, safe, SafeTx
    uint256 internal constant TX_HEADER = PREFIX + SAFE_TX_LEN;
    /// SafeMessage signature before the key's signature: kind, device, safe, message hash
    uint256 internal constant MESSAGE_HEADER = PREFIX + 32;
    /// Approved SafeMessage: kind, safe, message hash
    uint256 internal constant APPROVED_LEN = 1 + 20 + 32;
    /// Low 64 bits of a packed tree: generation << 48 | start << 8 | height
    uint256 internal constant META_MASK = (1 << 64) - 1;
    /// A device's state: its generation in the low 16 bits, ACTIVE while it is active, its verifier in the high 160
    uint256 internal constant GENERATION_MASK = (1 << 16) - 1;
    uint256 internal constant ACTIVE = 1 << 16;
    uint256 internal constant VERIFIER_SHIFT = 96;
    /// Where a member's proxy keeps its first main key: right after the 45-byte ERC-1167 proxy code
    uint256 internal constant ARGS_OFFSET = 0x2d;
    /// Gas for the checker: HASCLAIM costs 3. A checker that halts, as HASCLAIM might outside a frame transaction,
    /// burns what it was given, so it gets this much and not the rest of the transaction's gas.
    uint256 internal constant CHECKER_GAS = 50_000;

    /// WOTS parameter set D6 (WotsVerifier.encodeParams(24, 4, 0, 431): n = 24 bytes, w = 16, keccak256, target sum
    /// 431), the only one WotsVerifierD6 checks; the implementation takes no other
    uint256 internal constant PARAMS_D6 = 0x1af00000418;

    /// Packed WOTS parameter set (WotsVerifier.encodeParams): D6
    uint256 public immutable PARAMS;
    /// Hash size in bytes (16 or 24)
    uint256 public immutable N;
    /// WOTS signature length for this parameter set
    uint256 internal immutable SIG_LEN;
    /// Verifier of WOTS signatures and their tree paths (WotsVerifierD6), shared by all owners
    IWotsVerifier public immutable WOTS_VERIFIER;
    /// This implementation's own address. In a member's proxy, which runs this code by DELEGATECALL, address(this) is
    /// the proxy's instead.
    address public immutable IMPLEMENTATION;

    /// The main key after the first update: its verifier, the number of updates and its generation in one word, the
    /// checker, the key. Before it, the word is 0 and the proxy's code holds the first verifier and key, with no
    /// checker, at generation 0.
    address internal _verifier;
    uint64 internal _updates;
    uint16 internal _generation;
    address internal _checker;
    bytes32 internal _key;
    /// Operation trees per Safe on this chain, one per device: root in the high N bytes, then the device's generation
    /// (16 bits), start (40 bits) and height (8 bits)
    mapping(address safe => uint256[MAX_DEVICE + 1]) internal _trees;
    /// Device keys 1 to MAX_DEVICE; entry 0 stays empty (the main key is above)
    Device[MAX_DEVICE + 1] internal _devices;

    /// A device key and its state: verifier << 96 | ACTIVE while the device is active | generation
    struct Device {
        bytes32 key;
        uint256 state;
    }

    /// The main key, the number of updates so far, and the main key's generation; the checker is read only for a claim
    struct MainKey {
        address verifier;
        bytes32 key;
        uint64 updates;
        uint16 generation;
    }

    /// The implementation, for WOTS parameter set D6 and WotsVerifierD6, which reverts for any other set: with
    /// another, every one-time signature would count as invalid. The members' main keys come with their proxies
    /// (CombinedOwnerFactory).
    constructor(uint256 params, IWotsVerifier wotsVerifier) {
        if (params != PARAMS_D6 || address(wotsVerifier).code.length == 0) revert InvalidConfig();
        PARAMS = params;
        N = params & 0xff;
        SIG_LEN = WotsVerifier.sigBytes(params);
        WOTS_VERIFIER = wotsVerifier;
        IMPLEMENTATION = address(this);
    }

    // --- views ---

    /// The main key, its checker, the number of updates so far, and the main key's generation (device 0's). All zero
    /// on the implementation itself.
    function mainKey()
        external
        view
        returns (address verifier, bytes32 key, address checker, uint64 updates, uint16 generation)
    {
        MainKey memory m = _mainKey();
        return (m.verifier, m.key, _checker, m.updates, m.generation);
    }

    /// Device `device`'s verifier, key, generation, and whether it is active. Device 0 is the main key, active wherever
    /// there is one. Reverts for a device above MAX_DEVICE.
    function devices(uint8 device)
        external
        view
        returns (address verifier, bytes32 key, uint16 generation, bool active)
    {
        if (device == 0) {
            MainKey memory m = _mainKey();
            return (m.verifier, m.key, m.generation, m.key != 0);
        }
        Device storage d = _devices[device];
        uint256 state = d.state;
        // forge-lint: disable-next-line(unsafe-typecast)
        return (address(uint160(state >> VERIFIER_SHIFT)), d.key, uint16(state), state & ACTIVE != 0);
    }

    /// The operation tree enrolled for `safe` and `device` on this chain (root 0 if none). It verifies only while the
    /// device is active at `generation`. Reverts for a device above MAX_DEVICE.
    function tree(address safe, uint8 device)
        external
        view
        returns (bytes32 root, uint128 seed, uint8 height, uint64 start, uint16 generation)
    {
        uint256 word = _trees[safe][device];
        if (word == 0) return (0, 0, 0, 0, 0);
        uint256 meta = word & META_MASK;
        root = bytes32(word ^ meta);
        // forge-lint: disable-next-line(unsafe-typecast)
        height = uint8(meta);
        // forge-lint: disable-next-line(unsafe-typecast)
        start = uint64((meta >> 8) & MAX_START);
        // forge-lint: disable-next-line(unsafe-typecast)
        generation = uint16(meta >> 48);
        seed = _seed(safe, device, word);
    }

    /// Public seed of the tree that `device`, at `generation`, certified from `start` for `safe` on this chain. Unique
    /// per stored tree, because start nonces only grow within a generation.
    function treeSeed(address safe, uint8 device, uint16 generation, uint64 start) public view returns (uint128) {
        bytes32 h =
            keccak256(abi.encode(TREE_SEED_DOMAIN, block.chainid, address(this), safe, device, generation, start));
        // the seed is the hash's first 16 bytes
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint128(bytes16(h));
    }

    /// What the current main key, and a new verifier or key with it, sign to make (verifier, key, checker) the main key
    /// after `updates` updates on this chain, ending everything the old key certified if `reset`
    function updateDigest(uint64 updates, address verifier, bytes32 key, address checker, bool reset)
        public
        view
        returns (bytes32)
    {
        return
            keccak256(abi.encode(UPDATE_DOMAIN, block.chainid, address(this), updates, verifier, key, checker, reset));
    }

    /// What the main key, at its generation `mainGeneration`, signs to certify `key`, checked by `verifier`, as device
    /// `device`'s key from `generation` on, on this chain
    function deviceDigest(uint16 mainGeneration, uint8 device, uint16 generation, address verifier, bytes32 key)
        public
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encode(DEVICE_DOMAIN, block.chainid, address(this), mainGeneration, device, generation, verifier, key)
        );
    }

    /// What the main key, at its generation `mainGeneration`, signs to revoke device `device` at `generation` on this
    /// chain
    function revocationDigest(uint16 mainGeneration, uint8 device, uint16 generation) public view returns (bytes32) {
        return
            keccak256(abi.encode(REVOCATION_DOMAIN, block.chainid, address(this), mainGeneration, device, generation));
    }

    /// What the device's key (the main key for device 0) signs to certify an operation tree of `device`, at
    /// `generation`, for `safe` on this chain
    function certificateDigest(address safe, uint8 device, uint16 generation, bytes32 root, uint8 height, uint64 start)
        public
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encode(CERTIFICATE_DOMAIN, block.chainid, address(this), safe, device, generation, root, height, start)
        );
    }

    /// What the device's key (the main key for device 0) signs, at `generation`, to approve `safeMessageHash`, a
    /// SafeMessage of `safe` on this chain
    function messageDigest(address safe, uint8 device, uint16 generation, bytes32 safeMessageHash)
        public
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encode(MESSAGE_DOMAIN, block.chainid, address(this), safe, device, generation, safeMessageHash)
        );
    }

    // --- the main key ---

    /// Makes (verifier, key, checker) the main key; with `reset`, ends everything the old key certified. Anyone may
    /// send it. The current main key signs updateDigest(updates so far, ...) as a signature, not a claim; a new key or
    /// verifier signs the same digest.
    /// @param verifier the verifier of the new key (it must have code); the current one to keep it
    /// @param key the new key, not zero; the current one to keep it
    /// @param checker the checker to ask about the main key's claims, or zero for none
    /// @param reset whether to end the main key's trees and messages and revoke every device
    /// @param signature the current main key's signature, [0x01][proof]
    /// @param newSignature the new key's signature through the new verifier, [0x01][proof]; empty when neither changes
    // the zero address has no code, so it is no verifier; a zero checker means none
    // forge-lint: disable-next-item(missing-zero-check)
    function update(
        address verifier,
        bytes32 key,
        address checker,
        bool reset,
        bytes calldata signature,
        bytes calldata newSignature
    ) external {
        if (verifier.code.length == 0 || key == 0 || (checker != address(0) && checker.code.length == 0)) {
            revert InvalidUpdate();
        }
        MainKey memory m = _mainKey();
        bytes32 digest = updateDigest(m.updates, verifier, key, checker, reset);
        if (!_signed(m.verifier, m.key, digest, signature)) revert InvalidUpdate();
        if (verifier != m.verifier || key != m.key) {
            if (!_signed(verifier, key, digest, newSignature)) revert InvalidUpdate();
        } else if (newSignature.length != 0) {
            revert InvalidUpdate();
        }
        uint64 updates = m.updates + 1;
        uint16 generation = m.generation;
        if (reset) {
            ++generation;
            for (uint256 i = 1; i <= MAX_DEVICE; ++i) {
                uint256 state = _devices[i].state;
                if (state & ACTIVE != 0) _devices[i].state = state ^ ACTIVE;
            }
        }
        _verifier = verifier;
        _updates = updates;
        _generation = generation;
        _checker = checker;
        _key = key;
        // the only external calls above are staticcalls to verifiers
        // forge-lint: disable-next-line(reentrancy-events)
        emit Updated(updates, verifier, key, checker, reset);
    }

    // --- devices ---

    /// Certifies `key`, checked by `verifier`, as the key of device `device` from `generation` on, replacing its key if
    /// it is active. Anyone may send it; only a certificate of the main key counts.
    /// @param device 1 to MAX_DEVICE
    /// @param generation the device's stored generation plus one
    /// @param verifier the device key's verifier (it must have code)
    /// @param key the device's key, not zero
    /// @param signature the main key's signature or claim of deviceDigest(its generation, device, generation, verifier,
    ///        key)
    function certifyDevice(uint8 device, uint16 generation, address verifier, bytes32 key, bytes calldata signature)
        external
    {
        if (device == 0 || device > MAX_DEVICE || verifier.code.length == 0 || key == 0) revert InvalidCertificate();
        Device storage d = _devices[device];
        if (generation != (d.state & GENERATION_MASK) + 1) revert InvalidCertificate();
        MainKey memory m = _mainKey();
        if (!_authorized(
                0, m.verifier, m.key, deviceDigest(m.generation, device, generation, verifier, key), signature
            )) {
            revert InvalidCertificate();
        }
        d.key = key;
        d.state = (uint256(uint160(verifier)) << VERIFIER_SHIFT) | ACTIVE | generation;
        // the only external calls above are staticcalls (the verifier or the checker)
        // forge-lint: disable-next-line(reentrancy-events)
        emit DeviceCertified(device, generation, verifier, key);
    }

    /// Revokes device `device`, active at `generation`: its trees and its message signatures stop verifying. Anyone
    /// may send it; only a revocation of the main key counts.
    /// @param signature the main key's signature or claim of revocationDigest(its generation, device, generation)
    function revokeDevice(uint8 device, uint16 generation, bytes calldata signature) external {
        if (device == 0 || device > MAX_DEVICE) revert InvalidRevocation();
        Device storage d = _devices[device];
        uint256 state = d.state;
        if (state & (GENERATION_MASK | ACTIVE) != generation | ACTIVE) revert InvalidRevocation();
        MainKey memory m = _mainKey();
        if (!_authorized(0, m.verifier, m.key, revocationDigest(m.generation, device, generation), signature)) {
            revert InvalidRevocation();
        }
        d.state = state ^ ACTIVE;
        // the only external calls above are staticcalls (the verifier or the checker)
        // forge-lint: disable-next-line(reentrancy-events)
        emit DeviceRevoked(device, generation);
    }

    // --- enrolment ---

    /// Stores the operation tree of `device` for `safe` on this chain. Anyone may send it, the Safe itself included;
    /// only a certificate of the device's key, while the device is active, is stored.
    /// @param signature the signature of certificateDigest(safe, device, generation, root, height, start) by the
    ///        device's key, with the device's current generation; for device 0 the main key's signature or claim
    function enroll(address safe, uint8 device, bytes32 root, uint8 height, uint64 start, bytes calldata signature)
        external
    {
        if (device > MAX_DEVICE) revert InvalidCertificate();
        // root: n bytes, high-aligned (it shares its slot with generation, start and height)
        if (root == bytes32(0) || uint256(root) << (8 * N) != 0 || height == 0 || height > MAX_HEIGHT) {
            revert InvalidCertificate();
        }
        (address verifier, bytes32 key, uint256 generation) = _signer(device);
        uint256 stored = _trees[safe][device];
        // within a generation, start nonces only grow; a tree of an earlier generation sets no bound
        if (
            start > MAX_START
                || (stored != 0 && (stored >> 48) & GENERATION_MASK == generation && start <= (stored >> 8) & MAX_START)
        ) {
            revert InvalidCertificate();
        }
        // forge-lint: disable-next-line(unsafe-typecast)
        bytes32 digest = certificateDigest(safe, device, uint16(generation), root, height, start);
        if (!_authorized(device, verifier, key, digest, signature)) revert InvalidCertificate();
        _trees[safe][device] = uint256(root) | (generation << 48) | (uint256(start) << 8) | height;
        // the only external calls above are staticcalls (the verifier or the checker)
        // forge-lint: disable-next-line(reentrancy-events,unsafe-typecast)
        emit Enrolled(safe, device, uint16(generation), root, height, start);
    }

    // --- EIP-1271 ---

    /// EIP-1271 as Safe v1.5.0 and the Transaction Service ask it
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        return _isValid(hash, signature) ? MAGIC_VALUE : INVALID;
    }

    /// Legacy EIP-1271 as Safe up to v1.4.1 asks it: `data` is the EIP-712 preimage of the hash
    /// (0x1901 ‖ domain separator ‖ struct hash)
    function isValidSignature(bytes calldata data, bytes calldata signature) external view returns (bytes4) {
        return _isValid(keccak256(data), signature) ? LEGACY_MAGIC_VALUE : INVALID;
    }

    function _isValid(bytes32 hash, bytes calldata signature) internal view returns (bool) {
        if (signature.length < PREFIX) return false;
        uint256 kind = uint8(signature[0]);
        if (kind == KIND_APPROVED) return _approved(hash, signature);
        uint256 device = uint8(signature[1]);
        if (kind > KIND_MESSAGE || device > MAX_DEVICE) return false;
        address safe = address(bytes20(signature[2:PREFIX]));
        if (kind == KIND_MESSAGE) return _message(hash, safe, device, signature);
        return _transaction(hash, safe, device, kind, signature);
    }

    /// A WOTS signature of a SafeTx by `device`'s tree, with the key bound to the SafeTx's nonce
    function _transaction(bytes32 hash, address safe, uint256 device, uint256 slot, bytes calldata s)
        internal
        view
        returns (bool)
    {
        uint256 word = _trees[safe][device];
        // a tree, whose device is active at the tree's generation
        if (word == 0 || _state(device) != ((word >> 48) & GENERATION_MASK) | ACTIVE) return false;
        if (s.length != TX_HEADER + SIG_LEN + N * (word & 0xff)) return false;
        if (_safeTxHash(safe, s[PREFIX:TX_HEADER]) != hash) return false;
        uint256 start = (word >> 8) & MAX_START;
        uint256 nonce = uint256(bytes32(s[TX_HEADER - 32:TX_HEADER]));
        // the tree holds 2^(height - 1) nonces from `start`, SLOTS keys each
        if (nonce < start || (nonce - start) >> ((word & 0xff) - 1) != 0) return false;
        return _wotsSigned(word, _seed(safe, device, word), (nonce - start) * SLOTS + slot, hash, s[TX_HEADER:]);
    }

    /// Whether `sig` ([WOTS signature][path]) is key `keyIndex`'s signature of `hash` under the packed tree `word`,
    /// as the WOTS verifier computes it. The caller has checked the lengths; a call that reverts all the same
    /// counts as an invalid signature.
    function _wotsSigned(uint256 word, uint128 seed, uint256 keyIndex, bytes32 hash, bytes calldata sig)
        internal
        view
        returns (bool valid)
    {
        address verifier = address(WOTS_VERIFIER);
        uint256 params = PARAMS;
        bytes4 selector = IWotsVerifier.computeRoot.selector;
        assembly ("memory-safe") {
            // computeRoot(params, seed, keyIndex, hash, sig), encoded beyond the free memory pointer
            let m := mload(0x40)
            mstore(m, selector)
            mstore(add(m, 0x04), params)
            mstore(add(m, 0x24), seed)
            mstore(add(m, 0x44), keyIndex)
            mstore(add(m, 0x64), hash)
            mstore(add(m, 0x84), 0xa0)
            mstore(add(m, 0xa4), sig.length)
            let padded := and(add(sig.length, 31), not(31))
            if padded { mstore(add(add(m, 0xc4), sub(padded, 0x20)), 0) }
            calldatacopy(add(m, 0xc4), sig.offset, sig.length)
            let ok := staticcall(gas(), verifier, m, add(0xc4, padded), 0x00, 0x20)
            let root := mload(0x00)
            // a nonzero root, the one stored in the high bytes of the tree's word
            valid := and(
                and(ok, eq(returndatasize(), 0x20)),
                and(iszero(iszero(root)), eq(root, and(word, not(META_MASK))))
            )
        }
    }

    /// A key's signature (or the main key's claim) of a SafeMessage of `safe` by `device`
    function _message(bytes32 hash, address safe, uint256 device, bytes calldata s) internal view returns (bool) {
        if (s.length <= MESSAGE_HEADER || _safeMessageHash(safe, bytes32(s[PREFIX:MESSAGE_HEADER])) != hash) {
            return false;
        }
        (address verifier, bytes32 key, uint256 generation) = _signer(device);
        // forge-lint: disable-next-line(unsafe-typecast)
        bytes32 digest = messageDigest(safe, uint8(device), uint16(generation), hash);
        return _authorized(device, verifier, key, digest, s[MESSAGE_HEADER:]);
    }

    /// A SafeMessage of `safe` that the Safe has approved on-chain (Safe.signedMessages). An account without code, a
    /// call that reverts, and an answer shorter than a word count as not approved.
    function _approved(bytes32 hash, bytes calldata s) internal view returns (bool approved) {
        if (s.length != APPROVED_LEN) return false;
        address safe = address(bytes20(s[1:21]));
        // the hash first: the Safe is asked only about its own SafeMessage
        if (_safeMessageHash(safe, bytes32(s[21:APPROVED_LEN])) != hash) return false;
        bytes4 selector = ISafeSignedMessages.signedMessages.selector;
        assembly ("memory-safe") {
            // signedMessages(hash), encoded in scratch space
            mstore(0x00, selector)
            mstore(0x04, hash)
            if extcodesize(safe) {
                let ok := staticcall(gas(), safe, 0x00, 0x24, 0x00, 0x20)
                approved := and(ok, and(gt(returndatasize(), 0x1f), iszero(iszero(mload(0x00)))))
            }
        }
    }

    /// Safe's transaction hash (Safe.getTransactionHash) from the ten SafeTx words
    function _safeTxHash(address safe, bytes calldata safeTx) internal view returns (bytes32) {
        bytes32 structHash;
        bytes32 typeHash = SAFE_TX_TYPEHASH;
        assembly ("memory-safe") {
            let m := mload(0x40)
            mstore(m, typeHash)
            calldatacopy(add(m, 0x20), safeTx.offset, SAFE_TX_LEN)
            structHash := keccak256(m, add(0x20, SAFE_TX_LEN))
        }
        return _eip712(safe, structHash);
    }

    /// The hash of SafeMessage(message) for `safe` on this chain, from keccak256(message), as the fallback handler
    /// computes it (getMessageHashForSafe)
    function _safeMessageHash(address safe, bytes32 messageHash) internal view returns (bytes32) {
        return _eip712(safe, keccak256(abi.encode(SAFE_MSG_TYPEHASH, messageHash)));
    }

    /// keccak256(0x1901 ‖ Safe's domain separator on this chain ‖ structHash)
    function _eip712(address safe, bytes32 structHash) internal view returns (bytes32) {
        bytes32 domain = keccak256(abi.encode(SAFE_DOMAIN_TYPEHASH, block.chainid, safe));
        return keccak256(abi.encodePacked(bytes2(0x1901), domain, structHash));
    }

    /// The public seed of `device`'s packed tree `word` for `safe` (treeSeed with the tree's generation and start)
    function _seed(address safe, uint256 device, uint256 word) internal view returns (uint128) {
        // forge-lint: disable-next-line(unsafe-typecast)
        return treeSeed(safe, uint8(device), uint16(word >> 48), uint64((word >> 8) & MAX_START));
    }

    // --- keys ---

    /// `device`'s generation | ACTIVE while it is active. The main key, device 0, is active at its generation.
    function _state(uint256 device) internal view returns (uint256) {
        return device == 0 ? uint256(_generation) | ACTIVE : _devices[device].state & (GENERATION_MASK | ACTIVE);
    }

    /// The verifier and key that sign for `device`, and the device's generation. The key is 0, which signs nothing,
    /// unless the device is active (on the implementation, device 0 has no key either).
    function _signer(uint256 device) internal view returns (address verifier, bytes32 key, uint256 generation) {
        if (device == 0) {
            MainKey memory m = _mainKey();
            return (m.verifier, m.key, m.generation);
        }
        Device storage d = _devices[device];
        uint256 state = d.state;
        generation = state & GENERATION_MASK;
        if (state & ACTIVE != 0) {
            // the high 160 bits
            // forge-lint: disable-next-line(unsafe-typecast)
            verifier = address(uint160(state >> VERIFIER_SHIFT));
            key = d.key;
        }
    }

    /// The main key: from storage after the first update, before it from the proxy's code; none on the implementation
    /// itself.
    function _mainKey() internal view returns (MainKey memory m) {
        m.updates = _updates;
        if (m.updates != 0) {
            m.verifier = _verifier;
            m.key = _key;
            m.generation = _generation;
        } else if (address(this) != IMPLEMENTATION) {
            address verifier;
            bytes32 key;
            assembly ("memory-safe") {
                // [verifier: 20][key: 32] after the proxy code, in scratch space; a shorter code reads as zeros
                extcodecopy(address(), 0x00, ARGS_OFFSET, 0x34)
                verifier := shr(96, mload(0x00))
                key := mload(0x14)
            }
            m.verifier = verifier;
            m.key = key;
        }
    }

    /// Whether `sig` is `device`'s authorization of `digest` through `verifier` and `key`: a signature, or for the main
    /// key (device 0) also a claim, [0x02], once a checker is named. False without a key.
    function _authorized(uint256 device, address verifier, bytes32 key, bytes32 digest, bytes calldata sig)
        internal
        view
        returns (bool)
    {
        if (_signed(verifier, key, digest, sig)) return true;
        if (device != 0 || key == 0 || sig.length != 1 || uint8(sig[0]) != KEY_CLAIM) return false;
        address checker = _checker;
        return checker != address(0) && _claimed(checker, key, digest);
    }

    /// Whether `sig` is [0x01][proof] and `verifier` accepts the proof for `key` and `digest`; false without a key
    function _signed(address verifier, bytes32 key, bytes32 digest, bytes calldata sig) internal view returns (bool) {
        if (key == 0 || sig.length == 0 || uint8(sig[0]) != KEY_SIGNATURE) return false;
        return ProofCheck.check(verifier, key, digest, sig[1:]);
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
}
