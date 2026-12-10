// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console} from "forge-std/Test.sol";
import {IStatelessVerifier} from "../src/interfaces/IStatelessVerifier.sol";
import {StatelessVerifierAdapter} from "../src/protocol/StatelessVerifierAdapter.sol";
import {LeanSphincsFVerifier} from "../src/LeanSphincsFVerifier.sol";

/// LeanSphincsFVerifier against StatelessVerifierAdapter in front of LeanSphincsFAsm, both called as the owner calls a
/// key's verifier (AdminOwner): key | message | signature, valid only for a successful call returning the word 1.
contract LeanSphincsFVerifierTest is Test {
    address internal ours;
    address internal theirs;

    uint256 internal constant SIG_BYTES = 4660;
    string internal constant FIXTURE_KAT = "test/fixtures/leansphincs-f-keccak-kat.json";
    string internal constant FIXTURE_CORE = "test/fixtures/leansphincs-f-core.json";

    struct Vector {
        bytes32 key;
        bytes32 message;
        bytes sig;
    }

    Vector[] internal vectors;

    function setUp() public {
        IStatelessVerifier fasm = IStatelessVerifier(deployCode("LeanSphincs-FAsm.sol:LeanSphincsFAsm"));
        theirs = address(new StatelessVerifierAdapter(fasm));
        ours = address(new LeanSphincsFVerifier());
        _load(FIXTURE_KAT, 6);
        _load(FIXTURE_CORE, 4);
    }

    function _load(string memory path, uint256 expected) internal {
        string memory json = vm.readFile(path);
        uint256 n;
        while (vm.keyExistsJson(json, string.concat(".vectors[", vm.toString(n), "]"))) {
            string memory at = string.concat(".vectors[", vm.toString(n), "].");
            bytes32 pkSeed = vm.parseJsonBytes32(json, string.concat(at, "pkSeed"));
            bytes32 pkRoot = vm.parseJsonBytes32(json, string.concat(at, "pkRoot"));
            // key = root ‖ P
            vectors.push(
                Vector({
                    key: pkRoot | bytes32(uint256(pkSeed) >> 128),
                    message: vm.parseJsonBytes32(json, string.concat(at, "message")),
                    sig: vm.parseJsonBytes(json, string.concat(at, "sig"))
                })
            );
            ++n;
        }
        assertEq(n, expected);
    }

    /// The owner's reading of a call (AdminOwner: a successful call returning the word 1)
    function _valid(address verifier, bytes memory data) internal view returns (bool valid, uint256 gasUsed) {
        uint256 g = gasleft();
        (bool ok, bytes memory ret) = verifier.staticcall(data);
        gasUsed = g - gasleft();
        valid = ok && ret.length == 32 && abi.decode(ret, (uint256)) == 1;
    }

    function _same(bytes memory data) internal view returns (bool valid) {
        (bool a,) = _valid(ours, data);
        (bool b,) = _valid(theirs, data);
        assertEq(a, b, "the two verifiers disagree");
        return a;
    }

    function _data(Vector memory v) internal pure returns (bytes memory) {
        return abi.encodePacked(v.key, v.message, v.sig);
    }

    function test_validSignaturesVerify() public view {
        for (uint256 i; i < vectors.length; ++i) {
            assertEq(vectors[i].sig.length, SIG_BYTES);
            assertTrue(_same(_data(vectors[i])), "a valid signature");
        }
    }

    function test_otherMessageRootOrPFails() public view {
        for (uint256 i; i < vectors.length; ++i) {
            Vector memory v = vectors[i];
            assertFalse(_same(abi.encodePacked(v.key, ~v.message, v.sig)), "another message");
            assertFalse(_same(abi.encodePacked(v.key ^ bytes32(uint256(1) << 255), v.message, v.sig)), "another root");
            assertFalse(_same(abi.encodePacked(v.key ^ bytes32(uint256(1)), v.message, v.sig)), "another P");
        }
    }

    /// Any one byte of key, message or signature changed: both reject, or both accept
    function testFuzz_oneByteChanged(uint256 which, uint256 at, uint8 delta) public view {
        vm.assume(delta != 0);
        bytes memory data = _data(vectors[which % vectors.length]);
        at = at % data.length;
        data[at] = bytes1(uint8(data[at]) ^ delta);
        _same(data);
    }

    /// The 4-byte counter changed: mostly another digit sum, so the check at the end is reached with sum != 122
    function testFuzz_counterChanged(uint256 which, uint32 counter) public view {
        bytes memory data = _data(vectors[which % vectors.length]);
        for (uint256 j; j < 4; ++j) {
            data[3280 + j] = bytes1(uint8(counter >> (8 * j)));
        }
        _same(data);
    }

    /// Random words in place of a whole region: a FORS tree, chain values or path nodes
    function testFuzz_regionReplaced(uint256 which, uint256 start, bytes32 seed) public view {
        bytes memory data = _data(vectors[which % vectors.length]);
        start = 64 + (start % (SIG_BYTES - 160));
        for (uint256 j; j < 160; ++j) {
            data[start + j] = keccak256(abi.encode(seed, j))[0];
        }
        _same(data);
    }

    function testFuzz_otherLengths(uint256 which, uint256 len) public view {
        bytes memory full = _data(vectors[which % vectors.length]);
        len = len % (full.length + 200);
        vm.assume(len != full.length);
        bytes memory data = new bytes(len);
        for (uint256 j; j < len; ++j) {
            data[j] = j < full.length ? full[j] : bytes1(uint8(j));
        }
        assertFalse(_same(data), "another length");
    }

    /// The cases of formal/lsf/gen (key | message | signature, then the Rust core's verdict), when generated into
    /// test/fixtures/lsf-cases.txt: both verifiers give the core's verdict on every one. Read a line at a time, so the
    /// file's size doesn't matter. Skipped without the file, unless LSF_CASES_REQUIRED is set: CI generates the file
    /// and sets it, so there a missing file fails.
    function test_rustCoreCases() public {
        string memory path = "test/fixtures/lsf-cases.txt";
        if (!vm.exists(path)) {
            assertFalse(vm.envOr("LSF_CASES_REQUIRED", false), "test/fixtures/lsf-cases.txt is missing");
            return;
        }
        uint256 n;
        for (string memory line = vm.readLine(path); bytes(line).length != 0; line = vm.readLine(path)) {
            string[] memory parts = vm.split(line, " ");
            bool want = keccak256(bytes(parts[1])) == keccak256("1");
            assertEq(_same(vm.parseBytes(parts[0])), want, "the Rust core's verdict");
            ++n;
        }
        vm.closeFile(path);
        assertGt(n, 0, "no cases");
        console.log("cases", n);
    }

    /// The bytes formal/lsf-evm lifts (formal/lsf/LeanSphincsFVerifier.runtime.hex, the SHA-256 in its scripts/lift.sh)
    /// are the bytes this contract compiles to. A change to the contract fails here until the hex, the certificate and
    /// the proofs are redone.
    function test_runtimeIsTheLiftedBytes() public view {
        assertEq(sha256(ours.code), 0xaaca057ba0a17214f8faea340d36091346f2ab53c902ab5b66ddd767d47e3011);
    }

    /// formal/lsf-evm proves (LsfEvm.succeeds) that a call the specification accepts, given 96,703 gas or more, returns
    /// the word 1 and uses exactly 96,703. Here the EVM agrees: with that much gas every valid signature verifies, and
    /// with one less every call fails.
    function test_exactGasOfTheProof() public view {
        for (uint256 i; i < vectors.length; ++i) {
            bytes memory data = _data(vectors[i]);
            (bool ok, bytes memory ret) = ours.staticcall{gas: 96_703}(data);
            assertTrue(ok && ret.length == 32 && abi.decode(ret, (uint256)) == 1, "verifies with 96,703 gas");
            (ok,) = ours.staticcall{gas: 96_702}(data);
            assertFalse(ok, "fails with 96,702 gas");
        }
    }

    function test_gas() public view {
        for (uint256 i; i < vectors.length; ++i) {
            (bool a, uint256 gOurs) = _valid(ours, _data(vectors[i]));
            (bool b, uint256 gTheirs) = _valid(theirs, _data(vectors[i]));
            assertTrue(a && b);
            console.log("vector", i);
            console.log("  ours, theirs", gOurs, gTheirs);
        }
        console.log("runtime bytes, ours", ours.code.length);
    }
}
