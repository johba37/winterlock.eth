// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IStatelessVerifier} from "../src/interfaces/IStatelessVerifier.sol";
import {StatelessKey, StatelessSigner} from "./utils/StatelessSigner.sol";
import {StatelessSignerF} from "./utils/StatelessSignerF.sol";

/// The leanSphincs-f test signer (test/utils/StatelessSignerF.sol), which the owner tests use for the second key type
/// (D16): against upstream's known answers, against the core's own signatures, and against the vendored verifier.
contract StatelessSignerFTest is Test {
    IStatelessVerifier internal verifierF;

    /// Known answers from SPHINCs- at 61b63f1, copied unchanged (test/StatelessVerifierF.t.sol)
    string internal constant FIXTURE = "test/fixtures/leansphincs-f-keccak-kat.json";
    /// Signatures the core made (core/examples/f_fixture.rs), all at the key type's b = 13
    string internal constant FIXTURE_CORE = "test/fixtures/leansphincs-f-core.json";

    struct Vector {
        bytes32 seed;
        uint256 b;
        bytes32 pkSeed;
        bytes32 pkRoot;
        bytes32 message;
        bytes sig;
    }

    function setUp() public {
        verifierF = IStatelessVerifier(deployCode("LeanSphincs-FAsm.sol:LeanSphincsFAsm"));
    }

    function _key(uint256 i, string memory field) internal pure returns (string memory) {
        return string.concat(".vectors[", vm.toString(i), "].", field);
    }

    function _vectors(string memory path) internal view returns (Vector[] memory vs) {
        string memory json = vm.readFile(path);
        uint256 n;
        while (vm.keyExistsJson(json, string.concat(".vectors[", vm.toString(n), "]"))) ++n;
        vs = new Vector[](n);
        for (uint256 i; i < n; ++i) {
            vs[i].seed = vm.parseJsonBytes32(json, _key(i, "seed"));
            vs[i].b = vm.parseJsonUint(json, _key(i, "b"));
            vs[i].pkSeed = vm.parseJsonBytes32(json, _key(i, "pkSeed"));
            vs[i].pkRoot = vm.parseJsonBytes32(json, _key(i, "pkRoot"));
            vs[i].message = vm.parseJsonBytes32(json, _key(i, "message"));
            vs[i].sig = vm.parseJsonBytes(json, _key(i, "sig"));
        }
    }

    function _split(bytes32 publicKey) internal pure returns (bytes32 pkSeed, bytes32 pkRoot) {
        pkSeed = publicKey << 128;
        pkRoot = publicKey & bytes32(StatelessSigner.HIGH);
    }

    function _check(Vector memory v) internal pure {
        StatelessKey memory k = StatelessSigner.keygen(v.seed, v.b);
        (bytes32 pkSeed, bytes32 pkRoot) = _split(StatelessSigner.publicKey(k));
        assertEq(pkSeed, v.pkSeed, "P");
        assertEq(pkRoot, v.pkRoot, "root");
        assertEq(keccak256(StatelessSignerF.sign(k, v.message)), keccak256(v.sig), "signature");
    }

    /// The signer reproduces upstream's b = 10 and b = 12 known answers byte for byte: key and signature. (The b = 6
    /// vectors would grind 2^20 randomizers each.)
    function test_reproducesKnownAnswers() public view {
        Vector[] memory vs = _vectors(FIXTURE);
        assertEq(vs.length, 6);
        uint256 checked;
        for (uint256 i; i < vs.length; ++i) {
            if (vs[i].b < 10) continue;
            _check(vs[i]);
            ++checked;
        }
        assertEq(checked, 4);
    }

    /// It also reproduces a signature the core made at the key type's b = 13 (the third of the core's fixture, from
    /// a seed none of upstream's vectors uses)
    function test_reproducesCoreSignature() public view {
        Vector[] memory vs = _vectors(FIXTURE_CORE);
        assertEq(vs[2].b, 13);
        _check(vs[2]);
    }

    function test_testKeySignsAndVerifies() public view {
        StatelessKey memory k = StatelessSignerF.testKey("alice");
        (bytes32 pkSeed, bytes32 pkRoot) = _split(StatelessSigner.publicKey(k));
        bytes32 m = keccak256("a SafeMessage digest");
        bytes memory sig = StatelessSignerF.sign(k, m);
        assertEq(sig.length, 4660);
        assertTrue(verifierF.verify(pkSeed, pkRoot, m, sig));
        assertFalse(verifierF.verify(pkSeed, pkRoot, keccak256("another"), sig));
        (bytes32 otherSeed, bytes32 otherRoot) = _split(StatelessSigner.publicKey(StatelessSignerF.testKey("bob")));
        assertFalse(verifierF.verify(otherSeed, otherRoot, m, sig), "another key");
        // a label gives different seeds to the schemes' test keys
        assertTrue(StatelessSigner.publicKey(k) != StatelessSigner.publicKey(StatelessSigner.testKey("alice")));
    }
}
