// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console} from "forge-std/Test.sol";
import {IStatelessVerifier} from "../src/interfaces/IStatelessVerifier.sol";

/// Measures a verifier inside a contract frame, as an owner calls it.
contract VerifierCallerF {
    function verifyGas(IStatelessVerifier v, bytes32 pkSeed, bytes32 pkRoot, bytes32 message, bytes calldata sig)
        external
        view
        returns (bool ok, uint256 gasUsed)
    {
        gasUsed = gasleft();
        ok = v.verify(pkSeed, pkRoot, message, sig);
        gasUsed -= gasleft();
    }
}

/// leanSphincs-f, the second stateless key type (docs/decisions.md, "2026-12-04: leanSphincs-f, a second stateless
/// key type"): its verifier, vendored from SPHINCs- (src/vendor/sphincs-minus/LeanSphincs-FAsm.sol), against the
/// upstream known answers and against signatures that the Rust core made (core/src/leansphincs_f.rs).
contract StatelessVerifierFTest is Test {
    IStatelessVerifier internal verifierF; // leanSphincs-f, via-IR (foundry.toml)
    IStatelessVerifier internal verifier; // leanSphincs, the first key type, via-IR

    uint256 internal constant SIG_BYTES = 4660;

    /// Known answers from SPHINCs- at 61b63f1 (test/fixtures/leansphincs-f-keccak-kat.json, copied unchanged):
    /// signatures of the Rust signer `lsfk`, confirmed there by an independent Python signer
    string internal constant FIXTURE_KAT = "test/fixtures/leansphincs-f-keccak-kat.json";
    /// Signatures of the Rust core at b = 13, on inputs that are in no `lsfk` vector (core/examples/f_fixture.rs)
    string internal constant FIXTURE_CORE = "test/fixtures/leansphincs-f-core.json";
    string internal constant FIXTURE_FIRST = "test/fixtures/leansphincs-keccak-kat.json";

    function setUp() public {
        verifierF = IStatelessVerifier(deployCode("LeanSphincs-FAsm.sol:LeanSphincsFAsm"));
        verifier = IStatelessVerifier(deployCode("LeanSphincsAsm.sol:LeanSphincsAsm"));
    }

    struct Vector {
        uint256 b;
        bytes32 pkSeed;
        bytes32 pkRoot;
        bytes32 message;
        bytes sig;
    }

    function _key(uint256 i, string memory field) internal pure returns (string memory) {
        return string.concat(".vectors[", vm.toString(i), "].", field);
    }

    function _vectors(string memory path, uint256 expected) internal view returns (Vector[] memory vs) {
        string memory json = vm.readFile(path);
        uint256 n;
        while (vm.keyExistsJson(json, string.concat(".vectors[", vm.toString(n), "]"))) ++n;
        assertEq(n, expected);
        vs = new Vector[](n);
        for (uint256 i; i < n; ++i) {
            vs[i].b = vm.parseJsonUint(json, _key(i, "b"));
            vs[i].pkSeed = vm.parseJsonBytes32(json, _key(i, "pkSeed"));
            vs[i].pkRoot = vm.parseJsonBytes32(json, _key(i, "pkRoot"));
            vs[i].message = vm.parseJsonBytes32(json, _key(i, "message"));
            vs[i].sig = vm.parseJsonBytes(json, _key(i, "sig"));
        }
    }

    function _accepts(Vector memory v) internal view {
        assertEq(v.sig.length, SIG_BYTES);
        assertTrue(verifierF.verify(v.pkSeed, v.pkRoot, v.message, v.sig), "the signature");
        assertFalse(verifierF.verify(v.pkSeed, v.pkRoot, ~v.message, v.sig), "another message");
        assertFalse(verifierF.verify(v.pkSeed, v.pkRoot ^ bytes32(uint256(1) << 255), v.message, v.sig), "another root");
        assertFalse(verifierF.verify(v.pkSeed ^ bytes32(uint256(1) << 128), v.pkRoot, v.message, v.sig), "another P");
    }

    // --- the vendored verifier ---

    function test_upstreamKnownAnswersVerify() public view {
        Vector[] memory vs = _vectors(FIXTURE_KAT, 6);
        for (uint256 i; i < vs.length; ++i) {
            _accepts(vs[i]);
        }
    }

    /// What the core signs, the verifier accepts: four signatures of three keys of the key type
    /// winterlock.eth/leanSPHINCS-f-keccak/b13, the first two under the key of ERC-8499's first test phrase.
    function test_coreSignaturesVerify() public view {
        Vector[] memory vs = _vectors(FIXTURE_CORE, 4);
        for (uint256 i; i < vs.length; ++i) {
            assertEq(vs[i].b, 13);
            _accepts(vs[i]);
        }
        assertEq(vs[0].pkSeed, vs[1].pkSeed);
        assertEq(vs[0].pkRoot, vs[1].pkRoot);
        assertTrue(vs[0].pkSeed != vs[2].pkSeed && vs[2].pkSeed != vs[3].pkSeed);
        // one key's signature under another key
        assertFalse(verifierF.verify(vs[2].pkSeed, vs[2].pkRoot, vs[0].message, vs[0].sig), "another key");
    }

    /// A changed signature is refused, wherever the change is: one bit in every part (the randomizer, a FORS secret
    /// and a FORS path node, the WOTS+C counter, a chain value, the path) and a spread over the whole signature.
    function test_changedSignaturesAreRefused() public view {
        Vector memory v = _vectors(FIXTURE_CORE, 4)[0];
        uint16[10] memory parts = [uint16(0), 15, 16, 40, 3215, 3216, 3219, 3220, 4244, 4659];
        for (uint256 i; i < parts.length; ++i) {
            _refusesFlip(v, parts[i]);
        }
        for (uint256 at = 97; at < SIG_BYTES; at += 233) {
            _refusesFlip(v, at);
        }
    }

    function _refusesFlip(Vector memory v, uint256 at) internal view {
        bytes memory changed = bytes.concat(v.sig);
        changed[at] ^= 0x01;
        assertFalse(verifierF.verify(v.pkSeed, v.pkRoot, v.message, changed), vm.toString(at));
    }

    /// A signature of another length and a key word with low bits set revert, as the interface says.
    function test_wrongLengthAndNonCanonicalKeyRevert() public {
        Vector memory v = _vectors(FIXTURE_CORE, 4)[0];
        bytes memory short = new bytes(SIG_BYTES - 1);
        vm.expectRevert(bytes("Invalid sig length"));
        verifierF.verify(v.pkSeed, v.pkRoot, v.message, short);
        vm.expectRevert(bytes("Invalid sig length"));
        verifierF.verify(v.pkSeed, v.pkRoot, v.message, bytes.concat(v.sig, hex"00"));
        vm.expectRevert();
        verifierF.verify(v.pkSeed | bytes32(uint256(1)), v.pkRoot, v.message, v.sig);
        vm.expectRevert();
        verifierF.verify(v.pkSeed, v.pkRoot | bytes32(uint256(1)), v.message, v.sig);
    }

    /// The two key types don't accept each other's signatures: each verifier checks its own length first.
    function test_keyTypesDontMix() public {
        Vector memory f = _vectors(FIXTURE_CORE, 4)[0];
        Vector memory l = _vectors(FIXTURE_FIRST, 6)[0];
        assertEq(l.sig.length, 5684);
        vm.expectRevert(bytes("Invalid sig length"));
        verifier.verify(f.pkSeed, f.pkRoot, f.message, f.sig);
        vm.expectRevert(bytes("Invalid sig length"));
        verifierF.verify(l.pkSeed, l.pkRoot, l.message, l.sig);
    }

    // --- size and gas ---

    /// Verification gas over the core's signatures and the known answers: in the verifier's own frame, and from a
    /// calling contract (warm verifier; the CALL and the ABI encoding of the signature included). Both verifiers
    /// are compiled with via-IR at this repository's settings (solc 0.8.28, 1,000,000 optimizer runs); upstream
    /// measures leanSphincs-f at 43,479 to 44,546 with solc 0.8.33 and 200 runs.
    function test_gas_verify() public {
        VerifierCallerF caller = new VerifierCallerF();
        (uint256 fMin, uint256 fMax, uint256 fCaller) = _gas(verifierF, _vectors(FIXTURE_CORE, 4), caller);
        (uint256 kMin, uint256 kMax, uint256 kCaller) = _gas(verifierF, _vectors(FIXTURE_KAT, 6), caller);
        if (kMin < fMin) fMin = kMin;
        if (kMax > fMax) fMax = kMax;
        if (kCaller > fCaller) fCaller = kCaller;
        (uint256 lMin, uint256 lMax, uint256 lCaller) = _gas(verifier, _vectors(FIXTURE_FIRST, 6), caller);
        console.log("leanSphincs-f: signature bytes 4660, own frame min", fMin, "max", fMax);
        console.log("leanSphincs-f: from a contract (warm), max", fCaller);
        console.log("leanSphincs:   signature bytes 5684, own frame min", lMin, "max", lMax);
        console.log("leanSphincs:   from a contract (warm), max", lCaller);
        console.log("leanSphincs-f: runtime code bytes", address(verifierF).code.length);
        assertLt(fMax, lMin, "leanSphincs-f verifies for less");
        assertLe(fMax, 46_000);
    }

    function _gas(IStatelessVerifier v, Vector[] memory vs, VerifierCallerF caller)
        internal
        view
        returns (uint256 frameMin, uint256 frameMax, uint256 callerMax)
    {
        frameMin = type(uint256).max;
        for (uint256 i; i < vs.length; ++i) {
            Vector memory x = vs[i];
            assertTrue(v.verify(x.pkSeed, x.pkRoot, x.message, x.sig));
            uint256 frame = vm.lastCallGas().gasTotalUsed;
            if (frame < frameMin) frameMin = frame;
            if (frame > frameMax) frameMax = frame;
            (bool ok, uint256 g) = caller.verifyGas(v, x.pkSeed, x.pkRoot, x.message, x.sig);
            assertTrue(ok);
            if (g > callerMax) callerMax = g;
        }
    }
}
