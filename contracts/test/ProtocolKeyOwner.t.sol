// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console} from "forge-std/Test.sol";
import {ProtocolKeyOwner} from "../src/protocol/ProtocolKeyOwner.sol";
import {ProtocolKeyOwnerFactory} from "../src/protocol/ProtocolKeyOwnerFactory.sol";
import {ProtocolKeyFixture, MockClaimChecker, HaltingClaimChecker} from "./utils/ProtocolKeyFixture.sol";

/// ProtocolKeyOwner with leanVM's leanSPHINCS keys and the contract verifier of that key type: its address, the
/// signature and claim kinds, naming a checker, replacing the key, and what an update must carry. The checker is a
/// mock: no network runs EIP-8141's proof frames yet.
contract ProtocolKeyOwnerTest is ProtocolKeyFixture {
    address internal verifier;
    ProtocolKeyOwner internal implementation;
    ProtocolKeyOwnerFactory internal factory;
    MockClaimChecker internal checker;
    ProtocolKeyOwner internal owner;
    bytes32 internal pk0;
    bytes32 internal pk1;

    bytes4 internal constant MAGIC = 0x1626ba7e;
    bytes4 internal constant LEGACY_MAGIC = 0x20c13b0b;
    bytes4 internal constant INVALID = 0xffffffff;
    /// What an app asks about: through the legacy form as is, through the current one as its hash
    bytes internal constant DATA = "an app's message";

    event Updated(uint64 indexed updates, address verifier, bytes32 key, address checker);

    function setUp() public {
        _loadFixture();
        // the order fixes the addresses, which the fixture's digests depend on
        verifier = _deployVerifier();
        implementation = new ProtocolKeyOwner();
        factory = new ProtocolKeyOwnerFactory(implementation);
        checker = new MockClaimChecker();
        pk0 = _pk(0);
        pk1 = _pk(1);
        owner = ProtocolKeyOwner(factory.deploy(verifier, pk0));
    }

    function _signer(ProtocolKeyOwner o) internal view returns (address v, bytes32 k, address c, uint64 u) {
        return o.signer();
    }

    // --- deployment ---

    /// The owner is where the factory predicts it from the first signer; deploying again changes nothing. The proxy
    /// starts with that signer, no checker and no update; the implementation has no signer.
    function test_deployment() public {
        assertEq(address(owner), factory.predict(verifier, pk0));
        assertEq(address(owner).code.length, 45 + 20 + 32);
        vm.recordLogs();
        assertEq(factory.deploy(verifier, pk0), address(owner));
        assertEq(vm.getRecordedLogs().length, 0);

        (address v, bytes32 k, address c, uint64 u) = _signer(owner);
        assertEq(v, verifier);
        assertEq(k, pk0);
        assertEq(c, address(0));
        assertEq(u, 0);
        (v, k, c, u) = _signer(implementation);
        assertEq(v, address(0));
        assertEq(k, 0);

        // another verifier or another key, another address
        assertTrue(factory.predict(address(checker), pk0) != address(owner));
        assertTrue(factory.predict(verifier, pk1) != address(owner));
    }

    function test_deploymentChecks() public {
        vm.expectRevert(ProtocolKeyOwnerFactory.InvalidSigner.selector);
        factory.deploy(makeAddr("no code"), pk0);
        vm.expectRevert(ProtocolKeyOwnerFactory.InvalidSigner.selector);
        factory.deploy(verifier, 0);
        // a proxy is no implementation, nor is an address without code
        vm.expectRevert(ProtocolKeyOwnerFactory.InvalidImplementation.selector);
        new ProtocolKeyOwnerFactory(owner);
        vm.expectRevert();
        new ProtocolKeyOwnerFactory(ProtocolKeyOwner(makeAddr("no code")));
    }

    // --- signatures ---

    /// The key's signature of messageDigest(hash), in both EIP-1271 forms; anything else is refused without a revert.
    function test_signature() public {
        bytes32 h = keccak256(DATA);
        bytes memory s = _signed(0, owner.messageDigest(h));
        assertEq(s.length, 1 + 7740);
        assertEq(owner.isValidSignature(h, s), MAGIC);
        assertEq(owner.isValidSignature(DATA, s), LEGACY_MAGIC);

        assertEq(owner.isValidSignature(keccak256("another"), s), INVALID);
        assertEq(owner.isValidSignature(bytes("another"), s), INVALID);
        bytes memory t = bytes.concat(s);
        t[1000] ^= bytes1(0x01);
        assertEq(owner.isValidSignature(h, t), INVALID, "a flipped bit");
        assertEq(owner.isValidSignature(h, bytes.concat(s, hex"00")), INVALID, "a byte more");
        t = bytes.concat(s);
        assembly {
            mstore(t, sub(mload(t), 1))
        }
        assertEq(owner.isValidSignature(h, t), INVALID, "a byte less");
        t = bytes.concat(s);
        t[0] = 0x00;
        assertEq(owner.isValidSignature(h, t), INVALID, "kind 0");
        t[0] = 0x02;
        assertEq(owner.isValidSignature(h, t), INVALID, "kind 2 with bytes after it");
        t[0] = 0x03;
        assertEq(owner.isValidSignature(h, t), INVALID, "kind 3");
        assertEq(owner.isValidSignature(h, ""), INVALID, "empty");
        // the signature of the bare hash, not of the owner's digest
        assertEq(owner.isValidSignature(owner.messageDigest(h), s), INVALID);

        // another owner with the same signer (from another factory), another chain, the implementation: refused
        ProtocolKeyOwner twin = ProtocolKeyOwner(new ProtocolKeyOwnerFactory(implementation).deploy(verifier, pk0));
        assertEq(twin.isValidSignature(h, s), INVALID, "another owner");
        assertEq(implementation.isValidSignature(h, s), INVALID, "the implementation");
        uint256 chain = block.chainid;
        vm.chainId(chain + 1);
        assertEq(owner.isValidSignature(h, s), INVALID, "another chain");
        vm.chainId(chain);
        assertEq(owner.isValidSignature(h, s), MAGIC);
    }

    /// A claim needs a checker: before one is named, the owner asks nothing.
    function test_claimNeedsChecker() public {
        bytes32 h = keccak256(DATA);
        checker.set(pk0, owner.messageDigest(h), true);
        assertEq(owner.isValidSignature(h, hex"02"), INVALID);
        assertEq(owner.isValidSignature(DATA, hex"02"), INVALID);
    }

    // --- naming a checker ---

    /// The key names a checker with one signed update. Claims then count, for exactly the key and digest the checker
    /// vouches for; signatures still do; the update can't be sent twice. A later update can be authorized by a claim
    /// too, and a checker that halts costs a bounded amount of gas.
    function test_nameChecker() public {
        bytes memory s = _signed(0, owner.updateDigest(0, verifier, pk0, address(checker)));
        vm.expectEmit(address(owner));
        emit Updated(1, verifier, pk0, address(checker));
        owner.update(verifier, pk0, address(checker), s, "");
        (address v, bytes32 k, address c, uint64 u) = _signer(owner);
        assertEq(v, verifier);
        assertEq(k, pk0);
        assertEq(c, address(checker));
        assertEq(u, 1);
        vm.expectRevert(ProtocolKeyOwner.InvalidUpdate.selector);
        owner.update(verifier, pk0, address(checker), s, "");

        bytes32 h = keccak256(DATA);
        assertEq(owner.isValidSignature(h, hex"02"), INVALID, "no claim");
        checker.set(pk0, owner.messageDigest(h), true);
        assertEq(owner.isValidSignature(h, hex"02"), MAGIC);
        assertEq(owner.isValidSignature(DATA, hex"02"), LEGACY_MAGIC);
        assertEq(owner.isValidSignature(h, hex"0200"), INVALID, "a claim has no bytes after its kind");
        assertEq(owner.isValidSignature(keccak256("another"), hex"02"), INVALID, "another hash");
        checker.set(pk1, owner.messageDigest(keccak256("for key 1")), true);
        assertEq(owner.isValidSignature(keccak256("for key 1"), hex"02"), INVALID, "another key's claim");
        checker.set(pk0, h, true);
        assertEq(owner.isValidSignature(owner.messageDigest(h), hex"02"), INVALID, "the bare hash's claim");
        // the signature path stays
        assertEq(owner.isValidSignature(h, _signed(0, owner.messageDigest(h))), MAGIC);

        // a claim doesn't authorize an update, even one the checker vouches for; a signature does, without a second
        // signature for the same key and verifier
        HaltingClaimChecker halting = new HaltingClaimChecker();
        bytes32 d = owner.updateDigest(1, verifier, pk0, address(halting));
        checker.set(pk0, d, true);
        vm.expectRevert(ProtocolKeyOwner.InvalidUpdate.selector);
        owner.update(verifier, pk0, address(halting), hex"02", "");
        s = _signed(0, d);
        vm.expectRevert(ProtocolKeyOwner.InvalidUpdate.selector);
        owner.update(verifier, pk0, address(halting), s, s);
        owner.update(verifier, pk0, address(halting), s, "");
        (,, c, u) = _signer(owner);
        assertEq(c, address(halting));
        assertEq(u, 2);
        assertEq(owner.isValidSignature(h, hex"02"), INVALID);
        uint256 g = vm.lastCallGas().gasTotalUsed;
        console.log("a claim asked of a checker that halts, gas in the owner's frame", g);
        // the 50,000 the checker gets, and the owner's own reads and calls
        assertLt(g, 50_000 + 15_000);
        assertEq(owner.isValidSignature(h, _signed(0, owner.messageDigest(h))), MAGIC);
    }

    // --- replacing the key ---

    /// The old key and the new one sign one update to the new key, at the same address: the new key signs from then
    /// on, the old one neither signs nor updates. Without the new key's signature, or with a verifier the new key
    /// can't sign through, the update is refused: no pair that can't sign takes over.
    function test_replaceKey() public {
        bytes32 d = owner.updateDigest(0, verifier, pk1, address(0));
        bytes memory byOld = _signed(0, d);
        bytes memory byNew = _signed(1, d);
        vm.expectRevert(ProtocolKeyOwner.InvalidUpdate.selector);
        owner.update(verifier, pk1, address(0), byOld, "");
        vm.expectRevert(ProtocolKeyOwner.InvalidUpdate.selector);
        owner.update(verifier, pk1, address(0), byOld, byOld);
        vm.expectRevert(ProtocolKeyOwner.InvalidUpdate.selector);
        owner.update(verifier, pk1, address(0), byNew, byNew);
        // a contract with code that isn't a verifier of the key: the old key signed it, the new key can't sign through it
        bytes memory toChecker = _signed(0, owner.updateDigest(0, address(checker), pk1, address(0)));
        vm.expectRevert(ProtocolKeyOwner.InvalidUpdate.selector);
        owner.update(address(checker), pk1, address(0), toChecker, byNew);

        owner.update(verifier, pk1, address(0), byOld, byNew);
        (address v, bytes32 k, address c, uint64 u) = _signer(owner);
        assertEq(v, verifier);
        assertEq(k, pk1);
        assertEq(c, address(0));
        assertEq(u, 1);
        assertEq(factory.predict(verifier, pk0), address(owner));

        bytes32 h = keccak256(DATA);
        assertEq(owner.isValidSignature(h, _signed(0, owner.messageDigest(h))), INVALID, "the old key");
        assertEq(owner.isValidSignature(h, _signed(1, owner.messageDigest(h))), MAGIC, "the new key");

        bytes memory back = _signed(0, owner.updateDigest(1, verifier, pk0, address(0)));
        vm.expectRevert(ProtocolKeyOwner.InvalidUpdate.selector);
        owner.update(verifier, pk0, address(0), back, back);
    }

    /// An update needs a verifier with code, a key and a checker with code (or none), and the current key's signature
    /// of exactly its updateDigest (with the new key's): a message signature doesn't do. The implementation can't be
    /// updated.
    function test_updateChecks() public {
        bytes32 d = owner.updateDigest(0, verifier, pk1, address(0));
        bytes memory s = _signed(0, d);
        bytes memory n = _signed(1, d);
        vm.expectRevert(ProtocolKeyOwner.InvalidUpdate.selector);
        owner.update(makeAddr("no code"), pk1, address(0), s, n);
        vm.expectRevert(ProtocolKeyOwner.InvalidUpdate.selector);
        owner.update(verifier, 0, address(0), s, n);
        vm.expectRevert(ProtocolKeyOwner.InvalidUpdate.selector);
        owner.update(verifier, pk1, makeAddr("no code"), s, n);
        vm.expectRevert(ProtocolKeyOwner.InvalidUpdate.selector);
        owner.update(verifier, pk1, address(checker), s, n);
        bytes memory message = _signed(0, owner.messageDigest(keccak256(DATA)));
        vm.expectRevert(ProtocolKeyOwner.InvalidUpdate.selector);
        owner.update(verifier, pk1, address(0), message, n);
        vm.expectRevert(ProtocolKeyOwner.InvalidUpdate.selector);
        implementation.update(verifier, pk1, address(0), s, n);
        owner.update(verifier, pk1, address(0), s, n);
    }

    /// The gas of a check through the contract verifier in the owner's frame (a view call, which Forge doesn't run as
    /// a transaction of its own)
    function test_gas() public view {
        bytes32 h = keccak256(DATA);
        bytes memory s = _signed(0, owner.messageDigest(h));
        assertEq(owner.isValidSignature(h, s), MAGIC);
        console.log("isValidSignature with a signature, owner's frame", vm.lastCallGas().gasTotalUsed);
    }
}
