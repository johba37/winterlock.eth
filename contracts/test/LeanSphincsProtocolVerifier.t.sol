// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console} from "forge-std/Test.sol";
import {LeanSphincsProtocolVerifier} from "../src/protocol/LeanSphincsProtocolVerifier.sol";
import {LeanSphincsProtocol} from "../src/protocol/LeanSphincsProtocol.sol";

/// leanVM's verify vectors for leanSPHINCS (test/fixtures/leansphincs-protocol-verify.json, from leanEthereum/leanVM
/// f26be5b): every case gets leanVM's answer. Three verify, nineteen don't (a bit flipped in each field, a zeroed FORS
/// secret or top sibling, another key, message, PK.seed or PK.root), and four have an input of another length. The
/// verifier returns 1 for the first and reverts on the rest, as an EIP-8141 contract verifier refuses a proof.
contract LeanSphincsProtocolVerifierTest is Test {
    LeanSphincsProtocolVerifier internal verifier;
    string internal json;
    uint256 internal constant CASES = 26;

    function setUp() public {
        verifier = new LeanSphincsProtocolVerifier();
        json = vm.readFile(string.concat(vm.projectRoot(), "/test/fixtures/leansphincs-protocol-verify.json"));
    }

    function _case(uint256 i) internal view returns (string memory name, bytes memory input, uint256 result) {
        string memory at = string.concat(".cases[", vm.toString(i), "]");
        name = vm.parseJsonString(json, string.concat(at, ".name"));
        input = vm.parseJsonBytes(json, string.concat(at, ".input"));
        result = vm.parseJsonUint(json, string.concat(at, ".result"));
    }

    function test_leanVmVectors() public view {
        uint256 valid;
        uint256 invalid;
        uint256 rejected;
        for (uint256 i = 0; i < CASES; i++) {
            (string memory name, bytes memory input, uint256 result) = _case(i);
            (bool ok, bytes memory ret) = address(verifier).staticcall(input);
            if (result == 1) {
                assertTrue(ok, name);
                assertEq(ret.length, 32, name);
                assertEq(abi.decode(ret, (uint256)), 1, name);
                valid++;
            } else {
                assertFalse(ok, name);
                assertEq(ret.length, 0, name);
                result == 0 ? invalid++ : rejected++;
            }
        }
        assertEq(valid, 3);
        assertEq(invalid, 19);
        assertEq(rejected, 4);
        vm.assertEq(
            vm.parseJsonString(json, ".commit"),
            "f26be5b12a353776deca4bd44c5834c9bc773691",
            "the vectors' leanVM commit"
        );
    }

    /// The library: true only for the valid cases, false (not a revert) for the rest.
    function test_library() public view {
        for (uint256 i = 0; i < CASES; i++) {
            (string memory name, bytes memory input, uint256 result) = _case(i);
            if (input.length < 64) continue;
            bytes32 key;
            bytes32 message;
            assembly {
                key := mload(add(input, 32))
                message := mload(add(input, 64))
            }
            bytes memory sig = new bytes(input.length - 64);
            for (uint256 j = 0; j < sig.length; j++) {
                sig[j] = input[64 + j];
            }
            assertEq(this.viaLibrary(key, message, sig), result == 1, name);
        }
    }

    function viaLibrary(bytes32 key, bytes32 message, bytes calldata sig) external view returns (bool) {
        return LeanSphincsProtocol.verify(address(verifier), key, message, sig);
    }

    /// The gas of a verification: the call's execution, without calldata.
    function test_gas() public {
        for (uint256 i = 0; i < CASES; i++) {
            (string memory name, bytes memory input, uint256 result) = _case(i);
            if (result != 1) continue;
            uint256 g = gasleft();
            (bool ok, bytes memory ret) = address(verifier).staticcall(input);
            g -= gasleft();
            assertTrue(ok && abi.decode(ret, (uint256)) == 1, name);
            console.log(name, g);
        }
    }

    /// One of leanVM's verdicts on an input: input `signature` of the fixture, `bit` of it flipped (or none, -1).
    /// Fields in alphabetical order, as vm.parseJson gives an object's.
    struct Verdict {
        int256 bit;
        uint256 result;
        uint256 signature;
    }

    /// Signatures leanVM's `sign` made, as they are and with one bit of the input flipped, each with leanVM's own
    /// `verify` verdict (tools/leansphincs-protocol/signer): the contract gives every case leanVM's. The fixture is
    /// 2 keys x 4 messages x 8 flips; LEANSPHINCS_PROTOCOL_DIFF names a larger one (a file in test/fixtures/).
    function test_leanVmDifferential() public view {
        string memory file = vm.envOr("LEANSPHINCS_PROTOCOL_DIFF", string("leansphincs-protocol-diff.json"));
        string memory diff = vm.readFile(string.concat(vm.projectRoot(), "/test/fixtures/", file));
        assertEq(vm.parseJsonString(diff, ".commit"), "f26be5b12a353776deca4bd44c5834c9bc773691");
        bytes[] memory inputs = vm.parseJsonBytesArray(diff, ".inputs");
        Verdict[] memory cases = abi.decode(vm.parseJson(diff, ".cases"), (Verdict[]));
        uint256 valid;
        for (uint256 i = 0; i < cases.length; i++) {
            bytes memory input = inputs[cases[i].signature];
            assertEq(input.length, 7804);
            uint256 bit = uint256(cases[i].bit);
            if (cases[i].bit >= 0) input[bit / 8] ^= bytes1(uint8(0x80 >> (bit % 8)));
            (bool ok, bytes memory ret) = address(verifier).staticcall(input);
            if (cases[i].bit >= 0) input[bit / 8] ^= bytes1(uint8(0x80 >> (bit % 8)));
            // success with the word 1 exactly when leanVM's verify says true, a revert otherwise
            assertEq(ok, cases[i].result == 1, string.concat("case ", vm.toString(i)));
            if (ok) {
                assertEq(ret, abi.encode(uint256(1)));
                valid++;
            }
        }
        assertEq(valid, inputs.length, "every unflipped signature verifies");
        console.log("cases", cases.length, "signatures", inputs.length);
    }

    /// EIP-8141's pure context, in which a proof frame calls a contract verifier: the runtime code (push data skipped,
    /// the compiler's CBOR trailer cut off) holds none of the instructions that halt there, nor any that write state
    /// or log. CALLVALUE, which Solidity's non-payable check reads, stays available.
    function test_pureContext() public view {
        bytes memory code = address(verifier).code;
        uint256 end = code.length - 2 - (uint256(uint8(code[code.length - 2])) << 8 | uint8(code[code.length - 1]));
        for (uint256 i = 0; i < end; i++) {
            uint8 op = uint8(code[i]);
            bool banned = (op >= 0x30 && op <= 0x33) || (op >= 0x3a && op <= 0x3c) || op == 0x3f
                || (op >= 0x40 && op <= 0x4b) || op == 0x54 || op == 0x55 || op == 0x5c || op == 0x5d
                || (op >= 0xa0 && op <= 0xa4) || op == 0xaa || (op >= 0xb0 && op <= 0xb4) || op == 0xf0 || op == 0xf1
                || op == 0xf2 || op == 0xf4 || op == 0xf5 || op == 0xfa || op == 0xff;
            assertFalse(banned, string.concat("opcode ", vm.toString(op), " at ", vm.toString(i)));
            // PUSH1 to PUSH32: skip the data
            if (op >= 0x60 && op <= 0x7f) i += op - 0x5f;
        }
    }

    /// A value sent along is refused, since the fallback isn't payable.
    function test_noValue() public {
        (, bytes memory input,) = _case(0);
        vm.deal(address(this), 1 ether);
        (bool ok,) = address(verifier).call{value: 1}(input);
        assertFalse(ok);
    }
}
