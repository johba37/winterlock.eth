// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console} from "forge-std/Test.sol";
import {ICombinedOwner} from "../src/safe/ICombinedOwner.sol";
import {CombinedOwnerFactory} from "../src/safe/CombinedOwnerFactory.sol";
import {StatelessVerifierAdapter} from "../src/protocol/StatelessVerifierAdapter.sol";
import {IWotsVerifier} from "../src/interfaces/IWotsVerifier.sol";
import {WotsParams, WotsKey, Ops} from "./utils/WotsSigner.sol";
import {StatelessSigner} from "./utils/StatelessSigner.sol";
import {SafeTx, SafeHarness, OwnerSigner} from "./utils/SafeHarness.sol";
import {CombinedOwnerBase} from "./utils/CombinedOwnerHarness.sol";

/// Stands in for a Safe in the approved kind's test: only signedMessages, which SignMessageLib sets in a real Safe
contract ApprovedMessagesStub {
    mapping(bytes32 => uint256) public signedMessages;

    function approve(bytes32 safeMessageHash) external {
        signedMessages[safeMessageHash] = 1;
    }
}

/// CombinedOwner on its own: the first main key in the proxy, the adapter, devices with their verifiers, trees and
/// transactions per device, messages, updates that keep or reset what the main key certified, the update's
/// signatures, and claims. The Safe integration and the gas figures are in test/integration/SafeCombinedOwner.t.sol.
/// The transaction, message and approved paths are WinterlockOwner v2's, tested in depth in test/WinterlockOwner.t.sol;
/// here they are checked once each, against the main key's generation and the devices' verifiers.
contract CombinedOwnerTest is CombinedOwnerBase {
    address internal safeA = makeAddr("safe A");
    address internal safeB = makeAddr("safe B");
    address internal recipient = makeAddr("recipient");
    bytes32 internal msgHash = keccak256("a message");

    function setUp() public {
        _deployOwner();
    }

    // --- helpers ---

    function _safeTxHash(address safe, SafeTx memory t) internal view returns (bytes32) {
        bytes32 typeHash = keccak256(
            "SafeTx(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 nonce)"
        );
        bytes32 structHash = keccak256(bytes.concat(typeHash, SafeHarness.words(t)));
        return keccak256(abi.encodePacked(bytes2(0x1901), _safeDomain(safe), structHash));
    }

    function _safeDomain(address safe) internal view returns (bytes32) {
        return keccak256(
            abi.encode(keccak256("EIP712Domain(uint256 chainId,address verifyingContract)"), block.chainid, safe)
        );
    }

    function _safeMessageHash(address safe, bytes32 h) internal view returns (bytes32) {
        bytes32 structHash = keccak256(abi.encode(keccak256("SafeMessage(bytes message)"), h));
        return keccak256(abi.encodePacked(bytes2(0x1901), _safeDomain(safe), structHash));
    }

    /// Whether the owner takes a transfer at `nonce` for `safe`, signed by `device`'s tree `t` (from `start`)
    function _txValid(WotsKey memory t, uint8 device, uint64 start, address safe, uint256 nonce)
        internal
        view
        returns (bool)
    {
        SafeTx memory st = SafeHarness.transfer(recipient, 1 ether, nonce);
        bytes32 h = _safeTxHash(safe, st);
        return owner.isValidSignature(h, _txSig(t, device, start, safe, st, h)) == MAGIC;
    }

    function _assertMainKey(address verifier, bytes32 key, address chk, uint64 updates, uint16 generation)
        internal
        view
    {
        (address v, bytes32 k, address c, uint64 u, uint16 g) = owner.mainKey();
        assertEq(v, verifier, "verifier");
        assertEq(k, key, "key");
        assertEq(c, chk, "checker");
        assertEq(u, updates, "updates");
        assertEq(g, generation, "generation");
    }

    /// Sends `cd` to the owner, which must refuse it with InvalidUpdate
    function _refusedUpdate(bytes memory cd) internal {
        (bool ok, bytes memory ret) = address(owner).call(cd);
        assertFalse(ok, "update taken");
        assertEq(ret, abi.encodeWithSelector(ICombinedOwner.InvalidUpdate.selector));
    }

    function _call(bytes memory cd) internal returns (bool ok) {
        (ok,) = address(owner).call(cd);
    }

    /// Creates `initCode` with CREATE; returns the constructor's revert data, or "" if the contract was created
    function _create(bytes memory initCode) internal returns (bytes memory err) {
        address created;
        assembly ("memory-safe") {
            created := create(0, add(initCode, 0x20), mload(initCode))
        }
        if (created == address(0)) {
            err = new bytes(0);
            assembly ("memory-safe") {
                err := mload(0x40)
                mstore(err, returndatasize())
                returndatacopy(add(err, 0x20), 0, returndatasize())
                mstore(0x40, add(add(err, 0x20), and(add(returndatasize(), 31), not(31))))
            }
        }
    }

    /// The board, certified at generation 1 by the first main key, with its tree for safeA from nonce 0; and the main
    /// key's tree for safeA from nonce 0
    function _boardAndTrees() internal returns (WotsKey memory mainTree, WotsKey memory boardTree) {
        mainTree = _tree("main", 0, 0, safeA, 0);
        assertTrue(_enrollF(safeA, 0, 0, mainTree, 0, mainSk), "main key's tree");
        assertTrue(_certifyF(BOARD, 1, boardSk), "board");
        boardTree = _tree("board", BOARD, 1, safeA, 0);
        assertTrue(_enrollF(safeA, BOARD, 1, boardTree, 0, boardSk), "board's tree");
    }

    // --- construction ---

    /// The implementation takes parameter set D6 only and needs a WOTS verifier; the factory checks the implementation and
    /// the first main key; the adapter needs a verifier. Created with CREATE, as in WinterlockOwnerTest.
    function test_constructorChecks() public {
        bytes memory invalidConfig = abi.encodeWithSelector(ICombinedOwner.InvalidConfig.selector);
        bytes memory code = vm.getCode(OWNER_ARTIFACT);
        // D6 only, which WotsVerifierD6 checks: not 32-byte hashes, not SHA-256, not a checksum, not D6 with bits
        // 24..31 set (which the verifier doesn't read)
        assertEq(
            _create(abi.encodePacked(code, abi.encode(Ops.params(WotsParams(32, 560, 4, 0)), wots))), invalidConfig
        );
        assertEq(
            _create(abi.encodePacked(code, abi.encode(Ops.params(WotsParams(24, 431, 4, 1)), wots))), invalidConfig
        );
        assertEq(_create(abi.encodePacked(code, abi.encode(Ops.params(WotsParams(24, 0, 4, 0)), wots))), invalidConfig);
        assertEq(_create(abi.encodePacked(code, abi.encode(Ops.params(_p()) | (1 << 24), wots))), invalidConfig);
        assertEq(_create(abi.encodePacked(code, abi.encode(Ops.params(_p()), makeAddr("nothing")))), invalidConfig);
        assertEq(_create(abi.encodePacked(code, abi.encode(Ops.params(_p()), wots))), ""); // control

        bytes memory invalidImpl = abi.encodeWithSelector(CombinedOwnerFactory.InvalidImplementation.selector);
        bytes memory factoryCode = type(CombinedOwnerFactory).creationCode;
        assertEq(_create(abi.encodePacked(factoryCode, abi.encode(address(owner)))), invalidImpl); // a proxy
        assertEq(_create(abi.encodePacked(factoryCode, abi.encode(makeAddr("nothing")))), invalidImpl);
        assertEq(_create(abi.encodePacked(factoryCode, abi.encode(address(impl)))), ""); // control

        vm.expectRevert(CombinedOwnerFactory.InvalidKey.selector); // a verifier without code
        factory.deploy(makeAddr("nothing"), _pub(mainSk));
        vm.expectRevert(CombinedOwnerFactory.InvalidKey.selector);
        factory.deploy(address(adapter), 0);

        bytes memory adapterCode = type(StatelessVerifierAdapter).creationCode;
        assertEq(
            _create(abi.encodePacked(adapterCode, abi.encode(makeAddr("nothing")))),
            abi.encodeWithSelector(StatelessVerifierAdapter.InvalidVerifier.selector)
        );
    }

    /// The first main key is in the proxy's code, and the owner's address follows from it and its verifier. The
    /// implementation has no main key and takes no update.
    function test_firstMainKey() public {
        _assertMainKey(address(adapter), _pub(mainSk), address(0), 0, 0);
        (address v0, bytes32 k0, uint16 g0, bool active) = owner.devices(0);
        assertEq(v0, address(adapter));
        assertEq(k0, _pub(mainSk));
        assertEq(g0, 0);
        assertTrue(active);

        assertEq(address(owner).code.length, 45 + 20 + 32);
        assertEq(factory.predict(address(adapter), _pub(mainSk)), address(owner));
        assertEq(factory.deploy(address(adapter), _pub(mainSk)), address(owner)); // again: the same owner
        assertTrue(factory.predict(protocolVerifier, _pub(mainSk)) != address(owner), "the verifier is in the address");

        (address verifier, bytes32 key,,,) = impl.mainKey();
        assertEq(verifier, address(0));
        assertEq(key, 0);
        (,,, active) = impl.devices(0);
        assertFalse(active);
        bytes32 digest = impl.updateDigest(0, address(adapter), _pub(mainSk), address(0), false);
        vm.expectRevert(ICombinedOwner.InvalidUpdate.selector);
        impl.update(address(adapter), _pub(mainSk), address(0), false, _signF(mainSk, digest), "");
    }

    /// The adapter returns the word 1 for a valid leanSphincs-f signature and reverts for anything else; it costs a
    /// call on top of the verifier's.
    function test_adapter() public {
        bytes32 digest = keccak256("a digest");
        bytes memory sig = StatelessSigner.sign(mainSk, digest);
        bytes32 key = _pub(mainSk);
        (bool ok, bytes memory ret) = address(adapter).call(abi.encodePacked(key, digest, sig));
        assertTrue(ok);
        assertEq(ret, abi.encode(uint256(1)));
        uint256 viaAdapter = vm.lastCallGas().gasTotalUsed;

        (ok,) = address(adapter).call(abi.encodePacked(key, keccak256("another digest"), sig));
        assertFalse(ok, "another digest");
        (ok,) = address(adapter).call(abi.encodePacked(_pub(boardSk), digest, sig));
        assertFalse(ok, "another key");
        sig[1000] ^= 0x01;
        (ok,) = address(adapter).call(abi.encodePacked(key, digest, sig));
        assertFalse(ok, "a flipped byte");
        sig[1000] ^= 0x01;
        assembly ("memory-safe") {
            mstore(sig, sub(mload(sig), 1))
        }
        (ok,) = address(adapter).call(abi.encodePacked(key, digest, sig));
        assertFalse(ok, "one byte short");
        assembly ("memory-safe") {
            mstore(sig, add(mload(sig), 1))
        }
        (ok,) = address(adapter).call(abi.encodePacked(key));
        assertFalse(ok, "no digest");

        // the same signature on the verifier itself
        (ok, ret) = verifierF.call(
            abi.encodeWithSignature(
                "verify(bytes32,bytes32,bytes32,bytes)",
                bytes32(uint256(key) << 128),
                key & bytes32(~uint256(type(uint128).max)),
                digest,
                sig
            )
        );
        assertTrue(ok);
        assertEq(ret, abi.encode(true));
        uint256 direct = vm.lastCallGas().gasTotalUsed;
        console.log("leanSphincs-f verification as a transaction, direct  ", direct);
        console.log("leanSphincs-f verification as a transaction, adapter ", viaAdapter);
        console.log("calldata of each: 4 + 4 x 32 + 32 + 4,660 bytes, against 64 + 4,660; the rest is the call");
    }

    // --- devices ---

    /// Devices as in v2, with the verifier named in the certificate: generations only grow, only the main key
    /// certifies and revokes, devices 1 to 3 only, and a certificate counts only for its verifier.
    function test_devices() public {
        assertTrue(_certifyF(BOARD, 1, boardSk));
        (address v, bytes32 k, uint16 g, bool active) = owner.devices(BOARD);
        assertEq(v, address(adapter));
        assertEq(k, _pub(boardSk));
        assertEq(g, 1);
        assertTrue(active);
        // the same certificate again, a generation ahead
        assertFalse(_certifyF(BOARD, 1, boardSk));
        assertFalse(_certifyF(LAPTOP, 2, laptopSk));

        bytes memory sig = _signF(mainSk, _deviceDigest(LAPTOP, 1, laptopSk));
        // device 0 is the main key; there is no device 4; a verifier without code; no key
        assertFalse(_call(_certifyCall(0, 1, laptopSk, sig)));
        assertFalse(_call(_certifyCall(4, 1, laptopSk, sig)));
        assertFalse(
            _call(abi.encodeCall(ICombinedOwner.certifyDevice, (LAPTOP, 1, makeAddr("nothing"), _pub(laptopSk), sig)))
        );
        assertFalse(_call(abi.encodeCall(ICombinedOwner.certifyDevice, (LAPTOP, 1, address(adapter), bytes32(0), sig))));
        // the certificate names the verifier
        assertFalse(
            _call(abi.encodeCall(ICombinedOwner.certifyDevice, (LAPTOP, 1, protocolVerifier, _pub(laptopSk), sig)))
        );
        // a device key can't certify another
        assertFalse(_call(_certifyCall(LAPTOP, 1, laptopSk, _signF(boardSk, _deviceDigest(LAPTOP, 1, laptopSk)))));
        assertTrue(_call(_certifyCall(LAPTOP, 1, laptopSk, sig))); // control

        bytes memory revocation = _signF(mainSk, _revocationDigest(BOARD, 1));
        assertFalse(_call(abi.encodeCall(ICombinedOwner.revokeDevice, (BOARD, 2, revocation))), "not at generation 2");
        assertFalse(
            _call(
                abi.encodeCall(ICombinedOwner.revokeDevice, (BOARD, 1, _signF(boardSk, _revocationDigest(BOARD, 1))))
            ),
            "by the device itself"
        );
        assertTrue(_call(abi.encodeCall(ICombinedOwner.revokeDevice, (BOARD, 1, revocation))));
        (v, k, g, active) = owner.devices(BOARD);
        assertEq(g, 1);
        assertFalse(active);
        assertFalse(_call(abi.encodeCall(ICombinedOwner.revokeDevice, (BOARD, 1, revocation))), "revoked already");
        assertTrue(_certifyF(BOARD, 2, boardSk));
        (,, g, active) = owner.devices(BOARD);
        assertEq(g, 2);
        assertTrue(active);
    }

    // --- transactions and messages ---

    /// One-time keys as in v2: a tree per Safe and device, certified by the device's key (the main key for device 0),
    /// bound to its nonces; start nonces only grow within a generation.
    function test_transactions() public {
        (WotsKey memory mainTree, WotsKey memory boardTree) = _boardAndTrees();
        assertTrue(_txValid(mainTree, 0, 0, safeA, 0));
        assertTrue(_txValid(mainTree, 0, 0, safeA, 7)); // a height-4 tree holds nonces 0 to 7
        // nonce 8 is past the tree: the owner takes no key for it, here the tree's key 0
        SafeTx memory st = SafeHarness.transfer(recipient, 1 ether, 8);
        bytes32 h = _safeTxHash(safeA, st);
        assertEq(owner.isValidSignature(h, OwnerSigner.txSignatureWithKey(mainTree, 0, 0, 0, safeA, st, h)), INVALID);
        assertFalse(_txValid(mainTree, 0, 0, safeB, 0), "no tree for safe B");
        assertTrue(_txValid(boardTree, BOARD, 0, safeA, 0));
        assertFalse(_txValid(boardTree, 0, 0, safeA, 0), "the board's tree as the main key's");
        assertFalse(_txValid(boardTree, LAPTOP, 0, safeA, 0), "as another device's");

        // a device's tree is its own key's to certify, not the main key's
        WotsKey memory t = _tree("board", BOARD, 1, safeB, 0);
        assertFalse(_enrollF(safeB, BOARD, 1, t, 0, mainSk));
        assertTrue(_enrollF(safeB, BOARD, 1, t, 0, boardSk));
        // within a generation, a tree's start must pass the stored one's
        assertFalse(_enrollF(safeA, 0, 0, mainTree, 0, mainSk));
        WotsKey memory next = _tree("main", 0, 0, safeA, 8);
        assertTrue(_enrollF(safeA, 0, 0, next, 8, mainSk));
        assertTrue(_txValid(next, 0, 8, safeA, 8));
        assertFalse(_txValid(mainTree, 0, 0, safeA, 0), "replaced");
    }

    /// SafeMessages by the main key and by a device, in the key signature form [0x01][signature]; the approved kind.
    function test_messages() public {
        bytes32 smh = _safeMessageHash(safeA, msgHash);
        bytes memory sig = _messageSig(0, safeA, msgHash, _signF(mainSk, owner.messageDigest(safeA, 0, 0, smh)));
        assertEq(owner.isValidSignature(smh, sig), MAGIC);
        assertEq(owner.isValidSignature(_safeMessageHash(safeB, msgHash), sig), INVALID, "another Safe's hash");

        assertTrue(_certifyF(BOARD, 1, boardSk));
        bytes memory boardSig = StatelessSigner.sign(boardSk, owner.messageDigest(safeA, BOARD, 1, smh));
        assertEq(
            owner.isValidSignature(smh, _messageSig(BOARD, safeA, msgHash, abi.encodePacked(SIGNATURE, boardSig))),
            MAGIC
        );
        assertEq(owner.isValidSignature(smh, _messageSig(BOARD, safeA, msgHash, boardSig)), INVALID, "no kind byte");
        assertEq(owner.isValidSignature(smh, _messageSig(BOARD, safeA, msgHash, "")), INVALID, "no signature");
        assertEq(
            owner.isValidSignature(smh, _messageSig(LAPTOP, safeA, msgHash, abi.encodePacked(SIGNATURE, boardSig))),
            INVALID
        );

        ApprovedMessagesStub stub = new ApprovedMessagesStub();
        bytes32 stubHash = _safeMessageHash(address(stub), msgHash);
        bytes memory approved = abi.encodePacked(uint8(0x03), address(stub), msgHash);
        assertEq(owner.isValidSignature(stubHash, approved), INVALID);
        stub.approve(stubHash);
        assertEq(owner.isValidSignature(stubHash, approved), MAGIC);
    }

    // --- updates ---

    /// An update that keeps: the first main key (leanSphincs-f) moves to the protocol key type. The address, the
    /// devices, their trees and the main key's trees stay; the old key's messages and certificates stop counting.
    function test_updateKeeps() public {
        (WotsKey memory mainTree, WotsKey memory boardTree) = _boardAndTrees();
        bytes memory oldMessage = _mainMessage(_signF(mainSk, _mainMessageDigest()));
        assertEq(owner.isValidSignature(_safeMessageHash(safeA, msgHash), oldMessage), MAGIC);

        bytes32 digest = _updateDigest(protocolVerifier, _pk(0), address(0), false);
        bytes memory cd =
            _updateCall(protocolVerifier, _pk(0), address(0), false, _signF(mainSk, digest), _signed(0, digest));
        vm.expectEmit(address(owner));
        emit ICombinedOwner.Updated(1, protocolVerifier, _pk(0), address(0), false);
        assertTrue(_call(cd));
        _assertMainKey(protocolVerifier, _pk(0), address(0), 1, 0);
        _checkKept(mainTree, boardTree, oldMessage);
    }

    function _checkKept(WotsKey memory mainTree, WotsKey memory boardTree, bytes memory oldMessage) internal {
        assertTrue(_txValid(mainTree, 0, 0, safeA, 0), "the main key's tree stays");
        assertTrue(_txValid(boardTree, BOARD, 0, safeA, 1), "the board's tree stays");
        (,,, bool active) = owner.devices(BOARD);
        assertTrue(active);

        bytes32 smh = _safeMessageHash(safeA, msgHash);
        assertEq(owner.isValidSignature(smh, oldMessage), INVALID, "the old key's message");
        assertEq(owner.isValidSignature(smh, _mainMessage(_signed(0, _mainMessageDigest()))), MAGIC);
        assertFalse(_certifyF(LAPTOP, 1, laptopSk), "the old key certifies nothing");
        assertTrue(_call(_certifyCall(LAPTOP, 1, laptopSk, _signed(0, _deviceDigest(LAPTOP, 1, laptopSk)))));
    }

    /// The main key's SafeMessage signature of `msgHash` for safeA, with `keySig`, and what its key signs at
    /// generation 0
    function _mainMessage(bytes memory keySig) internal view returns (bytes memory) {
        return _messageSig(0, safeA, msgHash, keySig);
    }

    function _mainMessageDigest() internal view returns (bytes32) {
        return owner.messageDigest(safeA, 0, 0, _safeMessageHash(safeA, msgHash));
    }

    /// An update that resets, here with the same key: the main key's generation grows, its trees end, every device is
    /// revoked and its trees end. Devices come back at their next generation, the main key's trees at its new one.
    function test_updateResets() public {
        (WotsKey memory mainTree, WotsKey memory boardTree) = _boardAndTrees();
        // signed before the reset and never sent: a certificate of a second device and a revocation of the board's
        // next generation
        bytes memory unsentCertificate = _signF(mainSk, _deviceDigest(LAPTOP, 1, laptopSk));
        bytes memory unsentRevocation = _signF(mainSk, _revocationDigest(BOARD, 2));
        bytes32 digest = _updateDigest(address(adapter), _pub(mainSk), address(0), true);
        assertTrue(_call(_updateCall(address(adapter), _pub(mainSk), address(0), true, _signF(mainSk, digest), "")));
        _assertMainKey(address(adapter), _pub(mainSk), address(0), 1, 1);
        (,, uint16 g0,) = owner.devices(0);
        assertEq(g0, 1);

        assertFalse(_txValid(mainTree, 0, 0, safeA, 0), "the main key's tree ended");
        assertFalse(_txValid(boardTree, BOARD, 0, safeA, 0), "the board's tree ended");
        (,, uint16 g, bool active) = owner.devices(BOARD);
        assertEq(g, 1);
        assertFalse(active);

        assertFalse(_certifyF(BOARD, 1, boardSk), "the old certificate");
        assertTrue(_certifyF(BOARD, 2, boardSk));
        assertFalse(_txValid(boardTree, BOARD, 0, safeA, 0), "a tree of generation 1");
        _checkUnsentAfterReset(unsentCertificate, unsentRevocation);
        _checkMainTreesAfterReset(mainTree);
    }

    /// A reset with the same key ends what the main key signed before it and nobody sent yet
    function _checkUnsentAfterReset(bytes memory certificate, bytes memory revocation) internal {
        assertFalse(_call(_certifyCall(LAPTOP, 1, laptopSk, certificate)), "a certificate signed before the reset");
        assertFalse(
            _call(abi.encodeCall(ICombinedOwner.revokeDevice, (BOARD, 2, revocation))), "a revocation signed before it"
        );
        assertTrue(_certifyF(LAPTOP, 1, laptopSk), "signed after it");
        assertTrue(
            _call(abi.encodeCall(ICombinedOwner.revokeDevice, (BOARD, 2, _signF(mainSk, _revocationDigest(BOARD, 2)))))
        );
    }

    function _checkMainTreesAfterReset(WotsKey memory mainTree) internal {
        // the old certificate of the main key's tree is for generation 0
        bytes memory oldCertificate = _signF(mainSk, _certificateDigest(mainTree, safeA, 0, 0, 0));
        assertFalse(_enroll(safeA, 0, mainTree, 0, oldCertificate));
        // a new generation's tree may start anywhere
        WotsKey memory t = _tree("main", 0, 1, safeA, 0);
        assertTrue(_enrollF(safeA, 0, 1, t, 0, mainSk));
        assertTrue(_txValid(t, 0, 0, safeA, 0));
    }

    /// Only the main key updates, by signature; a new key signs through its own verifier; the digest binds the
    /// number of updates and whether it resets.
    function test_updateSignatures() public {
        bytes32 pk = _pk(0);
        bytes32 digest = _updateDigest(protocolVerifier, pk, address(0), false);
        bytes memory oldSig = _signF(mainSk, digest);
        bytes memory newSig = _signed(0, digest);

        assertTrue(_certifyF(BOARD, 1, boardSk));
        _refusedUpdate(_updateCall(protocolVerifier, pk, address(0), false, _signF(boardSk, digest), newSig));
        _refusedUpdate(_updateCall(protocolVerifier, pk, address(0), false, oldSig, ""));
        _refusedUpdate(_updateCall(protocolVerifier, pk, address(0), false, newSig, newSig));
        _refusedUpdate(_updateCall(protocolVerifier, pk, address(0), true, oldSig, newSig)); // signed to keep
        _refusedUpdate(_updateCall(makeAddr("nothing"), pk, address(0), false, oldSig, newSig));
        _refusedUpdate(_updateCall(protocolVerifier, bytes32(0), address(0), false, oldSig, newSig));
        _refusedUpdate(_updateCall(protocolVerifier, pk, makeAddr("nothing"), false, oldSig, newSig));
        // the protocol key through the adapter, the leanSphincs-f key's verifier: it can't sign there
        bytes32 other = _updateDigest(address(adapter), pk, address(0), false);
        _refusedUpdate(_updateCall(address(adapter), pk, address(0), false, _signF(mainSk, other), _signed(0, other)));

        assertTrue(_call(_updateCall(protocolVerifier, pk, address(0), false, oldSig, newSig)));
        _refusedUpdate(_updateCall(protocolVerifier, pk, address(0), false, oldSig, newSig)); // once

        // the same key again: one signature, the new key's
        bytes32 again = _updateDigest(protocolVerifier, pk, address(0), false);
        _refusedUpdate(_updateCall(protocolVerifier, pk, address(0), false, _signed(0, again), _signed(0, again)));
        assertTrue(_call(_updateCall(protocolVerifier, pk, address(0), false, _signed(0, again), "")));
        (,,, uint64 updates,) = owner.mainKey();
        assertEq(updates, 2);
    }

    /// Once an update names a checker, a claim stands in for the main key's signature in everything but updates.
    /// Devices' claims count for nothing.
    function test_claims() public {
        bytes32 smh = _safeMessageHash(safeA, msgHash);
        bytes32 key = _pub(mainSk);
        checker.set(key, owner.messageDigest(safeA, 0, 0, smh), true);
        bytes memory claim = abi.encodePacked(CLAIM);
        assertEq(owner.isValidSignature(smh, _messageSig(0, safeA, msgHash, claim)), INVALID, "no checker yet");

        bytes32 digest = _updateDigest(address(adapter), key, address(checker), false);
        assertTrue(_call(_updateCall(address(adapter), key, address(checker), false, _signF(mainSk, digest), "")));
        assertEq(owner.isValidSignature(smh, _messageSig(0, safeA, msgHash, claim)), MAGIC);
        assertEq(
            owner.isValidSignature(smh, _messageSig(0, safeA, msgHash, abi.encodePacked(CLAIM, uint8(0)))),
            INVALID,
            "a claim is one byte"
        );
        checker.set(key, owner.messageDigest(safeA, 0, 0, smh), false);
        assertEq(owner.isValidSignature(smh, _messageSig(0, safeA, msgHash, claim)), INVALID, "not vouched for");

        // a claim certifies a device, enrols the main key's tree, revokes a device
        checker.set(key, _deviceDigest(BOARD, 1, boardSk), true);
        assertTrue(_call(_certifyCall(BOARD, 1, boardSk, claim)));
        WotsKey memory t = _tree("main", 0, 0, safeA, 0);
        checker.set(key, _certificateDigest(t, safeA, 0, 0, 0), true);
        assertTrue(_enroll(safeA, 0, t, 0, claim));
        assertTrue(_txValid(t, 0, 0, safeA, 0));

        // a device's claim counts for nothing, even when the checker vouches for its key
        checker.set(_pub(boardSk), owner.messageDigest(safeA, BOARD, 1, smh), true);
        assertEq(owner.isValidSignature(smh, _messageSig(BOARD, safeA, msgHash, claim)), INVALID);
        WotsKey memory bt = _tree("board", BOARD, 1, safeA, 0);
        checker.set(_pub(boardSk), _certificateDigest(bt, safeA, BOARD, 1, 0), true);
        assertFalse(_enroll(safeA, BOARD, bt, 0, claim));

        // a claim never updates
        bytes32 next = _updateDigest(address(adapter), key, address(0), false);
        checker.set(key, next, true);
        _refusedUpdate(_updateCall(address(adapter), key, address(0), false, claim, ""));

        checker.set(key, _revocationDigest(BOARD, 1), true);
        assertTrue(_call(abi.encodeCall(ICombinedOwner.revokeDevice, (BOARD, 1, claim))));
        (,,, bool active) = owner.devices(BOARD);
        assertFalse(active);
    }
}
