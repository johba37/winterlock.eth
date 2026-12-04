// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console} from "forge-std/Test.sol";
import {ISafe} from "safe-v1.5.0/interfaces/ISafe.sol";

import {SphincsOwnerAccount} from "../../src/vendor/sphincs-minus/SphincsOwnerAccount.sol";
import {WinterlockOwner} from "../../src/safe/WinterlockOwner.sol";
import {ValidatorDeployment} from "../../script/DeployValidator.s.sol";
import {SafeOwnerDeployment, StandardOwnerDeployment} from "../../script/DeploySafeOwner.s.sol";
import {WotsParams, WotsKey, Ops} from "../utils/WotsSigner.sol";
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

/// The standard owner (SphincsOwnerAccount, vendored unchanged from SPHINCs-) with leanSphincs-f keys (D16), as
/// Winterlock deploys it (StandardOwnerDeployment: deterministic address, frame module zero, so a co-signer only):
/// - on its own: its immutables and constructor checks, both EIP-1271 forms, what it refuses, the opcodes its code
///   may hold, the frame entry points closed;
/// - in a 2-of-3 Safe of three standard owners, on Safe v1.4.1 and v1.5.0: transfers, the signatures blob with two
///   contract signatures packed static parts first (what Safe's service gets wrong, safe-transaction-service#3154),
///   messages through the fallback handler, and a Safe with a standard owner next to a leanSphincs-f WinterlockOwner;
/// - sizes: the signature entry each owner adds, against the Transaction Service's 5,000-byte cap.
abstract contract SafeStandardOwnerTest is Test {
    using SafeHarness for ISafe;

    SafeRelease internal rel;
    StatelessKey[3] internal sks; // members' leanSphincs-f keys, kept: their keygen is costly
    SphincsOwnerAccount[3] internal owners;
    ISafe internal safe; // 2-of-3 of the three standard owners

    address internal recipient = makeAddr("recipient");
    address internal app = makeAddr("app");

    bytes4 internal constant MAGIC = 0x1626ba7e;
    bytes4 internal constant LEGACY_MAGIC = 0x20c13b0b;
    bytes4 internal constant INVALID = 0xffffffff;
    uint256 internal constant HIGH = 0xffffffffffffffffffffffffffffffff00000000000000000000000000000000;

    function _version() internal pure virtual returns (string memory);

    function setUp() public {
        if (ValidatorDeployment.DEPLOYER.code.length == 0) {
            vm.etch(ValidatorDeployment.DEPLOYER, ValidatorDeployment.DEPLOYER_CODE);
        }
        rel = SafeHarness.deployRelease(_version());
        address[] memory list = new address[](3);
        for (uint256 i; i < 3; ++i) {
            sks[i] = StatelessSignerF.testKey(string(abi.encode("standard owner", i)));
            owners[i] = SphincsOwnerAccount(payable(StandardOwnerDeployment.deploy(_key(i))));
            list[i] = address(owners[i]);
        }
        safe = SafeHarness.createSafe(rel, list, 2, 0);
        vm.deal(address(safe), 10 ether);
    }

    function _key(uint256 i) internal view returns (bytes32) {
        return StatelessSigner.publicKey(sks[i]);
    }

    /// Owner i's contract signature of the Safe transaction: its key signs the Safe's transaction hash as is
    function _sign(uint256 i, ISafe s, SafeTx memory t) internal view returns (OwnerSignature memory) {
        return SafeHarness.contractSig(address(owners[i]), StatelessSigner.sign(sks[i], s.hash(t)));
    }

    /// Owner i's contract signature of the SafeMessage the fallback handler builds for `appHash`
    function _messageSig(uint256 i, ISafe s, bytes32 appHash) internal view returns (OwnerSignature memory) {
        bytes32 safeMsgHash = SafeHarness.safeMessageHash(s, SafeHarness.messageHash(appHash));
        return SafeHarness.contractSig(address(owners[i]), StatelessSigner.sign(sks[i], safeMsgHash));
    }

    // --- the owner on its own ---

    /// Its key, verifier and module are the ones Winterlock deploys it with, at the address StandardOwnerDeployment
    /// predicts from the key alone; deploying again is a no-op.
    function test_deployment() public {
        SphincsOwnerAccount o = owners[0];
        bytes32 key = _key(0);
        assertEq(o.pkSeed(), key << 128, "pkSeed: P, high-aligned");
        assertEq(o.pkRoot(), key & bytes32(HIGH), "pkRoot: the root, high-aligned");
        assertEq(o.verifier(), SafeOwnerDeployment.predictVerifierF());
        assertEq(o.frameModule(), address(0));
        assertEq(address(o), StandardOwnerDeployment.predict(key));
        assertEq(StandardOwnerDeployment.deploy(key), address(o));
        assertTrue(StandardOwnerDeployment.predict(_key(1)) != address(o));
        console.log("standard owner: runtime bytes", address(o).code.length);
    }

    /// The constructor refuses a key with low bits set and a verifier or module without code. Created with CREATE,
    /// not `new` under vm.expectRevert (see WinterlockOwnerTest.test_constructorChecks).
    function test_constructorChecks() public {
        bytes32 seed = _key(0) << 128;
        bytes32 root = _key(0) & bytes32(HIGH);
        address v = SafeOwnerDeployment.predictVerifierF();
        bytes memory code = type(SphincsOwnerAccount).creationCode;
        assertEq(_create(abi.encodePacked(code, abi.encode(seed, root, v, address(0)))), ""); // control
        bytes memory nonCanonical = abi.encodeWithSelector(SphincsOwnerAccount.NonCanonicalKey.selector);
        assertEq(
            _create(abi.encodePacked(code, abi.encode(seed | bytes32(uint256(1)), root, v, address(0)))), nonCanonical
        );
        assertEq(
            _create(abi.encodePacked(code, abi.encode(seed, root | bytes32(uint256(1)), v, address(0)))), nonCanonical
        );
        bytes memory noCode = abi.encodeWithSelector(SphincsOwnerAccount.VerifierHasNoCode.selector);
        assertEq(_create(abi.encodePacked(code, abi.encode(seed, root, makeAddr("nothing"), address(0)))), noCode);
        bytes memory noModule = abi.encodeWithSelector(SphincsOwnerAccount.FrameModuleHasNoCode.selector);
        assertEq(_create(abi.encodePacked(code, abi.encode(seed, root, v, makeAddr("nothing")))), noModule);
    }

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

    /// Both EIP-1271 forms take the key's signature of the hash as is (the legacy form hashes its data first). It
    /// refuses another hash, another key's signature, a leanSphincs signature by the same key words, and signatures
    /// of other lengths, with the invalid answer, never a revert.
    function test_isValidSignature() public view {
        SphincsOwnerAccount o = owners[0];
        bytes memory data = abi.encodePacked(bytes2(0x1901), keccak256("domain"), keccak256("struct"));
        bytes32 h = keccak256(data);
        bytes memory sig = StatelessSigner.sign(sks[0], h);
        assertEq(sig.length, 4660);
        assertEq(o.isValidSignature(h, sig), MAGIC);
        assertEq(o.isValidSignature(data, sig), LEGACY_MAGIC);
        assertEq(o.isValidSignature(keccak256("another"), sig), INVALID);
        assertEq(o.isValidSignature(bytes.concat(data, hex"00"), sig), INVALID);
        assertEq(o.isValidSignature(h, StatelessSigner.sign(sks[1], h)), INVALID, "another key");
        StatelessKey memory asLean = sks[0];
        asLean.scheme = StatelessSigner.SCHEME;
        assertEq(o.isValidSignature(h, StatelessSigner.sign(asLean, h)), INVALID, "leanSphincs, same key words");
        assertEq(o.isValidSignature(h, ""), INVALID);
        assertEq(o.isValidSignature(h, bytes.concat(sig, hex"00")), INVALID);
        bytes memory flipped = bytes.concat(sig);
        flipped[1000] ^= 0x01;
        assertEq(o.isValidSignature(h, flipped), INVALID);
    }

    /// With the frame module zero it can't send a frame transaction: both entry points revert, for the entry point
    /// too. It accepts ETH (Safe refunds), which then stays there.
    function test_framesClosed() public {
        vm.expectRevert(SphincsOwnerAccount.NotEntryPoint.selector);
        owners[0].verifyFrameAndApprove();
        vm.prank(address(0xaa));
        vm.expectRevert(SphincsOwnerAccount.NoFrameModule.selector);
        owners[0].verifyFrameAndApprove();
        vm.prank(address(0xaa));
        vm.expectRevert(SphincsOwnerAccount.NoFrameModule.selector);
        owners[0].verifyFrameAndApprove(1);
        vm.deal(address(this), 1 ether);
        (bool ok,) = address(owners[0]).call{value: 1 ether}("");
        assertTrue(ok);
        assertEq(address(owners[0]).balance, 1 ether);
    }

    /// Its runtime code holds no CALL, CALLCODE, CREATE, CREATE2, SSTORE, LOG or SELFDESTRUCT: its only outgoing calls
    /// are the STATICCALL to the verifier and the DELEGATECALL to the module (upstream's invariant, checked again on
    /// this repository's build). PUSH data is skipped, and so is the compiler's metadata at the end (a CBOR map, here
    /// only the compiler version: bytecode_hash = "none"), whose length is the code's last two bytes.
    function test_noForbiddenOpcodes() public view {
        bytes memory code = address(owners[0]).code;
        uint256 metadata = (uint256(uint8(code[code.length - 2])) << 8 | uint8(code[code.length - 1])) + 2;
        uint256 end = code.length - metadata;
        assertEq(uint8(code[end]), 0xa1, "a CBOR map of one entry");
        uint256 statics;
        for (uint256 i; i < end; ++i) {
            uint8 op = uint8(code[i]);
            if (op >= 0x60 && op <= 0x7f) {
                i += op - 0x5f;
                continue;
            }
            assertTrue(op != 0xf1 && op != 0xf2 && op != 0xf0 && op != 0xf5, "a call or create");
            assertTrue(op != 0x55, "SSTORE");
            assertTrue(op < 0xa0 || op > 0xa4, "LOG");
            assertTrue(op != 0xff, "SELFDESTRUCT");
            if (op == 0xfa) ++statics;
        }
        assertGt(statics, 0);
    }

    // --- in a Safe ---

    /// 2-of-3 transfers: any two owners sign the Safe's transaction hash; one alone, or a signature for another nonce,
    /// is refused.
    function test_transfers() public {
        SafeTx memory t = SafeHarness.transfer(recipient, 1 ether, 0);
        OwnerSignature[] memory single = new OwnerSignature[](1);
        single[0] = _sign(0, safe, t);
        bytes memory one = SafeHarness.pack(single);
        vm.expectRevert(); // one signature for a threshold of two
        safe.exec(t, one);

        assertTrue(safe.exec(t, SafeHarness.pack(_sign(0, safe, t), _sign(1, safe, t))));
        assertEq(recipient.balance, 1 ether);
        assertEq(safe.nonce(), 1);

        // signed for nonce 1, executed at nonce 2: the Safe's hash differs, the owners refuse it
        t.nonce = 1;
        bytes memory forNonce1 = SafeHarness.pack(_sign(1, safe, t), _sign(2, safe, t));
        assertTrue(safe.exec(t, SafeHarness.pack(_sign(0, safe, t), _sign(2, safe, t))));
        t.nonce = 2;
        vm.expectRevert(bytes("GS024")); // invalid contract signature
        safe.exec(t, forNonce1);
        assertEq(recipient.balance, 2 ether);
    }

    /// The signatures blob with two contract signatures: both static parts first, in increasing owner order, then
    /// both data parts, each with its length word. Safe's service builds a blob that the Safe refuses with GS021 for
    /// two such owners (safe-transaction-service#3154): here both static parts' offsets point into the data parts,
    /// and an entry at the service's own size is checked against its cap.
    function test_signaturesBlob() public {
        SafeTx memory t = SafeHarness.transfer(recipient, 1 ether, 0);
        OwnerSignature memory a = _sign(0, safe, t);
        OwnerSignature memory b = _sign(2, safe, t);
        bytes memory sigs = SafeHarness.pack(a, b);
        assertEq(sigs.length, 2 * 65 + 2 * (32 + 4660));
        // static part 1: r = the lower owner, s = 130 (the first data part), v = 0
        (address lo, address hi) = address(owners[0]) < address(owners[2])
            ? (address(owners[0]), address(owners[2]))
            : (address(owners[2]), address(owners[0]));
        assertEq(address(uint160(uint256(_word(sigs, 0)))), lo);
        assertEq(uint256(_word(sigs, 32)), 130);
        assertEq(uint8(sigs[64]), 0);
        assertEq(address(uint160(uint256(_word(sigs, 65)))), hi);
        assertEq(uint256(_word(sigs, 97)), 130 + 32 + 4660);
        assertEq(uint256(_word(sigs, 130)), 4660);
        assertTrue(safe.exec(t, sigs));

        // one owner's entry as Safe's service stores a confirmation: 65 + 32 + data, under its 5,000-byte cap
        assertEq(65 + 32 + a.data.length, 4757);
        assertLt(65 + 32 + a.data.length, 5000);
    }

    function _word(bytes memory b, uint256 at) internal pure returns (bytes32 w) {
        assembly ("memory-safe") {
            w := mload(add(add(b, 0x20), at))
        }
    }

    /// An app asks the Safe isValidSignature(bytes32, bytes): the fallback handler wraps the hash in a SafeMessage of
    /// this Safe, and each owner's key signs that SafeMessage hash as is. A signature for another Safe is refused.
    function test_messageThroughFallbackHandler() public {
        bytes32 appHash = keccak256("permit: 100 TST to app, nonce 7");
        bytes memory sigs = SafeHarness.pack(_messageSig(0, safe, appHash), _messageSig(1, safe, appHash));
        vm.prank(app);
        assertEq(IERC1271(address(safe)).isValidSignature(appHash, sigs), MAGIC);

        address[] memory list = new address[](3);
        for (uint256 i; i < 3; ++i) {
            list[i] = address(owners[i]);
        }
        ISafe twin = SafeHarness.createSafe(rel, list, 2, 1);
        bytes memory forTwin = SafeHarness.pack(_messageSig(0, twin, appHash), _messageSig(1, twin, appHash));
        vm.prank(app);
        vm.expectRevert(bytes("GS024"));
        IERC1271(address(safe)).isValidSignature(appHash, forTwin);
    }

    /// A Safe whose owners are a standard owner and a member's leanSphincs-f WinterlockOwner (with its operation tree
    /// enrolled) and a third: one signature of each kind executes a transfer, and the two answer a message together.
    function test_nextToWinterlockOwner() public {
        uint256 params = Ops.params(WotsParams(24, 431, 4, 0));
        StatelessKey memory memberKey = StatelessSignerF.testKey("winterlock owner");
        WinterlockOwner w = WinterlockOwner(
            SafeOwnerDeployment.deploy(params, StatelessSigner.publicKey(memberKey), SafeOwnerDeployment.LEAN_SPHINCS_F)
        );
        address[] memory list = new address[](3);
        (list[0], list[1], list[2]) = (address(owners[0]), address(w), address(owners[1]));
        ISafe mixed = SafeHarness.createSafe(rel, list, 2, 2);
        vm.deal(address(mixed), 1 ether);
        Member memory m = Member("winterlock owner", memberKey, w);
        WotsKey memory tree = OwnerSigner.opsTree(WotsParams(24, 431, 4, 0), m, address(mixed), 0, 4, 4);
        (bool ok,) = address(w).call(OwnerSigner.enrollCalldata(m, tree, address(mixed), 0));
        assertTrue(ok, "enroll");

        SafeTx memory t = SafeHarness.transfer(recipient, 0.5 ether, 0);
        bytes memory wSig = OwnerSigner.txSignature(tree, 0, 0, address(mixed), t, mixed.hash(t));
        assertTrue(mixed.exec(t, SafeHarness.pack(_sign(0, mixed, t), SafeHarness.contractSig(address(w), wSig))));
        assertEq(recipient.balance, 0.5 ether);

        bytes32 appHash = keccak256("an app's hash");
        bytes32 msgHash = SafeHarness.messageHash(appHash);
        bytes memory wMsg =
            OwnerSigner.messageSignature(m, address(mixed), msgHash, SafeHarness.safeMessageHash(mixed, msgHash));
        assertEq(wMsg.length, 22 + 32 + 4660);
        bytes memory sigs = SafeHarness.pack(_messageSig(1, mixed, appHash), SafeHarness.contractSig(address(w), wMsg));
        vm.prank(app);
        assertEq(IERC1271(address(mixed)).isValidSignature(appHash, sigs), MAGIC);
        console.log("WinterlockOwner (leanSphincs-f) message entry, bytes", 65 + 32 + wMsg.length);
    }
}

contract SafeStandardOwnerV141Test is SafeStandardOwnerTest {
    function _version() internal pure override returns (string memory) {
        return "v1.4.1";
    }
}

contract SafeStandardOwnerV150Test is SafeStandardOwnerTest {
    function _version() internal pure override returns (string memory) {
        return "v1.5.0";
    }
}
