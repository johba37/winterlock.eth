// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console} from "forge-std/Test.sol";
import {ISafe} from "safe-v1.5.0/interfaces/ISafe.sol";

import {IAdminOwner} from "../../src/safe/IAdminOwner.sol";
import {ValidatorDeployment} from "../../script/DeployValidator.s.sol";
import {CombinedOwnerDeployment} from "../../script/DeployCombinedOwner.s.sol";
import {AdminOwnerDeployment} from "../../script/DeployAdminOwner.s.sol";
import {WotsKey} from "../utils/WotsSigner.sol";
import {StatelessKey, StatelessSigner} from "../utils/StatelessSigner.sol";
import {StatelessSignerF} from "../utils/StatelessSignerF.sol";
import {SafeHarness, SafeRelease, SafeTx, OwnerSignature, IERC1271} from "../utils/SafeHarness.sol";
import {AdminOwnerBase} from "../utils/AdminOwnerHarness.sol";

/// An AdminOwner as the owner of a 1-of-1 Safe, on Safe v1.4.1 and v1.5.0, with the real verifiers: leanSphincs-f keys
/// through LeanSphincsFVerifier (the admin key and a device's), one-time keys through WotsVerifierD6. Transfers, a
/// reset, a keep update to another admin key, an app's message through the fallback handler, and the gas figures.
abstract contract SafeAdminOwnerTest is AdminOwnerBase {
    using SafeHarness for ISafe;

    SafeRelease internal rel;
    ISafe internal safe; // 1-of-1, the owner
    IAdminOwner internal owner;
    /// LeanSphincsFVerifier, called raw: key | digest | signature
    address internal verifier;
    StatelessKey internal adminSk;
    StatelessKey internal extSk;
    address internal recipient = makeAddr("recipient");

    function _version() internal pure virtual returns (string memory);

    function setUp() public {
        rel = SafeHarness.deployRelease(_version());
        _deployShared();
        verifier = CombinedOwnerDeployment.deployKeyVerifierF();
        adminSk = StatelessSignerF.testKey("admin owner: admin");
        extSk = StatelessSignerF.testKey("admin owner: extension");
        owner = _deployOwner(verifier, StatelessSigner.publicKey(adminSk));
        address[] memory list = new address[](1);
        list[0] = address(owner);
        safe = SafeHarness.createSafe(rel, list, 1, 0);
        vm.deal(address(safe), 10 ether);
        // steady state for the measurements: the recipient's balance is nonzero
        vm.deal(recipient, 1 wei);
    }

    // --- helpers ---

    function _one(bytes memory data) internal view returns (bytes memory) {
        OwnerSignature[] memory sigs = new OwnerSignature[](1);
        sigs[0] = SafeHarness.contractSig(address(owner), data);
        return SafeHarness.pack(sigs);
    }

    /// The admin key `sk` sets `slot` to the leanSphincs-f key `device`, as operation `number`
    function _setCall(StatelessKey memory sk, uint256 number, uint256 slot, StatelessKey memory device)
        internal
        view
        returns (bytes memory)
    {
        bytes32 key = StatelessSigner.publicKey(device);
        return abi.encodeCall(
            IAdminOwner.setSlot,
            (slot, verifier, key, StatelessSigner.sign(sk, _slotDigest(owner, number, slot, verifier, key)))
        );
    }

    /// The extension's tree for the Safe from `start`, under slot 1's `setting`, and the call that enrols it
    function _enrollCall(uint256 setting, uint256 start) internal view returns (WotsKey memory tree, bytes memory cd) {
        tree = _tree(owner, "extension", address(safe), 1, setting, start, H);
        bytes32 digest = _treeDigest(owner, address(safe), 1, setting, tree.root, H, start);
        cd = abi.encodeCall(
            IAdminOwner.enroll, (address(safe), 1, tree.root, H, start, StatelessSigner.sign(extSk, digest))
        );
    }

    /// execTransaction calldata of a transfer at the Safe's nonce, signed with slot 1's `tree` (enrolled from `start`)
    function _transfer(WotsKey memory tree, uint256 start) internal view returns (bytes memory) {
        SafeTx memory t = SafeHarness.transfer(recipient, 1 gwei, safe.nonce());
        bytes32 h = safe.hash(t);
        assertEq(h, _safeTxHash(address(safe), t), "the Safe's hash");
        return SafeHarness.execCalldata(t, _one(_txSig(tree, start, 0, 1, address(safe), t, h)));
    }

    function _send(address to, bytes memory cd) internal returns (bool ok) {
        (ok,) = to.call(cd);
    }

    /// Sends `cd` to `to` as a transaction of its own (Forge's isolate mode) and returns its gas; it must succeed
    function _gas(address to, bytes memory cd) internal returns (uint256) {
        assertTrue(_send(to, cd), "measured transaction failed");
        return vm.lastCallGas().gasTotalUsed;
    }

    function _log(string memory what, uint256 gas, uint256 bytes_) internal pure {
        console.log(string.concat(what, ": gas ", vm.toString(gas), ", calldata bytes ", vm.toString(bytes_)));
    }

    /// The extension paired in slot 1 (operation 1) and its tree enrolled from the Safe's nonce
    function _pairAndEnrol() internal returns (WotsKey memory tree) {
        assertTrue(_send(address(owner), _setCall(adminSk, 1, 1, extSk)), "setSlot");
        bytes memory cd;
        (tree, cd) = _enrollCall(1, 0);
        assertTrue(_send(address(owner), cd), "enroll");
    }

    // --- tests ---

    /// One-time keys of a device sign transfers; each key once
    function test_transfers() public {
        WotsKey memory tree = _pairAndEnrol();
        bytes memory first = _transfer(tree, 0);
        assertTrue(_send(address(safe), first));
        assertTrue(_send(address(safe), _transfer(tree, 0)));
        assertEq(recipient.balance, 1 wei + 2 gwei);
        assertEq(safe.nonce(), 2);
        // the first transfer again: its nonce is used
        assertFalse(_send(address(safe), first));
    }

    /// A reset with the same admin key (one signature) ends the device's tree; paired again, it enrols a new one
    function test_reset() public {
        WotsKey memory tree = _pairAndEnrol();
        assertTrue(_send(address(safe), _transfer(tree, 0)));

        bytes32 key = StatelessSigner.publicKey(adminSk);
        bytes32 digest = _updateDigest(owner, 2, verifier, key, true);
        assertTrue(
            _send(
                address(owner),
                abi.encodeCall(IAdminOwner.update, (verifier, key, true, StatelessSigner.sign(adminSk, digest), ""))
            ),
            "reset"
        );
        assertFalse(_send(address(safe), _transfer(tree, 0)), "transfer after the reset");

        assertTrue(_send(address(owner), _setCall(adminSk, 3, 1, extSk)), "paired again");
        assertFalse(_send(address(safe), _transfer(tree, 0)), "the old tree under the new setting");
        (WotsKey memory tree2, bytes memory cd) = _enrollCall(3, 1);
        assertTrue(_send(address(owner), cd), "enroll again");
        assertTrue(_send(address(safe), _transfer(tree2, 1)));
        assertEq(safe.nonce(), 2);
    }

    /// A keep update to another admin key (two signatures) keeps the device and its tree; the old key signs no more
    function test_keepUpdate() public {
        WotsKey memory tree = _pairAndEnrol();
        StatelessKey memory newSk = StatelessSignerF.testKey("admin owner: new admin");
        bytes32 key = StatelessSigner.publicKey(newSk);
        bytes32 digest = _updateDigest(owner, 2, verifier, key, false);
        bytes memory oldSig = StatelessSigner.sign(adminSk, digest);
        // without the new key's signature, and with the old key's in its place
        assertFalse(_send(address(owner), abi.encodeCall(IAdminOwner.update, (verifier, key, false, oldSig, ""))));
        assertFalse(_send(address(owner), abi.encodeCall(IAdminOwner.update, (verifier, key, false, oldSig, oldSig))));
        assertTrue(
            _send(
                address(owner),
                abi.encodeCall(IAdminOwner.update, (verifier, key, false, oldSig, StatelessSigner.sign(newSk, digest)))
            ),
            "keep update"
        );
        (address v, bytes32 k) = _admin(owner);
        assertEq(v, verifier);
        assertEq(k, key);
        assertTrue(_send(address(safe), _transfer(tree, 0)), "transfer after the keep update");
        assertFalse(_send(address(owner), _setCall(adminSk, 3, 2, extSk)), "the old admin key");
        assertTrue(_send(address(owner), _setCall(newSk, 3, 2, extSk)), "the new admin key");
    }

    /// An app asks the Safe about a message (EIP-1271 through the fallback handler); the device's key signed it
    function test_message() public {
        assertTrue(_send(address(owner), _setCall(adminSk, 1, 1, extSk)), "setSlot");
        bytes32 appHash = keccak256("an app's typed data");
        bytes32 msgHash = SafeHarness.messageHash(appHash);
        bytes32 smh = safe.safeMessageHash(msgHash);
        assertEq(smh, _safeMessageHash(address(safe), msgHash), "the Safe's message hash");
        bytes memory keySig = StatelessSigner.sign(extSk, _messageDigest(owner, address(safe), 1, 1, smh));
        bytes memory sigs = _one(_messageSig(1, address(safe), msgHash, keySig));
        assertEq(IERC1271(address(safe)).isValidSignature(appHash, sigs), MAGIC);
        // not another message
        vm.expectRevert();
        IERC1271(address(safe)).isValidSignature(keccak256("other typed data"), sigs);
    }

    /// Gas of each step as a transaction of its own (Forge's isolate mode: intrinsic gas and the calldata floor
    /// included, today's prices for new state, no refunds earned)
    function test_gas() public {
        console.log(string.concat("Safe ", _version(), ", transaction gas"));
        bytes memory cd = abi.encodePacked(keccak256("gas"), vm.getCode("AdminOwner.sol:AdminOwner"));
        _log("AdminOwner's code, once per chain", _gas(ValidatorDeployment.DEPLOYER, cd), cd.length);
        cd = abi.encodePacked(
            AdminOwnerDeployment.SALT,
            AdminOwnerDeployment.initCode(AdminOwnerDeployment.predictCode(), verifier, keccak256("another member"))
        );
        _log("a member's owner", _gas(ValidatorDeployment.DEPLOYER, cd), cd.length);

        cd = _setCall(adminSk, 1, 1, extSk);
        _log("setSlot: a device's key in an empty slot", _gas(address(owner), cd), cd.length);
        WotsKey memory tree;
        (tree, cd) = _enrollCall(1, 0);
        _log("enroll: a device's first tree for a Safe", _gas(address(owner), cd), cd.length);
        _gas(address(safe), _transfer(tree, 0)); // nonce 0 -> 1
        cd = _transfer(tree, 0);
        _log("transfer, one-time key of a device", _gas(address(safe), cd), cd.length);

        StatelessKey memory newSk = StatelessSignerF.testKey("admin owner: new admin");
        bytes32 key = StatelessSigner.publicKey(newSk);
        bytes32 digest = _updateDigest(owner, 2, verifier, key, false);
        cd = abi.encodeCall(
            IAdminOwner.update,
            (verifier, key, false, StatelessSigner.sign(adminSk, digest), StatelessSigner.sign(newSk, digest))
        );
        _log("update to another admin key, keep (two signatures)", _gas(address(owner), cd), cd.length);
        cd = _setCall(newSk, 3, 1, extSk);
        _log("setSlot: a slot set again", _gas(address(owner), cd), cd.length);
        (tree, cd) = _enrollCall(3, 2);
        _log("enroll: a later tree for the same Safe", _gas(address(owner), cd), cd.length);
        cd = _transfer(tree, 2);
        _log("transfer after it", _gas(address(safe), cd), cd.length);
    }
}

contract SafeAdminOwnerV141Test is SafeAdminOwnerTest {
    function _version() internal pure override returns (string memory) {
        return "v1.4.1";
    }
}

contract SafeAdminOwnerV150Test is SafeAdminOwnerTest {
    function _version() internal pure override returns (string memory) {
        return "v1.5.0";
    }
}
