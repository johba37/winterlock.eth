// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {WotsVerifierD6} from "../src/WotsVerifierD6.sol";
import {SharedWotsVerifier} from "../src/SharedWotsVerifier.sol";
import {IWotsVerifier} from "../src/interfaces/IWotsVerifier.sol";
import {WotsVerifier} from "../src/WotsVerifier.sol";
import {WotsParams, WotsSigner, WotsTree, WotsKey, Ops} from "./utils/WotsSigner.sol";

/// WotsVerifierD6 against SharedWotsVerifier, the verifier the earlier owners call: for parameter set D6 both must
/// succeed or revert together and return the same root; every other parameter set must revert in WotsVerifierD6.
/// Signatures are real (WotsSigner), with paths up to the combined owner's height cap (40). The revert data may differ.
contract WotsVerifierD6Test is Test {
    IWotsVerifier internal d6;
    IWotsVerifier internal shared;

    uint128 internal constant SEED = 0x5eed0000000000000000000000000d06;
    bytes32 internal constant SK = keccak256("winterlock.test.verifier-d6");
    /// D6: n = 24, w = 16, keccak256, target sum 431
    uint256 internal constant D6 = 0x1af00000418;
    uint256 internal constant MAX_HEIGHT = 40;

    function setUp() public {
        d6 = IWotsVerifier(address(new WotsVerifierD6()));
        shared = new SharedWotsVerifier();
    }

    /// formal/wots-evm is about the bytes in formal/wots/test/WotsVerifierD6.runtime.hex, whose SHA-256 its
    /// scripts/lift.sh pins: the source compiles to them (./check-proofs.py checks the same, and the code on Sepolia).
    function test_runtimeIsTheLiftedBytes() public view {
        assertEq(sha256(address(d6).code), 0x98a8acfc1e71d80a20ffbbc9560c8f60ae357317f8cce05b7461f764e1d6ae14);
    }

    function _p() internal pure returns (WotsParams memory) {
        return WotsParams(24, 431, 4, 0);
    }

    /// Both verifiers on the same call: the same outcome, and the same root when both succeed
    function _both(uint256 params, uint128 seed, uint256 keyIndex, bytes32 m, bytes memory sigAndPath)
        internal
        view
        returns (bool ok, bytes32 root)
    {
        bytes memory call = abi.encodeCall(IWotsVerifier.computeRoot, (params, seed, keyIndex, m, sigAndPath));
        (bool okD6, bytes memory outD6) = address(d6).staticcall(call);
        (bool okShared, bytes memory outShared) = address(shared).staticcall(call);
        assertEq(okD6, okShared, "one reverts, the other doesn't");
        if (okD6) {
            assertEq(outD6, outShared, "different roots");
            root = abi.decode(outD6, (bytes32));
        }
        ok = okD6;
    }

    /// A signature for key `keyIndex` with a path of `height` siblings derived from `salt`, and the root they imply
    function _signed(uint256 keyIndex, bytes32 m, uint256 height, bytes32 salt)
        internal
        pure
        returns (bytes memory sigAndPath, bytes32 expected)
    {
        WotsParams memory p = _p();
        sigAndPath = WotsSigner.sign(p, SEED, SK, keyIndex, m);
        bytes32 node = WotsSigner.leaf(p, SEED, SK, keyIndex);
        uint256 index = keyIndex;
        for (uint256 l; l < height; ++l) {
            bytes32 sib = WotsSigner.trunc(p, keccak256(abi.encode(salt, l)));
            sigAndPath = bytes.concat(sigAndPath, WotsSigner.pack(p, sib));
            node = index & 1 == 0
                ? WotsSigner.node(p, SEED, l + 1, index >> 1, node, sib)
                : WotsSigner.node(p, SEED, l + 1, index >> 1, sib, node);
            index >>= 1;
        }
        expected = node;
    }

    function test_paramsWordIsD6() public pure {
        assertEq(Ops.params(_p()), D6);
        assertEq(WotsVerifier.encodeParams(24, 4, 0, 431), D6);
        assertEq(WotsVerifier.sigBytes(D6), 1176);
    }

    function test_everyKeyInAFullTree() public view {
        WotsKey memory key = WotsTree.create(_p(), SEED, SK, 4, 4);
        bytes32 m = keccak256("full tree");
        for (uint256 i; i < 16; ++i) {
            bytes memory sig = bytes.concat(WotsSigner.sign(_p(), SEED, SK, i, m), WotsTree.path(key, i));
            (bool ok, bytes32 root) = _both(D6, SEED, i, m, sig);
            assertTrue(ok);
            assertEq(root, key.root, "valid signature rejected");
        }
    }

    function testFuzz_realSignatures(bytes32 m, uint64 rawIndex, uint8 rawHeight, bytes32 salt) public view {
        uint256 height = bound(rawHeight, 0, MAX_HEIGHT);
        uint256 keyIndex = height == 0 ? 0 : uint256(rawIndex) % (uint256(1) << (height > 63 ? 63 : height));
        (bytes memory sig, bytes32 expected) = _signed(keyIndex, m, height, salt);
        (bool ok, bytes32 root) = _both(D6, SEED, keyIndex, m, sig);
        assertTrue(ok);
        assertEq(root, expected);
    }

    /// Flipped bits anywhere in the signature or the path, another message, another key index, another seed
    function testFuzz_tampered(bytes32 m, uint16 pos, uint8 flip, uint8 which) public view {
        (bytes memory sig, bytes32 expected) = _signed(5, m, 6, keccak256("path"));
        uint256 keyIndex = 5;
        uint128 seed = SEED;
        bytes32 message = m;
        uint256 w = which % 4;
        if (w == 0) sig[pos % sig.length] ^= bytes1(flip == 0 ? 1 : flip);
        else if (w == 1) message = keccak256(abi.encode(m));
        else if (w == 2) keyIndex = 4;
        else seed = SEED + 1;
        (bool ok, bytes32 root) = _both(D6, seed, keyIndex, message, sig);
        if (ok) assertTrue(root != expected, "a tampered signature gave the root");
    }

    /// Digits whose sum misses 431: both give 0
    function test_targetMiss() public view {
        WotsParams memory p = _p();
        bytes32 m = keccak256("miss");
        bytes32 r;
        uint256[] memory a;
        uint256 sum;
        for (uint256 c;; ++c) {
            r = WotsSigner.randomizer(p, SK, 2, m, 1_000_000 + c);
            (a, sum) = WotsSigner.digits(p, WotsSigner.digest(p, SEED, 2, r, m));
            if (sum != p.targetSum) break;
        }
        bytes memory sig = WotsSigner.signDigits(p, SEED, SK, 2, a, r);
        (bool ok, bytes32 root) = _both(D6, SEED, 2, m, sig);
        assertTrue(ok);
        assertEq(root, bytes32(0));
    }

    function test_malformedLengthsRevertInBoth() public view {
        (bytes memory sig,) = _signed(1, keccak256("m"), 3, keccak256("p"));
        // shorter than a signature; a path that isn't whole hashes
        bytes memory short_ = new bytes(1175);
        bytes memory ragged = bytes.concat(sig, hex"01");
        (bool ok,) = _both(D6, SEED, 1, keccak256("m"), short_);
        assertFalse(ok);
        (ok,) = _both(D6, SEED, 1, keccak256("m"), ragged);
        assertFalse(ok);
        // a key index above 64 bits
        (ok,) = _both(D6, SEED, uint256(1) << 64, keccak256("m"), sig);
        assertFalse(ok);
    }

    /// Bits 24..31 of the parameter word are read by neither: such a word acts as D6 in both
    function testFuzz_unreadParamBits(uint8 bits) public view {
        (bytes memory sig, bytes32 expected) = _signed(3, keccak256("m"), 2, keccak256("p"));
        (bool ok, bytes32 root) = _both(D6 | (uint256(bits) << 24), SEED, 3, keccak256("m"), sig);
        assertTrue(ok);
        assertEq(root, expected);
    }

    /// Any other parameter word reverts in WotsVerifierD6
    function testFuzz_otherParamsRevert(uint256 params) public view {
        vm.assume(params & ~uint256(0xff000000) != D6);
        (bytes memory sig,) = _signed(3, keccak256("m"), 2, keccak256("p"));
        bytes memory call = abi.encodeCall(IWotsVerifier.computeRoot, (params, SEED, 3, keccak256("m"), sig));
        (bool ok,) = address(d6).staticcall(call);
        assertFalse(ok);
    }

    function test_otherSetsRevert() public view {
        uint256[4] memory others = [
            WotsVerifier.encodeParams(32, 4, 0, 0),
            WotsVerifier.encodeParams(24, 4, 1, 431),
            WotsVerifier.encodeParams(24, 4, 0, 0),
            WotsVerifier.encodeParams(16, 4, 0, 0)
        ];
        (bytes memory sig,) = _signed(3, keccak256("m"), 2, keccak256("p"));
        for (uint256 i; i < others.length; ++i) {
            (bool ok,) = address(d6)
                .staticcall(abi.encodeCall(IWotsVerifier.computeRoot, (others[i], SEED, 3, keccak256("m"), sig)));
            assertFalse(ok);
        }
    }

    /// Calldata that isn't computeRoot, too short, or with value: reverts
    function test_otherCallsRevert() public {
        (bool ok,) = address(d6).call(hex"");
        assertFalse(ok);
        (ok,) = address(d6).call(abi.encodeWithSelector(0x12345678, D6));
        assertFalse(ok);
        (ok,) = address(d6).call(abi.encodeWithSelector(IWotsVerifier.computeRoot.selector, D6, SEED));
        assertFalse(ok);
        (bytes memory sig,) = _signed(3, keccak256("m"), 2, keccak256("p"));
        vm.deal(address(this), 1);
        (ok,) =
            address(d6).call{value: 1}(abi.encodeCall(IWotsVerifier.computeRoot, (D6, SEED, 3, keccak256("m"), sig)));
        assertFalse(ok);
    }

    /// Gas of one call, with its calldata encoded beforehand so the caller's memory doesn't count
    function _gas(address verifier, bytes memory call) internal view returns (uint256 used) {
        uint256 g = gasleft();
        (bool ok,) = verifier.staticcall(call);
        used = g - gasleft();
        assertTrue(ok);
    }

    /// Gas for a real signature at path lengths 3, 20 and 40, both verifiers warm, and for a random dummy signature,
    /// which misses the target sum. Inside the verifier both cost exactly 49,843 + 261 per path level (the traces'
    /// frames; formal/wots-evm, `WotsEvm.succeeds`), so an estimate made with a dummy covers the real one. Measured
    /// from here they can differ by a gas, from this test's own memory.
    function test_gas() public {
        uint256[3] memory heights = [uint256(3), 20, 40];
        bytes32 m = keccak256("gas");
        // warm both accounts
        d6.computeRoot(D6, SEED, 0, m, new bytes(1176));
        shared.computeRoot(D6, SEED, 0, m, new bytes(1176));
        for (uint256 i; i < 3; ++i) {
            (bytes memory sig,) = _signed(1, m, heights[i], keccak256("p"));
            bytes memory dummy = new bytes(sig.length);
            for (uint256 j; j < dummy.length; ++j) {
                dummy[j] = bytes1(uint8(uint256(keccak256(abi.encode(i, j)))));
            }
            bytes memory real = abi.encodeCall(IWotsVerifier.computeRoot, (D6, SEED, 1, m, sig));
            bytes memory fake = abi.encodeCall(IWotsVerifier.computeRoot, (D6, SEED, 1, m, dummy));
            // the round's first call costs about 2,000 more from here (the traces' frames don't show it), so it is
            // made once before the one measured
            _gas(address(d6), real);
            uint256 gD6 = _gas(address(d6), real);
            uint256 gShared = _gas(address(shared), real);
            uint256 gDummy = _gas(address(d6), fake);
            string memory at = string.concat("path ", vm.toString(heights[i]));
            emit log_named_uint(string.concat(at, ", real: WotsVerifierD6"), gD6);
            emit log_named_uint(string.concat(at, ", real: SharedWotsVerifier"), gShared);
            emit log_named_uint(string.concat(at, ", dummy: WotsVerifierD6"), gDummy);
            assertLt(gD6, gShared, "WotsVerifierD6 costs more");
            assertApproxEqAbs(gDummy, gD6, 2, "a dummy and a real signature cost different gas");
        }
    }
}
