// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console} from "forge-std/Test.sol";
import {ISafe} from "safe-v1.5.0/interfaces/ISafe.sol";

import {WinterlockOwner} from "../../src/safe/WinterlockOwner.sol";
import {SafeOwnerDeployment} from "../../script/DeploySafeOwner.s.sol";
import {WotsKey, Ops} from "../utils/WotsSigner.sol";
import {StatelessKey, StatelessSigner} from "../utils/StatelessSigner.sol";
import {StatelessSignerF} from "../utils/StatelessSignerF.sol";
import {
    SafeHarness,
    SafeRelease,
    SafeTx,
    OwnerSignature,
    Member,
    OwnerSigner,
    IERC1271
} from "../utils/SafeHarness.sol";
import {CombinedOwnerBase} from "../utils/CombinedOwnerHarness.sol";

/// A CombinedOwner as the owner of a 1-of-1 Safe, on Safe v1.4.1 and v1.5.0: transfers signed with one-time keys of the
/// main key and of a device; the main key moving from leanSphincs-f to the protocol key type, which keeps the trees;
/// a reset, which ends them; an app's message through the fallback handler; transfers after the freeze. And the gas
/// figures: enrolment, a device's certificate, transfers, updates, against WinterlockOwner v2.
abstract contract SafeCombinedOwnerTest is CombinedOwnerBase {
    using SafeHarness for ISafe;

    SafeRelease internal rel;
    ISafe internal safe; // 1-of-1, the owner
    address internal recipient = makeAddr("recipient");
    uint64 internal constant START = 0;

    function _version() internal pure virtual returns (string memory);

    function setUp() public {
        // the order fixes the addresses, which the fixture's digests depend on
        rel = SafeHarness.deployRelease(_version());
        _deployOwner();
        address[] memory list = new address[](1);
        list[0] = address(owner);
        safe = SafeHarness.createSafe(rel, list, 1, 0);
        vm.deal(address(safe), 10 ether);
        // steady state for the measurements: the recipient's balance is nonzero
        vm.deal(recipient, 1 wei);
    }

    // --- helpers ---

    function _one(address o, bytes memory data) internal pure returns (bytes memory) {
        OwnerSignature[] memory sigs = new OwnerSignature[](1);
        sigs[0] = SafeHarness.contractSig(o, data);
        return SafeHarness.pack(sigs);
    }

    /// execTransaction calldata of a transfer at the Safe's nonce, signed by `device`'s tree `t`
    function _transfer(WotsKey memory t, uint8 device) internal view returns (bytes memory) {
        SafeTx memory st = SafeHarness.transfer(recipient, 1 gwei, safe.nonce());
        bytes32 h = safe.hash(st);
        return SafeHarness.execCalldata(st, _one(address(owner), _txSig(t, device, START, address(safe), st, h)));
    }

    /// Sends `cd` to `to` as a transaction of its own (Forge's isolate mode) and returns its gas; it must succeed
    function _gas(address to, bytes memory cd) internal returns (uint256) {
        (bool ok,) = to.call(cd);
        assertTrue(ok, "measured transaction failed");
        return vm.lastCallGas().gasTotalUsed;
    }

    /// Sends the transfer `cd`, which the Safe must refuse: the owner's signature doesn't count (GS024)
    function _refused(bytes memory cd) internal {
        (bool ok, bytes memory ret) = address(safe).call(cd);
        assertFalse(ok, "transfer taken");
        assertEq(ret, abi.encodeWithSignature("Error(string)", "GS024"));
    }

    function _log(string memory what, uint256 gas, uint256 bytes_) internal pure {
        console.log(string.concat(what, ": gas ", vm.toString(gas), ", calldata bytes ", vm.toString(bytes_)));
    }

    /// The main key's tree and the board's (certified, with its tree), each enrolled for the Safe; returns the gas of
    /// the three transactions
    function _enrolBoth()
        internal
        returns (
            WotsKey memory mainTree,
            WotsKey memory boardTree,
            uint256 enrolGas,
            uint256 certifyGas,
            uint256 boardGas
        )
    {
        mainTree = _tree("main", 0, 0, address(safe), START);
        bytes memory cd = _enrollCall(
            address(safe), 0, mainTree, START, _signF(mainSk, _certificateDigest(mainTree, address(safe), 0, 0, START))
        );
        enrolGas = _gas(address(owner), cd);
        _log("enrol the main key's tree (leanSphincs-f, through the adapter)", enrolGas, cd.length);

        cd = _certifyCall(BOARD, 1, boardSk, _signF(mainSk, _deviceDigest(BOARD, 1, boardSk)));
        certifyGas = _gas(address(owner), cd);
        _log("certify a device (leanSphincs-f)", certifyGas, cd.length);

        boardTree = _tree("board", BOARD, 1, address(safe), START);
        cd = _enrollCall(
            address(safe),
            BOARD,
            boardTree,
            START,
            _signF(boardSk, _certificateDigest(boardTree, address(safe), BOARD, 1, START))
        );
        boardGas = _gas(address(owner), cd);
        _log("enrol a device's tree", boardGas, cd.length);
    }

    // --- transfers ---

    /// One-time keys of the main key and of a device sign transfers; each key once.
    function test_oneTimeKeys() public {
        (WotsKey memory mainTree, WotsKey memory boardTree,,,) = _enrolBoth();
        bytes memory cd = _transfer(mainTree, 0);
        _gas(address(safe), cd);
        _refused(cd); // the nonce moved on: the same signature is for nonce 0
        _gas(address(safe), _transfer(boardTree, BOARD));
        assertEq(safe.nonce(), 2);
        assertEq(recipient.balance, 1 wei + 2 gwei);
    }

    /// The first main key (leanSphincs-f) moves to protocol key 0 and keeps what it certified: both trees still sign.
    function test_updateKeepsTrees() public {
        (WotsKey memory mainTree, WotsKey memory boardTree,,,) = _enrolBoth();
        _gas(address(safe), _transfer(boardTree, BOARD));
        assertTrue(_toProtocolKey(false));
        (address verifier, bytes32 key,,,) = owner.mainKey();
        assertEq(verifier, protocolVerifier);
        assertEq(key, _pk(0));
        _gas(address(safe), _transfer(boardTree, BOARD));
        _gas(address(safe), _transfer(mainTree, 0));
        assertEq(safe.nonce(), 3);
    }

    /// The same move with a reset: neither tree signs any more, until the new key enrols a tree of its generation.
    function test_updateResetEndsTrees() public {
        (WotsKey memory mainTree, WotsKey memory boardTree,,,) = _enrolBoth();
        assertTrue(_toProtocolKey(true));
        _refused(_transfer(boardTree, BOARD));
        _refused(_transfer(mainTree, 0));

        WotsKey memory t = _tree("protocol main", 0, 1, address(safe), START);
        bytes memory cd =
            _enrollCall(address(safe), 0, t, START, _signed(0, _certificateDigest(t, address(safe), 0, 1, START)));
        _log("enrol the main key's tree (protocol key)", _gas(address(owner), cd), cd.length);
        _gas(address(safe), _transfer(t, 0));
        assertEq(safe.nonce(), 1);
    }

    /// An app asks the Safe about a message (EIP-1271 through the fallback handler); the board's key signed it.
    function test_message() public {
        assertTrue(_certifyF(BOARD, 1, boardSk));
        bytes32 appHash = keccak256("an app's typed data");
        bytes32 msgHash = SafeHarness.messageHash(appHash);
        bytes32 smh = safe.safeMessageHash(msgHash);
        bytes memory keySig = _signF(boardSk, owner.messageDigest(address(safe), BOARD, 1, smh));
        bytes memory sigs = _one(address(owner), _messageSig(BOARD, address(safe), msgHash, keySig));
        assertEq(IERC1271(address(safe)).isValidSignature(appHash, sigs), MAGIC);
        console.log("message signature of a device, bytes", 1 + 1 + 20 + 32 + keySig.length);
    }

    /// After the freeze (EIP-8425's draft: ecRecover gone, a call to address 1 returns nothing), one-time keys still
    /// sign.
    function test_freeze() public {
        (WotsKey memory mainTree, WotsKey memory boardTree,,,) = _enrolBoth();
        vm.mockCall(address(1), bytes(""), bytes(""));
        _gas(address(safe), _transfer(mainTree, 0));
        _gas(address(safe), _transfer(boardTree, BOARD));
        assertEq(safe.nonce(), 2);
    }

    // --- gas ---

    /// Transaction gas: enrolment, a device's certificate, transfers at steady state (nonce >= 1, the recipient's
    /// balance nonzero) with a one-time key of the main key and of a device, against WinterlockOwner v2 (leanSphincs-f
    /// member key, its tree) in a 1-of-1 Safe of the same release; then updates. Forge runs each top-level call as a
    /// transaction of its own (isolate), with intrinsic gas and the calldata floor; no refunds are earned.
    function test_gas() public {
        console.log(string.concat("Safe ", _version(), ", transaction gas"));
        (WotsKey memory mainTree, WotsKey memory boardTree,,,) = _enrolBoth();
        _gas(address(safe), _transfer(boardTree, BOARD)); // nonce 0 -> 1
        bytes memory cd = _transfer(mainTree, 0);
        _log("transfer, one-time key of the main key (device 0)", _gas(address(safe), cd), cd.length);
        cd = _transfer(boardTree, BOARD);
        _log("transfer, one-time key of a device", _gas(address(safe), cd), cd.length);
        (uint256 v2Gas, uint256 v2Bytes) = _v2Transfer();
        _log("transfer, WinterlockOwner v2 (member key's tree), for comparison", v2Gas, v2Bytes);

        bytes32 digest = _updateDigest(protocolVerifier, _pk(0), address(0), false);
        cd = _updateCall(protocolVerifier, _pk(0), address(0), false, _signF(mainSk, digest), _signed(0, digest));
        _log("update, leanSphincs-f to the protocol key, keep (two signatures)", _gas(address(owner), cd), cd.length);
        cd = _transfer(boardTree, BOARD);
        _log("transfer, one-time key of a device, after the update", _gas(address(safe), cd), cd.length);

        // naming a checker (one signature, the same key), then a reset (one signature, the same key)
        digest = _updateDigest(protocolVerifier, _pk(0), address(checker), false);
        cd = _updateCall(protocolVerifier, _pk(0), address(checker), false, _signed(0, digest), "");
        _log("update, naming a checker (one signature)", _gas(address(owner), cd), cd.length);
        digest = _updateDigest(protocolVerifier, _pk(0), address(checker), true);
        cd = _updateCall(protocolVerifier, _pk(0), address(checker), true, _signed(0, digest), "");
        _log("update, reset with the same key (one signature, one device active)", _gas(address(owner), cd), cd.length);

        // the leak case: a reset to another key, which signs too; no device is active any more
        digest = _updateDigest(protocolVerifier, _pk(1), address(0), true);
        cd = _updateCall(protocolVerifier, _pk(1), address(0), true, _signed(0, digest), _signed(1, digest));
        _log("update, reset to another protocol key (two signatures)", _gas(address(owner), cd), cd.length);
    }

    /// A 1-of-1 Safe of the same release with a WinterlockOwner v2 of a leanSphincs-f key, enrolled; the gas of its
    /// second transfer
    function _v2Transfer() internal returns (uint256 gasUsed, uint256 calldataBytes) {
        StatelessKey memory sk = StatelessSignerF.testKey("combined owner: v2 member");
        WinterlockOwner v2 = WinterlockOwner(
            SafeOwnerDeployment.deploy(
                Ops.params(_p()), StatelessSigner.publicKey(sk), SafeOwnerDeployment.LEAN_SPHINCS_F
            )
        );
        address[] memory list = new address[](1);
        list[0] = address(v2);
        ISafe s = SafeHarness.createSafe(rel, list, 1, 1);
        vm.deal(address(s), 1 ether);
        Member memory m = Member("v2 member", sk, v2);
        WotsKey memory t = OwnerSigner.opsTree(_p(), m, address(s), START, H, H);
        (bool ok,) = address(v2).call(OwnerSigner.enrollCalldata(m, t, address(s), START));
        assertTrue(ok, "v2 enrol");
        for (uint256 i; i < 2; ++i) {
            SafeTx memory st = SafeHarness.transfer(recipient, 1 gwei, i);
            bytes32 h = s.hash(st);
            bytes memory cd = SafeHarness.execCalldata(
                st, _one(address(v2), OwnerSigner.txSignature(t, START, 0, address(s), st, h))
            );
            gasUsed = _gas(address(s), cd);
            calldataBytes = cd.length;
        }
    }
}

contract SafeCombinedOwnerV141Test is SafeCombinedOwnerTest {
    function _version() internal pure override returns (string memory) {
        return "v1.4.1";
    }
}

contract SafeCombinedOwnerV150Test is SafeCombinedOwnerTest {
    function _version() internal pure override returns (string memory) {
        return "v1.5.0";
    }
}
