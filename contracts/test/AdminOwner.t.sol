// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAdminOwner} from "../src/safe/IAdminOwner.sol";
import {AdminOwnerDeployment} from "../script/DeployAdminOwner.s.sol";
import {IWotsVerifier} from "../src/interfaces/IWotsVerifier.sol";
import {WotsKey, WotsSigner} from "./utils/WotsSigner.sol";
import {SafeTx, SafeHarness} from "./utils/SafeHarness.sol";
import {AdminOwnerBase, MockKeyVerifier, MockKeys, MockSafe} from "./utils/AdminOwnerHarness.sol";

/// AdminOwner's state machine, call by call, against the model in formal/owner (Owner.Model): what each call changes,
/// what it refuses, and which signatures count afterwards. The keys are mock keys (MockKeyVerifier), so the tests are
/// about the owner's bookkeeping; the one-time signatures are real (WotsVerifierD6 at the address in the owner's code).
/// The real key verifier and a real Safe: test/integration/SafeAdminOwner.t.sol.
contract AdminOwnerTest is AdminOwnerBase {
    MockKeyVerifier internal mock;
    /// The same verifier at another address: another key type, as far as the owner can tell
    MockKeyVerifier internal other;
    IAdminOwner internal owner;
    bytes32 internal constant ADMIN = keccak256("admin key");
    bytes32 internal constant ADMIN2 = keccak256("second admin key");
    bytes32 internal constant EXT = keccak256("extension key");
    bytes32 internal constant PHONE = keccak256("phone key");
    address internal safe = makeAddr("safe");

    function setUp() public {
        _deployShared();
        mock = new MockKeyVerifier();
        other = new MockKeyVerifier();
        owner = _deployOwner(address(mock), ADMIN);
    }

    // --- helpers ---

    function _sig(bytes32 key, bytes32 digest) internal pure returns (bytes memory) {
        return abi.encode(MockKeys.sign(key, digest));
    }

    /// The call must fail, and without revert data
    function _fails(bytes memory cd) internal {
        (bool ok, bytes memory ret) = address(owner).call(cd);
        assertFalse(ok, "call taken");
        assertEq(ret.length, 0, "revert data");
    }

    /// `slot` at operation `number`, expecting what the slot holds now
    function _setCall(bytes32 admin, uint256 number, uint256 slot, address verifier, bytes32 key)
        internal
        view
        returns (bytes memory)
    {
        (address wasV, bytes32 wasK) = slot < 4 ? _was(owner, slot) : (address(0), bytes32(0));
        return _setCallAt(admin, number, slot, wasV, wasK, verifier, key);
    }

    /// `slot` at operation `number`, expecting (wasV, wasK) there
    function _setCallAt(
        bytes32 admin,
        uint256 number,
        uint256 slot,
        address wasV,
        bytes32 wasK,
        address verifier,
        bytes32 key
    ) internal view returns (bytes memory) {
        bytes memory sig = _sig(admin, _slotDigest(owner, number, slot, wasV, wasK, verifier, key));
        return abi.encodeCall(IAdminOwner.setSlot, (slot, wasV, wasK, verifier, key, sig));
    }

    /// The next admin operation, by the admin key `admin`: `slot` holds `key` (checked by `mock`), or is empty
    function _set(bytes32 admin, uint256 slot, bytes32 key) internal {
        (bool ok,) =
            address(owner).call(_setCall(admin, _counter(owner) + 1, slot, key == 0 ? address(0) : address(mock), key));
        assertTrue(ok, "setSlot refused");
    }

    function _updateCall(bytes32 admin, uint256 number, address verifier, bytes32 key, bool reset, bool withNew)
        internal
        view
        returns (bytes memory)
    {
        bytes32 digest = _updateDigest(owner, number, verifier, key, reset);
        return abi.encodeCall(
            IAdminOwner.update, (verifier, key, reset, _sig(admin, digest), withNew ? _sig(key, digest) : bytes(""))
        );
    }

    function _enrollCall(bytes32 key, uint256 slot, uint256 setting, WotsKey memory tree, uint256 start)
        internal
        view
        returns (bytes memory)
    {
        return abi.encodeCall(
            IAdminOwner.enroll,
            (
                safe,
                slot,
                tree.root,
                tree.height,
                start,
                _sig(key, _treeDigest(owner, safe, slot, setting, tree.root, tree.height, start))
            )
        );
    }

    /// `key`, in `slot` at `setting`, enrols a tree of height H for the Safe from `start`
    function _enrol(bytes32 key, uint256 slot, uint256 setting, uint256 start) internal returns (WotsKey memory tree) {
        tree = _tree(owner, "device", safe, slot, setting, start, H);
        (bool ok,) = address(owner).call(_enrollCall(key, slot, setting, tree, start));
        assertTrue(ok, "enroll refused");
    }

    function _counts(bytes32 hash, bytes memory signature) internal view returns (bool) {
        (bool ok, bytes memory ret) = address(owner).staticcall(abi.encodeWithSelector(MAGIC, hash, signature));
        if (!ok) {
            assertEq(ret.length, 0, "revert data");
            return false;
        }
        assertEq(ret, abi.encode(MAGIC), "neither the magic value nor a revert");
        return true;
    }

    /// Whether a transfer of the Safe at `nonce` counts when signed with `tree` (enrolled from `start`) for `slot`
    function _txCounts(WotsKey memory tree, uint256 slot, uint256 start, uint256 nonce, uint256 which)
        internal
        view
        returns (bool)
    {
        SafeTx memory t = SafeHarness.transfer(address(0xbeef), 1 gwei, nonce);
        bytes32 h = _safeTxHash(safe, t);
        return _counts(h, _txSig(tree, start, which, slot, safe, t, h));
    }

    // --- deployment ---

    function test_deployment() public {
        address code = AdminOwnerDeployment.predictCode();
        assertEq(code.code, vm.getDeployedCode("AdminOwner.sol:AdminOwner"), "AdminOwner's code");
        assertEq(address(owner), AdminOwnerDeployment.predict(address(mock), ADMIN), "address");
        assertEq(address(owner).code, AdminOwnerDeployment.proxyCode(code), "the member's proxy");
        assertEq(AdminOwnerDeployment.initCode(code, address(mock), ADMIN).length, 128);
        // words 0 and 1 are the first admin key, and nothing else is stored
        assertEq(_word(owner, 0), uint256(uint160(address(mock))) << 96);
        assertEq(_word(owner, 1), uint256(ADMIN));
        (address v, bytes32 k) = _admin(owner);
        assertEq(v, address(mock));
        assertEq(k, ADMIN);
        assertEq(_counter(owner), 0);
        for (uint256 i = 2; i < 8; ++i) {
            assertEq(_word(owner, i), 0);
        }
        // the address is the first admin key's: deploying again gives the same owner, another key another
        assertEq(AdminOwnerDeployment.deploy(address(mock), ADMIN), address(owner));
        assertTrue(AdminOwnerDeployment.predict(address(mock), ADMIN2) != address(owner));
        assertTrue(AdminOwnerDeployment.predict(address(other), ADMIN) != address(owner));
    }

    /// AdminOwner's code, called directly, has no admin key and accepts nothing
    function test_codeItself() public {
        IAdminOwner code = IAdminOwner(AdminOwnerDeployment.predictCode());
        (bool ok,) = address(code)
            .call(
                abi.encodeCall(
                    IAdminOwner.setSlot,
                    (
                        1,
                        address(0),
                        0,
                        address(mock),
                        EXT,
                        _sig(0, _slotDigest(code, 1, 1, address(0), 0, address(mock), EXT))
                    )
                )
            );
        assertFalse(ok);
        bytes32 digest = _updateDigest(code, 1, address(mock), ADMIN, false);
        (ok,) = address(code)
            .call(
                abi.encodeCall(IAdminOwner.update, (address(mock), ADMIN, false, _sig(0, digest), _sig(ADMIN, digest)))
            );
        assertFalse(ok);
        assertEq(_word(code, 0), 0);
        assertEq(_word(code, 1), 0);
    }

    /// The counter stops at 2^24 - 1: a setting fits in the three bytes a tree's word has for it
    function test_counterStops() public {
        vm.store(address(owner), 0, bytes32((uint256(uint160(address(mock))) << 96) + 0xfffffd));
        _set(ADMIN, 1, EXT);
        assertEq(_counter(owner), 0xfffffe);
        (uint256 setting,,) = _slot(owner, 1);
        assertEq(setting, 0xfffffe);
        WotsKey memory tree = _enrol(EXT, 1, 0xfffffe, 0xffffffff);
        (bytes32 root, uint256 s, uint256 start, uint256 height) = _storedTree(owner, safe, 1);
        assertEq(root, tree.root);
        assertEq(s, 0xfffffe);
        assertEq(start, 0xffffffff);
        assertEq(height, H);
        assertTrue(_txCounts(tree, 1, 0xffffffff, 0xffffffff, 1));
        assertTrue(_txCounts(tree, 1, 0xffffffff, 0xffffffff + 7, 0));

        _set(ADMIN, 2, PHONE);
        assertEq(_counter(owner), 0xffffff);
        _fails(_setCall(ADMIN, 0x1000000, 3, address(mock), EXT));
        _fails(_updateCall(ADMIN, 0x1000000, address(mock), ADMIN2, true, true));
        (address v,) = _admin(owner);
        assertEq(v, address(mock));
    }

    /// The bytes formal/owner-evm lifts (formal/owner-evm/AdminOwner.runtime.hex, the SHA-256 in its scripts/lift.sh)
    /// are the bytes this contract compiles to. A change to the contract fails here until the hex and the certificate
    /// are redone.
    function test_runtimeIsTheLiftedBytes() public view {
        assertEq(
            sha256(AdminOwnerDeployment.predictCode().code),
            0xf903fc9f4843c0b74cdc935bbb7ccfea2af9f35db1a1005afb50a1890ec295cc
        );
    }

    /// The address rule, computed by hand from CREATE2's formula for one key: AdminOwner's code, and the owner whose
    /// first admin key is 0xabab...ab under LeanSphincsFVerifier's address on Sepolia. Both change with the contract's
    /// bytes, as the runtime's hash above does.
    function test_addressVector() public pure {
        assertEq(AdminOwnerDeployment.predictCode(), 0xa07154557F38ccbd43aB113aEb7A84E355328B11);
        assertEq(
            AdminOwnerDeployment.predict(
                0x065259C4799A415065184B1e4d622517859A2adf,
                0xabababababababababababababababababababababababababababababababab
            ),
            0x9d43dD3A6D95051Ef60A487238E16609de191866
        );
    }

    /// The address in the owner's code is where this repository's WotsVerifierD6 lands
    function test_wotsVerifierAddress() public pure {
        assertEq(AdminOwnerDeployment.predictWotsVerifierD6(), WOTS_D6);
    }

    /// The key verifier the core pins (core/src/admin.rs, VERIFIER_F) is where this repository's LeanSphincsFVerifier
    /// lands
    function test_keyVerifierAddress() public pure {
        assertEq(AdminOwnerDeployment.predictKeyVerifierF(), 0x065259C4799A415065184B1e4d622517859A2adf);
    }

    /// The shared vectors in core/tests/vectors/admin_owner.json: what the keys sign, a tree's public seed, and Safe's
    /// hashes. Their values are the definitions the bytecode proof states (formal/owner-evm/OwnerEvm/Spec.lean: digest,
    /// seed, safeTxHash, safeMessageHash), checked against those by formal/owner-evm/test/vectors.lean; the Rust core
    /// reads the same file. The helpers here reproduce every value, and the other tests show that the owner accepts
    /// signatures of the helpers' digests.
    string internal constant VECTORS = "../core/tests/vectors/admin_owner.json";

    function test_digestVectors() public view {
        string memory json = vm.readFile(VECTORS);
        uint256 n;
        for (; vm.keyExistsJson(json, _item("admin", n)); n++) {
            _checkAdmin(json, string.concat(_item("admin", n), "."));
        }
        assertEq(n, 5);
    }

    function test_deviceVectors() public view {
        string memory json = vm.readFile(VECTORS);
        uint256 n;
        for (n = 0; vm.keyExistsJson(json, _item("trees", n)); n++) {
            _checkTree(json, string.concat(_item("trees", n), "."));
        }
        assertEq(n, 2);
        for (n = 0; vm.keyExistsJson(json, _item("messages", n)); n++) {
            _checkMessage(json, string.concat(_item("messages", n), "."));
        }
        assertEq(n, 2);
        for (n = 0; vm.keyExistsJson(json, _item("safe_txs", n)); n++) {
            _checkSafeTx(json, string.concat(_item("safe_txs", n), "."));
        }
        assertEq(n, 1);
        for (n = 0; vm.keyExistsJson(json, _item("safe_messages", n)); n++) {
            string memory at = string.concat(_item("safe_messages", n), ".");
            assertEq(
                _safeMessageHashOn(
                    _uint(json, at, "chain"), _address(json, at, "safe"), _word(json, at, "message_hash")
                ),
                _word(json, at, "hash")
            );
        }
        assertEq(n, 1);
    }

    function _item(string memory list, uint256 i) internal pure returns (string memory) {
        return string.concat(".", list, "[", vm.toString(i), "]");
    }

    function _uint(string memory json, string memory at, string memory k) internal pure returns (uint256) {
        return vm.parseJsonUint(json, string.concat(at, k));
    }

    function _address(string memory json, string memory at, string memory k) internal pure returns (address) {
        return vm.parseJsonAddress(json, string.concat(at, k));
    }

    function _word(string memory json, string memory at, string memory k) internal pure returns (bytes32) {
        return vm.parseJsonBytes32(json, string.concat(at, k));
    }

    function _checkAdmin(string memory json, string memory at) internal pure {
        IAdminOwner o = IAdminOwner(_address(json, at, "owner"));
        uint256 number = _uint(json, at, "number");
        address v = _address(json, at, "verifier");
        bytes32 k = _word(json, at, "key");
        bytes32 d = _word(json, at, "digest");
        if (keccak256(bytes(vm.parseJsonString(json, string.concat(at, "op")))) == keccak256("set")) {
            assertEq(
                _slotDigest(
                    o,
                    number,
                    _uint(json, at, "slot"),
                    _address(json, at, "was_verifier"),
                    _word(json, at, "was_key"),
                    v,
                    k
                ),
                d
            );
        } else {
            assertEq(_updateDigest(o, number, v, k, vm.parseJsonBool(json, string.concat(at, "reset"))), d);
        }
    }

    function _checkTree(string memory json, string memory at) internal pure {
        assertEq(_treeDigestAt(json, at), _word(json, at, "digest"));
        assertEq(uint256(_seedAt(json, at)), _uint(json, at, "seed"));
    }

    function _treeDigestAt(string memory json, string memory at) internal pure returns (bytes32) {
        return _treeDigestOn(
            _uint(json, at, "chain"),
            IAdminOwner(_address(json, at, "owner")),
            _address(json, at, "safe"),
            _uint(json, at, "slot"),
            _uint(json, at, "setting"),
            _word(json, at, "root"),
            _uint(json, at, "height"),
            _uint(json, at, "start")
        );
    }

    function _seedAt(string memory json, string memory at) internal pure returns (uint128) {
        return _seedOn(
            _uint(json, at, "chain"),
            IAdminOwner(_address(json, at, "owner")),
            _address(json, at, "safe"),
            _uint(json, at, "slot"),
            _uint(json, at, "setting"),
            _uint(json, at, "start")
        );
    }

    function _checkMessage(string memory json, string memory at) internal pure {
        assertEq(
            _messageDigestOn(
                _uint(json, at, "chain"),
                IAdminOwner(_address(json, at, "owner")),
                _address(json, at, "safe"),
                _uint(json, at, "slot"),
                _uint(json, at, "setting"),
                _word(json, at, "hash")
            ),
            _word(json, at, "digest")
        );
    }

    function _checkSafeTx(string memory json, string memory at) internal pure {
        string memory tx_ = string.concat(at, "tx.");
        SafeTx memory t = SafeTx({
            to: _address(json, tx_, "to"),
            value: _uint(json, tx_, "value"),
            data: vm.parseJsonBytes(json, string.concat(tx_, "data")),
            // forge-lint: disable-next-line(unsafe-typecast)
            operation: uint8(_uint(json, tx_, "operation")),
            safeTxGas: _uint(json, tx_, "safe_tx_gas"),
            baseGas: _uint(json, tx_, "base_gas"),
            gasPrice: _uint(json, tx_, "gas_price"),
            gasToken: _address(json, tx_, "gas_token"),
            refundReceiver: _address(json, tx_, "refund_receiver"),
            nonce: _uint(json, tx_, "nonce")
        });
        assertEq(_safeTxHashOn(_uint(json, at, "chain"), _address(json, at, "safe"), t), _word(json, at, "hash"));
    }

    // --- the model's example run (formal/owner/Owner/Example.lean), with operation numbers from 1 ---

    function test_example() public {
        // operation 1: slot 1 holds the extension's key; it enrols a tree
        _set(ADMIN, 1, EXT);
        WotsKey memory extTree = _enrol(EXT, 1, 1, 0);
        // operation 2: slot 2 holds the phone's key; it enrols a tree
        _set(ADMIN, 2, PHONE);
        WotsKey memory phoneTree = _enrol(PHONE, 2, 2, 0);

        assertEq(_counter(owner), 2);
        (uint256 setting, address v, bytes32 k) = _slot(owner, 1);
        assertEq(setting, 1);
        assertEq(v, address(mock));
        assertEq(k, EXT);
        (setting,, k) = _slot(owner, 2);
        assertEq(setting, 2);
        assertEq(k, PHONE);
        assertTrue(_txCounts(extTree, 1, 0, 1, 0), "extension");
        assertTrue(_txCounts(phoneTree, 2, 0, 1, 0), "phone");

        // operation 3: the phone is lost, slot 2 is empty. Its tree stops counting, the extension's still counts
        _set(ADMIN, 2, 0);
        assertEq(_counter(owner), 3);
        (setting, v, k) = _slot(owner, 2);
        assertEq(setting, 0);
        assertEq(v, address(0));
        assertEq(k, 0);
        assertTrue(_txCounts(extTree, 1, 0, 1, 0), "extension after the phone left");
        assertFalse(_txCounts(phoneTree, 2, 0, 1, 0), "phone after it left");
        // an empty slot enrols nothing
        _fails(_enrollCall(PHONE, 2, 2, phoneTree, 9));
        _fails(_enrollCall(PHONE, 2, 0, phoneTree, 9));

        // operation 4: a keep update to another admin key, of another key type. The extension's tree still counts
        (bool ok,) = address(owner).call(_updateCall(ADMIN, 4, address(other), ADMIN2, false, true));
        assertTrue(ok, "keep update");
        assertEq(_counter(owner), 4);
        (v, k) = _admin(owner);
        assertEq(v, address(other));
        assertEq(k, ADMIN2);
        (setting,, k) = _slot(owner, 1);
        assertEq(setting, 1);
        assertEq(k, EXT);
        assertTrue(_txCounts(extTree, 1, 0, 1, 0), "extension after the keep update");

        // operation 5: a reset update. Every slot is empty, nothing counts
        bytes32 q = keccak256("third admin key");
        (ok,) = address(owner).call(_updateCall(ADMIN2, 5, address(mock), q, true, true));
        assertTrue(ok, "reset update");
        assertEq(_counter(owner), 5);
        (v, k) = _admin(owner);
        assertEq(v, address(mock));
        assertEq(k, q);
        for (uint256 s = 1; s <= 3; ++s) {
            (setting,,) = _slot(owner, s);
            assertEq(setting, 0);
        }
        assertFalse(_txCounts(extTree, 1, 0, 1, 0), "extension after the reset");

        // operation 6: the extension is paired again, a new setting. Its old tree, made under setting 1, does not count
        _set(q, 1, EXT);
        (setting,, k) = _slot(owner, 1);
        assertEq(setting, 6);
        assertEq(k, EXT);
        assertFalse(_txCounts(extTree, 1, 0, 1, 0), "old tree under the new setting");
        // and the same start is free again under the new setting
        WotsKey memory again = _enrol(EXT, 1, 6, 0);
        assertTrue(_txCounts(again, 1, 0, 1, 0), "new tree");
    }

    // --- setSlot ---

    function test_setSlot_event() public {
        vm.expectEmit(address(owner));
        emit IAdminOwner.SlotSet(1, 3, address(mock), EXT);
        _set(ADMIN, 3, EXT);
        vm.expectEmit(address(owner));
        emit IAdminOwner.SlotSet(2, 3, address(0), 0);
        _set(ADMIN, 3, 0);
    }

    /// An operation is signed for one number and applies only at that number: not again, not early
    function test_setSlot_number() public {
        bytes memory first = _setCall(ADMIN, 1, 1, address(mock), EXT);
        bytes memory third = _setCallAt(ADMIN, 3, 1, address(mock), EXT, address(mock), PHONE);
        _fails(third);
        (bool ok,) = address(owner).call(first);
        assertTrue(ok);
        _fails(first);
        _fails(third);
        _set(ADMIN, 2, PHONE);
        (ok,) = address(owner).call(third);
        assertTrue(ok);
        (uint256 setting,, bytes32 k) = _slot(owner, 1);
        assertEq(setting, 3);
        assertEq(k, PHONE);
    }

    /// An operation on a slot names the key it expects there, or none for an empty slot. When the slot holds
    /// anything else, the operation uses up its number and changes nothing
    function test_setSlot_expected() public {
        address m = address(mock);
        // into an empty slot: expects none
        (bool ok,) = address(owner).call(_setCallAt(ADMIN, 1, 1, address(0), 0, m, EXT));
        assertTrue(ok);
        WotsKey memory tree = _enrol(EXT, 1, 1, 0);
        // expecting an empty slot 1, which holds EXT: number 2 is used, slot 1 keeps its key
        vm.expectEmit(address(owner));
        emit IAdminOwner.SlotUnchanged(2, 1, address(0), 0);
        (ok,) = address(owner).call(_setCallAt(ADMIN, 2, 1, address(0), 0, m, PHONE));
        assertTrue(ok, "a mismatch is taken");
        assertEq(_counter(owner), 2);
        (uint256 setting, address v, bytes32 k) = _slot(owner, 1);
        assertEq(setting, 1);
        assertEq(v, m);
        assertEq(k, EXT);
        assertTrue(_txCounts(tree, 1, 0, 0, 0), "the tree under setting 1 still counts");
        // the same operation again is refused; so is one whose expected key is not the one signed
        _fails(_setCallAt(ADMIN, 2, 1, address(0), 0, m, PHONE));
        bytes memory cd = _setCallAt(ADMIN, 3, 1, m, EXT, m, PHONE);
        assembly {
            // the third argument word: wasKey
            mstore(add(cd, 0x64), 0x1234)
        }
        _fails(cd);
        // replacing another key, or the right key under another verifier: unchanged
        vm.expectEmit(address(owner));
        emit IAdminOwner.SlotUnchanged(3, 1, m, PHONE);
        (ok,) = address(owner).call(_setCallAt(ADMIN, 3, 1, m, PHONE, address(0), 0));
        assertTrue(ok);
        (ok,) = address(owner).call(_setCallAt(ADMIN, 4, 1, address(other), EXT, m, PHONE));
        assertTrue(ok);
        (setting,, k) = _slot(owner, 1);
        assertEq(setting, 1);
        assertEq(k, EXT);
        // a key of 0 under a verifier is no key: refused as an expectation, as for the new key
        _fails(_setCallAt(ADMIN, 5, 1, m, 0, m, PHONE));
        // replacing EXT
        vm.expectEmit(address(owner));
        emit IAdminOwner.SlotSet(5, 1, m, PHONE);
        (ok,) = address(owner).call(_setCallAt(ADMIN, 5, 1, m, EXT, m, PHONE));
        assertTrue(ok);
        (setting,, k) = _slot(owner, 1);
        assertEq(setting, 5);
        assertEq(k, PHONE);
        assertFalse(_txCounts(tree, 1, 0, 0, 0), "the tree under setting 1");
        // emptying PHONE, then filling the empty slot
        (ok,) = address(owner).call(_setCallAt(ADMIN, 6, 1, m, PHONE, address(0), 0));
        assertTrue(ok);
        (setting, v, k) = _slot(owner, 1);
        assertEq(setting, 0);
        assertEq(v, address(0));
        assertEq(k, 0);
        (ok,) = address(owner).call(_setCallAt(ADMIN, 7, 1, address(0), 0, m, EXT));
        assertTrue(ok);
        (setting,,) = _slot(owner, 1);
        assertEq(setting, 7);
        // a reset empties the slot by its setting; the key word left behind counts for nothing
        (ok,) = address(owner).call(_updateCall(ADMIN, 8, m, ADMIN, true, false));
        assertTrue(ok);
        (setting,, k) = _slot(owner, 1);
        assertEq(setting, 0);
        assertEq(k, EXT, "the key word after the reset");
        (ok,) = address(owner).call(_setCallAt(ADMIN, 9, 1, m, EXT, m, PHONE));
        assertTrue(ok);
        (setting,,) = _slot(owner, 1);
        assertEq(setting, 0, "expecting the key the reset removed");
        (ok,) = address(owner).call(_setCallAt(ADMIN, 10, 1, address(0), 0, m, PHONE));
        assertTrue(ok);
        (setting,, k) = _slot(owner, 1);
        assertEq(setting, 10);
        assertEq(k, PHONE);
        assertEq(_counter(owner), 10);
    }

    function test_setSlot_refused() public {
        // slots are 1 to 3
        _fails(_setCall(ADMIN, 1, 0, address(mock), EXT));
        _fails(_setCall(ADMIN, 1, 4, address(mock), EXT));
        _fails(_setCall(ADMIN, 1, 1 + (1 << 8), address(mock), EXT));
        // "empty" is the zero key with the zero verifier
        _fails(_setCall(ADMIN, 1, 1, address(mock), 0));
        // signed by another key than the admin key
        _fails(_setCall(EXT, 1, 1, address(mock), EXT));
        // signed for another slot, key, verifier, expected key or owner
        address z = address(0);
        bytes memory sig = _sig(ADMIN, _slotDigest(owner, 1, 1, z, 0, address(mock), EXT));
        _fails(abi.encodeCall(IAdminOwner.setSlot, (2, z, 0, address(mock), EXT, sig)));
        _fails(abi.encodeCall(IAdminOwner.setSlot, (1, z, 0, address(mock), PHONE, sig)));
        _fails(abi.encodeCall(IAdminOwner.setSlot, (1, z, 0, address(other), EXT, sig)));
        _fails(abi.encodeCall(IAdminOwner.setSlot, (1, address(mock), EXT, address(mock), EXT, sig)));
        sig = _sig(ADMIN, _slotDigest(IAdminOwner(address(0x1234)), 1, 1, z, 0, address(mock), EXT));
        _fails(abi.encodeCall(IAdminOwner.setSlot, (1, z, 0, address(mock), EXT, sig)));
        // no signature, and a call with value
        _fails(abi.encodeCall(IAdminOwner.setSlot, (1, z, 0, address(mock), EXT, "")));
        vm.deal(address(this), 1 ether);
        (bool ok,) = address(owner).call{value: 1}(_setCall(ADMIN, 1, 1, address(mock), EXT));
        assertFalse(ok, "value taken");
        assertEq(_counter(owner), 0);
    }

    /// A key whose verifier has no code, or answers something else than the word 1, signs nothing
    function test_verifierAnswers() public {
        // no code: the call succeeds without return data
        IAdminOwner o = _deployOwner(address(0xdead), ADMIN);
        (bool ok,) = address(o)
            .call(
                abi.encodeCall(
                    IAdminOwner.setSlot,
                    (
                        1,
                        address(0),
                        0,
                        address(mock),
                        EXT,
                        _sig(ADMIN, _slotDigest(o, 1, 1, address(0), 0, address(mock), EXT))
                    )
                )
            );
        assertFalse(ok, "a verifier without code");
        // the SHA-256 precompile answers 32 bytes that are not the word 1
        o = _deployOwner(address(2), ADMIN);
        (ok,) = address(o)
            .call(
                abi.encodeCall(
                    IAdminOwner.setSlot,
                    (
                        1,
                        address(0),
                        0,
                        address(mock),
                        EXT,
                        _sig(ADMIN, _slotDigest(o, 1, 1, address(0), 0, address(mock), EXT))
                    )
                )
            );
        assertFalse(ok, "a precompile as verifier");
    }

    /// The admin key's signatures name no chain: the same signature applies on another chain. A device's name one.
    function test_adminSignatureOnEveryChain() public {
        bytes memory set = _setCall(ADMIN, 1, 1, address(mock), EXT);
        WotsKey memory tree = _tree(owner, "device", safe, 1, 1, 0, H);
        bytes memory enrol = _enrollCall(EXT, 1, 1, tree, 0);
        uint256 snapshot = vm.snapshotState();
        (bool ok,) = address(owner).call(set);
        assertTrue(ok);
        (ok,) = address(owner).call(enrol);
        assertTrue(ok);

        // the same owner, as it is deployed on another chain
        vm.revertToState(snapshot);
        vm.chainId(block.chainid + 1);
        (ok,) = address(owner).call(set);
        assertTrue(ok, "the admin's signature on another chain");
        _fails(enrol);
    }

    // --- update ---

    function test_update_event() public {
        vm.expectEmit(address(owner));
        emit IAdminOwner.Updated(1, address(other), ADMIN2, true);
        (bool ok,) = address(owner).call(_updateCall(ADMIN, 1, address(other), ADMIN2, true, true));
        assertTrue(ok);
    }

    /// Another admin key signs the update too; another verifier for the same key bytes is another key
    function test_update_newKeySigns() public {
        _fails(_updateCall(ADMIN, 1, address(mock), ADMIN2, false, false));
        _fails(_updateCall(ADMIN, 1, address(other), ADMIN, false, false));
        // the new key's signature of another digest
        bytes32 digest = _updateDigest(owner, 1, address(mock), ADMIN2, false);
        bytes memory wrong = _sig(ADMIN2, _updateDigest(owner, 1, address(mock), ADMIN2, true));
        _fails(abi.encodeCall(IAdminOwner.update, (address(mock), ADMIN2, false, _sig(ADMIN, digest), wrong)));
        // the old key's signature missing
        _fails(
            abi.encodeCall(
                IAdminOwner.update, (address(mock), ADMIN2, false, _sig(ADMIN2, digest), _sig(ADMIN2, digest))
            )
        );
        assertEq(_counter(owner), 0);

        (bool ok,) = address(owner).call(_updateCall(ADMIN, 1, address(other), ADMIN, false, true));
        assertTrue(ok, "the same key bytes under another verifier");
        (address v, bytes32 k) = _admin(owner);
        assertEq(v, address(other));
        assertEq(k, ADMIN);
        // the old admin key signs nothing any more; signed for the next number, to show it is the key that fails
        _fails(_setCall(ADMIN2, 2, 1, address(mock), EXT));
        (ok,) = address(owner).call(_setCall(ADMIN, 2, 1, address(mock), EXT));
        assertTrue(ok, "the admin key under its new verifier");
    }

    /// An update to the admin key itself needs one signature: a reset that keeps the key
    function test_update_sameKey() public {
        _set(ADMIN, 1, EXT);
        _set(ADMIN, 2, PHONE);
        WotsKey memory tree = _enrol(EXT, 1, 1, 0);
        (bool ok,) = address(owner).call(_updateCall(ADMIN, 3, address(mock), ADMIN, true, false));
        assertTrue(ok, "reset with the same key");
        assertEq(_counter(owner), 3);
        (uint256 setting,,) = _slot(owner, 1);
        assertEq(setting, 0);
        (setting,,) = _slot(owner, 2);
        assertEq(setting, 0);
        assertFalse(_txCounts(tree, 1, 0, 0, 0));
        // without reset it only uses up a number
        (ok,) = address(owner).call(_updateCall(ADMIN, 4, address(mock), ADMIN, false, false));
        assertTrue(ok);
        assertEq(_counter(owner), 4);
    }

    function test_update_number() public {
        bytes memory cd = _updateCall(ADMIN, 2, address(mock), ADMIN2, false, true);
        _fails(cd);
        _set(ADMIN, 1, EXT);
        (bool ok,) = address(owner).call(cd);
        assertTrue(ok);
        _fails(cd);
        // signed by the key that is no longer the admin key
        _fails(_setCall(ADMIN, 3, 1, address(mock), PHONE));
    }

    // --- enroll ---

    function test_enroll_event() public {
        _set(ADMIN, 2, EXT);
        WotsKey memory tree = _tree(owner, "device", safe, 2, 1, 5, H);
        vm.expectEmit(address(owner));
        emit IAdminOwner.Enrolled(safe, 2, 1, tree.root, H, 5);
        (bool ok,) = address(owner).call(_enrollCall(EXT, 2, 1, tree, 5));
        assertTrue(ok);
        (bytes32 root, uint256 setting, uint256 start, uint256 height) = _storedTree(owner, safe, 2);
        assertEq(root, tree.root);
        assertEq(setting, 1);
        assertEq(start, 5);
        assertEq(height, H);
    }

    function test_enroll_refused() public {
        _set(ADMIN, 1, EXT);
        WotsKey memory tree = _tree(owner, "device", safe, 1, 1, 0, H);
        // slots are 1 to 3; slot 2 is empty
        _fails(_enrollCall(EXT, 0, 1, tree, 0));
        _fails(_enrollCall(EXT, 4, 1, tree, 0));
        _fails(_enrollCall(EXT, 2, 1, tree, 0));
        // signed by another key (the admin key enrols nothing), or for another setting, Safe, root, height or start
        _fails(_enrollCall(ADMIN, 1, 1, tree, 0));
        _fails(_enrollCall(EXT, 1, 2, tree, 0));
        bytes memory sig = _sig(EXT, _treeDigest(owner, safe, 1, 1, tree.root, H, 0));
        _fails(abi.encodeCall(IAdminOwner.enroll, (address(0x1234), 1, tree.root, H, 0, sig)));
        _fails(abi.encodeCall(IAdminOwner.enroll, (safe, 1, bytes32(uint256(1) << 64), H, 0, sig)));
        _fails(abi.encodeCall(IAdminOwner.enroll, (safe, 1, tree.root, H + 1, 0, sig)));
        _fails(abi.encodeCall(IAdminOwner.enroll, (safe, 1, tree.root, H, 1, sig)));
        // a root is 24 bytes, a first nonce is below 2^32
        _fails(_enrollWith(bytes32(uint256(tree.root) + 1), H, 0));
        _fails(_enrollWith(tree.root, H, 1 << 32));
        // heights are 1 to 40
        _fails(_enrollWith(tree.root, 0, 0));
        _fails(_enrollWith(tree.root, 41, 0));
        _fails(_enrollWith(tree.root, 1 << 8, 0));
        (bool ok,) = address(owner).call(_enrollWith(tree.root, 40, 0));
        assertTrue(ok, "height 40");
    }

    /// The extension's key, in slot 1 at setting 1, enrols (root, height, start) for the Safe
    function _enrollWith(bytes32 root, uint256 height, uint256 start) internal view returns (bytes memory) {
        return abi.encodeCall(
            IAdminOwner.enroll,
            (safe, 1, root, height, start, _sig(EXT, _treeDigest(owner, safe, 1, 1, root, height, start)))
        );
    }

    /// Within one setting a tree's first nonce only grows, so no tree seed is used twice
    function test_enroll_startGrows() public {
        _set(ADMIN, 1, EXT);
        WotsKey memory first = _enrol(EXT, 1, 1, 4);
        WotsKey memory same = _tree(owner, "other", safe, 1, 1, 4, H);
        WotsKey memory lower = _tree(owner, "other", safe, 1, 1, 3, H);
        _fails(_enrollCall(EXT, 1, 1, same, 4));
        _fails(_enrollCall(EXT, 1, 1, lower, 3));
        WotsKey memory second = _enrol(EXT, 1, 1, 6);
        // the newer tree replaces the older one
        assertFalse(_txCounts(first, 1, 4, 6, 0), "the replaced tree");
        assertTrue(_txCounts(second, 1, 6, 6, 0), "the new tree");
        // another Safe and another slot have trees of their own
        assertEq(_word(owner, _treeAt(address(0x1234), 1)), 0);
        assertEq(_word(owner, _treeAt(safe, 2)), 0);
    }

    // --- transactions ---

    /// A tree of height 4 from nonce 10 covers nonces 10 to 17, two keys a nonce
    function test_tx_nonces() public {
        _set(ADMIN, 1, EXT);
        WotsKey memory tree = _enrol(EXT, 1, 1, 10);
        assertTrue(_txCounts(tree, 1, 10, 10, 0));
        assertTrue(_txCounts(tree, 1, 10, 10, 1));
        assertTrue(_txCounts(tree, 1, 10, 13, 1));
        assertTrue(_txCounts(tree, 1, 10, 17, 0));
        assertTrue(_txCounts(tree, 1, 10, 17, 1));

        // below the tree's first nonce, and beyond its last
        SafeTx memory t = SafeHarness.transfer(address(0xbeef), 1 gwei, 9);
        bytes32 h = _safeTxHash(safe, t);
        assertFalse(_counts(h, _txSigWithKey(tree, 0, 0, 1, safe, t, h)), "nonce 9");
        t.nonce = 18;
        h = _safeTxHash(safe, t);
        assertFalse(_counts(h, _txSigWithKey(tree, 15, 0, 1, safe, t, h)), "nonce 18");
    }

    /// A one-time key signs for its own nonce only
    function test_tx_keyOfAnotherNonce() public {
        _set(ADMIN, 1, EXT);
        WotsKey memory tree = _enrol(EXT, 1, 1, 0);
        SafeTx memory t = SafeHarness.transfer(address(0xbeef), 1 gwei, 3);
        bytes32 h = _safeTxHash(safe, t);
        assertTrue(_counts(h, _txSigWithKey(tree, 6, 0, 1, safe, t, h)));
        assertTrue(_counts(h, _txSigWithKey(tree, 7, 1, 1, safe, t, h)));
        // nonce 2's keys, and nonce 3's keys under the other `which`
        assertFalse(_counts(h, _txSigWithKey(tree, 4, 0, 1, safe, t, h)));
        assertFalse(_counts(h, _txSigWithKey(tree, 5, 1, 1, safe, t, h)));
        assertFalse(_counts(h, _txSigWithKey(tree, 7, 0, 1, safe, t, h)));
        assertFalse(_counts(h, _txSigWithKey(tree, 6, 1, 1, safe, t, h)));
    }

    function test_tx_refused() public {
        _set(ADMIN, 1, EXT);
        _set(ADMIN, 2, PHONE);
        WotsKey memory tree = _enrol(EXT, 1, 1, 0);
        SafeTx memory t = SafeHarness.transfer(address(0xbeef), 1 gwei, 2);
        bytes32 h = _safeTxHash(safe, t);
        bytes memory sig = _txSig(tree, 0, 0, 1, safe, t, h);
        assertTrue(_counts(h, sig));

        // another hash than the transaction's, and the transaction's hash for another Safe or chain
        assertFalse(_counts(keccak256("other"), sig));
        assertFalse(_counts(_safeTxHash(address(0x1234), t), _txSig(tree, 0, 0, 1, address(0x1234), t, h)));
        // another transaction with the same signature
        SafeTx memory t2 = SafeHarness.transfer(address(0xbeef), 2 gwei, 2);
        assertFalse(_counts(_safeTxHash(safe, t2), _txSig(tree, 0, 0, 1, safe, t2, h)));
        // slots are 1 to 3; slot 2 holds a key but has no tree; slot 3 is empty
        assertFalse(_counts(h, _txSig(tree, 0, 0, 0, safe, t, h)));
        assertFalse(_counts(h, _txSig(tree, 0, 0, 4, safe, t, h)));
        assertFalse(_counts(h, _txSig(tree, 0, 0, 2, safe, t, h)));
        assertFalse(_counts(h, _txSig(tree, 0, 0, 3, safe, t, h)));
        // a signature that is too short or too long for the tree's height
        assertFalse(_counts(h, bytes.concat(sig, bytes24(0))));
        bytes memory short = new bytes(sig.length - 24);
        for (uint256 i; i < short.length; ++i) {
            short[i] = sig[i];
        }
        assertFalse(_counts(h, short));
        assertFalse(_counts(h, ""));
        // one bit of the one-time signature
        sig[13 * 32 + 100] ^= 0x01;
        assertFalse(_counts(h, sig));
    }

    /// Setting a slot again, even to the same key, ends what was signed under its earlier setting
    /// A tree's word with a height of 0 covers no nonce. No call stores such a word (`enroll` takes 1 to 40
    /// levels); the code refuses it all the same, so that what counts follows from the stored words alone.
    function test_tx_heightZero() public {
        _set(ADMIN, 1, EXT);
        WotsKey memory tree = _enrol(EXT, 1, 1, 0);
        // nonce 1, first key: index 2. Its signature without a path gives that key's leaf
        SafeTx memory t = SafeHarness.transfer(address(0xbeef), 1 gwei, 1);
        bytes32 h = _safeTxHash(safe, t);
        bytes memory wots = WotsSigner.sign(tree.p, tree.seed, tree.skSeed, 2, h);
        bytes32 leaf = tree.levels[0][2];
        assertEq(IWotsVerifier(WOTS_D6).computeRoot(0x1af00000418, tree.seed, 2, h, wots), leaf);
        bytes memory sig = abi.encodePacked(uint256(0), uint256(1), uint256(uint160(safe)), SafeHarness.words(t), wots);
        assertEq(sig.length, 1592);

        // a word with that leaf as root, setting 1, first nonce 0 and height 0
        assertEq(uint256(leaf) & 0xffffffffffffffff, 0);
        vm.store(address(owner), bytes32(_treeAt(safe, 1)), bytes32(uint256(leaf) + (1 << 40)));
        assertFalse(_counts(h, sig));
        // the same for the first nonce
        t = SafeHarness.transfer(address(0xbeef), 1 gwei, 0);
        h = _safeTxHash(safe, t);
        wots = WotsSigner.sign(tree.p, tree.seed, tree.skSeed, 0, h);
        vm.store(address(owner), bytes32(_treeAt(safe, 1)), bytes32(uint256(tree.levels[0][0]) + (1 << 40)));
        assertFalse(
            _counts(h, abi.encodePacked(uint256(0), uint256(1), uint256(uint160(safe)), SafeHarness.words(t), wots))
        );
    }

    /// A key signature's length and a Safe signature's offset are read as 32-bit numbers
    function test_lengthsAre32Bits() public {
        // setSlot with 2^32 added to the signature's length word
        bytes memory cd = _setCall(ADMIN, 1, 1, address(mock), EXT);
        uint256 len;
        assembly {
            len := mload(add(cd, 0xe4))
            mstore(add(cd, 0xe4), add(len, shl(32, 1)))
        }
        assertEq(len, 32);
        (bool ok,) = address(owner).call(cd);
        assertTrue(ok, "setSlot refused");
        (uint256 setting,, bytes32 key) = _slot(owner, 1);
        assertEq(setting, 1);
        assertEq(key, EXT);

        // isValidSignature with 2^32 added to the signature's offset word
        bytes32 m = keccak256("message");
        bytes32 h = _safeMessageHash(safe, m);
        bytes memory sig = _messageSig(1, safe, m, _keyMsg(EXT, 1, 1, h));
        cd = abi.encodeWithSelector(MAGIC, h, sig);
        (ok,) = address(owner).staticcall(cd);
        assertTrue(ok, "message refused");
        assembly {
            mstore(add(cd, 0x44), add(mload(add(cd, 0x44)), shl(32, 1)))
        }
        bytes memory ret;
        (ok, ret) = address(owner).staticcall(cd);
        assertTrue(ok, "offset not cut");
        assertEq(ret, abi.encode(MAGIC));

        // isValidSignature with 2^32 added to the length word of a slot key's signature of a message (issue #45)
        cd = abi.encodeWithSelector(MAGIC, h, sig);
        assembly {
            len := mload(add(cd, 0x64))
            mstore(add(cd, 0x64), add(len, shl(32, 1)))
        }
        assertEq(len, sig.length);
        (ok, ret) = address(owner).staticcall(cd);
        assertTrue(ok, "message length not cut");
        assertEq(ret, abi.encode(MAGIC));
    }

    /// The Safe's word in a Safe signature is an address: a word with any of its high 12 bytes set counts for nothing
    function test_safeWordIsAnAddress() public {
        _set(ADMIN, 1, EXT);
        WotsKey memory tree = _enrol(EXT, 1, 1, 0);
        uint256 dirty = 1 << 160;
        // a transaction
        SafeTx memory t = SafeHarness.transfer(address(0xbeef), 1 gwei, 0);
        bytes32 h = _safeTxHash(safe, t);
        bytes memory sig = _txSig(tree, 0, 0, 1, safe, t, h);
        assertTrue(_counts(h, sig));
        sig[64 + 11] = 0x01;
        assertFalse(_counts(h, sig), "a transaction");
        // a message signed by the slot's key
        bytes32 m = keccak256("message");
        h = _safeMessageHash(safe, m);
        bytes memory keySig = _keyMsg(EXT, 1, 1, h);
        assertTrue(_counts(h, _messageSig(1, safe, m, keySig)));
        assertFalse(
            _counts(h, abi.encodePacked(uint256(2), uint256(1), uint256(uint160(safe)) | dirty, m, keySig)), "a message"
        );
        assertFalse(
            _counts(h, abi.encodePacked(uint256(2), uint256(1), uint256(uint160(safe)) | (1 << 255), m, keySig)),
            "the highest bit"
        );
        // a message the Safe approved
        MockSafe s = new MockSafe();
        h = _safeMessageHash(address(s), m);
        s.approve(h);
        assertTrue(_counts(h, _approvedSig(address(s), m)));
        assertFalse(
            _counts(h, abi.encodePacked(uint256(3), uint256(0), uint256(uint160(address(s))) | dirty, m)), "approved"
        );
    }

    function test_tx_slotSetAgain() public {
        _set(ADMIN, 1, EXT);
        WotsKey memory tree = _enrol(EXT, 1, 1, 0);
        assertTrue(_txCounts(tree, 1, 0, 0, 0));
        _set(ADMIN, 1, EXT);
        assertFalse(_txCounts(tree, 1, 0, 0, 0), "the tree of the earlier setting");
        // a tree certificate of the earlier setting does not enrol
        WotsKey memory late = _tree(owner, "late", safe, 1, 1, 9, H);
        _fails(_enrollCall(EXT, 1, 1, late, 9));
    }

    /// Safe up to v1.4.1 hands the owner the 66 bytes it hashes, not the hash
    function test_tx_legacyForm() public {
        _set(ADMIN, 1, EXT);
        WotsKey memory tree = _enrol(EXT, 1, 1, 0);
        SafeTx memory t = SafeHarness.transfer(address(0xbeef), 1 gwei, 0);
        bytes32 h = _safeTxHash(safe, t);
        bytes memory data = _safeTxData(safe, t);
        assertEq(keccak256(data), h);
        bytes memory sig = _txSig(tree, 0, 0, 1, safe, t, h);
        (bool ok, bytes memory ret) = address(owner).staticcall(abi.encodeWithSelector(LEGACY_MAGIC, data, sig));
        assertTrue(ok, "legacy form");
        assertEq(ret, abi.encode(LEGACY_MAGIC));
        // other data than 66 bytes, and data that is not what was signed
        (ok,) = address(owner).staticcall(abi.encodeWithSelector(LEGACY_MAGIC, bytes.concat(data, bytes1(0)), sig));
        assertFalse(ok);
        data[65] ^= 0x01;
        (ok,) = address(owner).staticcall(abi.encodeWithSelector(LEGACY_MAGIC, data, sig));
        assertFalse(ok);
    }

    // --- messages ---

    /// `key`'s signature of the Safe's message hash `h`, as the key in `slot` at `setting`
    function _keyMsg(bytes32 key, uint256 slot, uint256 setting, bytes32 h) internal view returns (bytes memory) {
        return _sig(key, _messageDigest(owner, safe, slot, setting, h));
    }

    function test_message() public {
        _set(ADMIN, 1, EXT);
        _set(ADMIN, 2, PHONE);
        bytes32 msgHash = keccak256("an app's message");
        bytes32 h = _safeMessageHash(safe, msgHash);
        bytes memory good = _keyMsg(PHONE, 2, 2, h);
        assertTrue(_counts(h, _messageSig(2, safe, msgHash, good)));

        // another hash, Safe, slot or key
        assertFalse(_counts(keccak256("other"), _messageSig(2, safe, msgHash, good)));
        assertFalse(_counts(h, _messageSig(2, address(0x1234), msgHash, good)));
        assertFalse(_counts(h, _messageSig(1, safe, msgHash, good)));
        assertFalse(_counts(h, _messageSig(2, safe, msgHash, _keyMsg(EXT, 2, 2, h))));
        assertFalse(_counts(h, _messageSig(2, safe, msgHash, _keyMsg(ADMIN, 2, 2, h))));
        // slots are 1 to 3; slot 3 is empty
        assertFalse(_counts(h, _messageSig(0, safe, msgHash, _keyMsg(PHONE, 0, 2, h))));
        assertFalse(_counts(h, _messageSig(3, safe, msgHash, _keyMsg(PHONE, 3, 0, h))));
        // no key signature, and a kind there is none of
        assertFalse(_counts(h, abi.encodePacked(uint256(2), uint256(2), uint256(uint160(safe)))));
        assertFalse(_counts(h, abi.encodePacked(uint256(4), uint256(2), uint256(uint160(safe)), msgHash)));
    }

    /// A transaction's hash is no message: the device's signature of it does not approve the transaction
    function test_message_notATransaction() public {
        _set(ADMIN, 1, EXT);
        SafeTx memory t = SafeHarness.transfer(address(0xbeef), 1 gwei, 0);
        bytes32 txHash = _safeTxHash(safe, t);
        bytes32 msgHash = keccak256("an app's message");
        assertFalse(_counts(txHash, _messageSig(1, safe, msgHash, _keyMsg(EXT, 1, 1, txHash))));
        // the words of the transaction's struct in place of the message's hash
        assertFalse(_counts(txHash, _messageSig(1, safe, keccak256(SafeHarness.words(t)), _keyMsg(EXT, 1, 1, txHash))));
    }

    /// The slot set again: a message signature of its earlier setting does not count
    function test_message_slotSetAgain() public {
        _set(ADMIN, 2, PHONE);
        bytes32 msgHash = keccak256("an app's message");
        bytes32 h = _safeMessageHash(safe, msgHash);
        assertTrue(_counts(h, _messageSig(2, safe, msgHash, _keyMsg(PHONE, 2, 1, h))));
        _set(ADMIN, 2, PHONE);
        assertFalse(_counts(h, _messageSig(2, safe, msgHash, _keyMsg(PHONE, 2, 1, h))));
        assertTrue(_counts(h, _messageSig(2, safe, msgHash, _keyMsg(PHONE, 2, 2, h))));
    }

    /// A message the Safe approved on-chain counts without a key
    function test_message_approved() public {
        MockSafe s = new MockSafe();
        bytes32 msgHash = keccak256("an app's message");
        bytes32 h = _safeMessageHash(address(s), msgHash);
        bytes memory sig = _approvedSig(address(s), msgHash);
        assertFalse(_counts(h, sig), "before the Safe approved");
        s.approve(h);
        assertTrue(_counts(h, sig), "after");
        // not as another Safe's message, and not for an account without code
        assertFalse(_counts(_safeMessageHash(safe, msgHash), sig));
        assertFalse(_counts(_safeMessageHash(safe, msgHash), _approvedSig(safe, msgHash)));
    }

    // --- anything else ---

    function test_otherCalls() public {
        _fails("");
        _fails(hex"00");
        _fails(abi.encodeWithSignature("init(address,bytes32)", address(mock), ADMIN2));
        _fails(abi.encodeWithSignature("owner()"));
        (address v, bytes32 k) = _admin(owner);
        assertEq(v, address(mock));
        assertEq(k, ADMIN);
    }
}
