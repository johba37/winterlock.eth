// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console} from "forge-std/Test.sol";
import {ISafe} from "safe-v1.5.0/interfaces/ISafe.sol";

import {ProtocolKeyOwner} from "../../src/protocol/ProtocolKeyOwner.sol";
import {ProtocolKeyOwnerFactory} from "../../src/protocol/ProtocolKeyOwnerFactory.sol";
import {ProtocolKeyFixture, MockClaimChecker} from "../utils/ProtocolKeyFixture.sol";
import {SafeHarness, SafeRelease, SafeTx, OwnerSignature, IERC1271} from "../utils/SafeHarness.sol";

/// A ProtocolKeyOwner (leanVM's leanSPHINCS key, its contract verifier) as the owner of a Safe, on Safe v1.4.1 and
/// v1.5.0: a transfer signed through the contract verifier, the same after the key named a checker but as a claim (a
/// mock checker standing in for HASCLAIM), and an app's message through the fallback handler.
abstract contract SafeProtocolKeyOwnerTest is ProtocolKeyFixture {
    using SafeHarness for ISafe;

    SafeRelease internal rel;
    address internal verifier;
    ProtocolKeyOwnerFactory internal factory;
    MockClaimChecker internal checker;
    ProtocolKeyOwner internal owner;
    ISafe internal safe; // 1-of-1, the owner
    bytes32 internal pk0;

    address internal recipient = makeAddr("recipient");
    address internal app = makeAddr("app");

    bytes4 internal constant MAGIC = 0x1626ba7e;

    function _version() internal pure virtual returns (string memory);

    function setUp() public {
        _loadFixture();
        // the order fixes the addresses, which the fixture's digests depend on
        rel = SafeHarness.deployRelease(_version());
        verifier = _deployVerifier();
        factory = new ProtocolKeyOwnerFactory(new ProtocolKeyOwner());
        checker = new MockClaimChecker();
        pk0 = _pk(0);
        owner = ProtocolKeyOwner(factory.deploy(verifier, pk0));
        address[] memory list = new address[](1);
        list[0] = address(owner);
        safe = SafeHarness.createSafe(rel, list, 1, 0);
        vm.deal(address(safe), 10 ether);
    }

    function _one(bytes memory data) internal view returns (bytes memory) {
        OwnerSignature[] memory sigs = new OwnerSignature[](1);
        sigs[0] = SafeHarness.contractSig(address(owner), data);
        return SafeHarness.pack(sigs);
    }

    /// The key signs the owner's digest of the Safe's transaction hash; the signature doesn't carry over to the next
    /// nonce.
    function test_transfer() public {
        SafeTx memory t = SafeHarness.transfer(recipient, 1 ether, 0);
        bytes memory sigs = _one(_signed(0, owner.messageDigest(safe.hash(t))));
        assertTrue(safe.exec(t, sigs));
        // Forge runs this call as a transaction of its own: base gas and calldata (the 7,741-byte signature) included
        console.log(
            string.concat("Safe ", _version(), ": execTransaction with a signature, transaction gas"),
            vm.lastCallGas().gasTotalUsed
        );
        assertEq(recipient.balance, 1 ether);

        t.nonce = 1;
        vm.expectRevert(bytes("GS024")); // invalid contract signature
        safe.exec(t, sigs);
    }

    /// After the key named a checker, a transaction executes with the one-byte claim, when the checker vouches for
    /// the key's signature of the owner's digest; without that, the Safe refuses it.
    function test_claim() public {
        owner.update(
            verifier, pk0, address(checker), _signed(0, owner.updateDigest(0, verifier, pk0, address(checker))), ""
        );
        SafeTx memory t = SafeHarness.transfer(recipient, 1 ether, 0);
        vm.expectRevert(bytes("GS024"));
        safe.exec(t, _one(hex"02"));

        checker.set(pk0, owner.messageDigest(safe.hash(t)), true);
        assertTrue(safe.exec(t, _one(hex"02")));
        // a transaction of its own, as above; after the fork the proof frame would add the signature's bytes and the
        // protocol verifier's 13,200
        console.log(
            string.concat("Safe ", _version(), ": execTransaction with a claim, transaction gas"),
            vm.lastCallGas().gasTotalUsed
        );
        assertEq(recipient.balance, 1 ether);
    }

    /// An app asks the Safe isValidSignature(appHash, ...): the fallback handler wraps it in a SafeMessage, the owner
    /// is asked about its hash, and the key's signature of the owner's digest of it answers.
    function test_message() public {
        bytes32 appHash = keccak256("permit: 100 TST to app, nonce 7");
        bytes32 safeMessageHash = SafeHarness.safeMessageHash(safe, SafeHarness.messageHash(appHash));
        bytes memory sigs = _one(_signed(0, owner.messageDigest(safeMessageHash)));
        vm.prank(app);
        assertEq(IERC1271(address(safe)).isValidSignature(appHash, sigs), MAGIC);
        vm.prank(app);
        vm.expectRevert(bytes("GS024"));
        IERC1271(address(safe)).isValidSignature(keccak256("another"), sigs);
    }
}

contract SafeProtocolKeyOwnerV141Test is SafeProtocolKeyOwnerTest {
    function _version() internal pure override returns (string memory) {
        return "v1.4.1";
    }
}

contract SafeProtocolKeyOwnerV150Test is SafeProtocolKeyOwnerTest {
    function _version() internal pure override returns (string memory) {
        return "v1.5.0";
    }
}
