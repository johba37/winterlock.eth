// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console} from "forge-std/Test.sol";
import {IClaimChecker} from "../../src/protocol/IClaimChecker.sol";

/// Owner keys of the protocol key type (leanVM's leanSPHINCS) and their signatures, from
/// test/fixtures/leansphincs-protocol-owner.json, which tools/leansphincs-protocol/owner-fixture.sh writes with leanVM's
/// signer: Forge can't sign with this key type, and has no ffi here.
///
/// A digest binds the owner's address, which follows from addresses that depend only on the order of the deployments
/// in setUp (CREATE from the test contract), not on any code. A test that asks for a signature the fixture lacks logs
/// "SIGN <key>:<digest>" and fails; owner-fixture.sh collects those lines and signs them.
abstract contract ProtocolKeyFixture is Test {
    /// Fields in alphabetical order, as vm.parseJson gives an object's
    struct FixtureSignature {
        bytes32 digest;
        uint256 key;
        bytes signature;
    }

    string internal ownerFixture;

    function _loadFixture() internal {
        ownerFixture = vm.readFile(string.concat(vm.projectRoot(), "/test/fixtures/leansphincs-protocol-owner.json"));
        assertEq(vm.parseJsonString(ownerFixture, ".commit"), "f26be5b12a353776deca4bd44c5834c9bc773691");
    }

    /// The contract verifier of leanVM's leanSPHINCS, from its build: importing it would compile the importer with
    /// its settings (via-IR)
    function _deployVerifier() internal returns (address) {
        return vm.deployCode("LeanSphincsProtocolVerifier.sol:LeanSphincsProtocolVerifier");
    }

    /// Owner key i's public key: PK.seed | PK.root
    function _pk(uint256 i) internal view returns (bytes32) {
        return vm.parseJsonBytes32(ownerFixture, string.concat(".keys[", vm.toString(i), "]"));
    }

    /// Owner key i's signature of `digest` as an owner takes it: [0x01][leanSPHINCS signature]
    function _signed(uint256 key, bytes32 digest) internal view returns (bytes memory) {
        FixtureSignature[] memory sigs = abi.decode(vm.parseJson(ownerFixture, ".signatures"), (FixtureSignature[]));
        for (uint256 i = 0; i < sigs.length; i++) {
            if (sigs[i].key == key && sigs[i].digest == digest) return abi.encodePacked(uint8(1), sigs[i].signature);
        }
        console.log(string.concat("SIGN ", vm.toString(key), ":", vm.toString(digest)));
        revert("a signature the fixture lacks: run tools/leansphincs-protocol/owner-fixture.sh");
    }
}

/// A checker whose answers the test sets, in place of one that asks HASCLAIM after the fork
contract MockClaimChecker is IClaimChecker {
    mapping(bytes32 key => mapping(bytes32 message => bool)) public claims;

    function set(bytes32 key, bytes32 message, bool claimed) external {
        claims[key][message] = claimed;
    }

    function hasClaim(bytes32 key, bytes32 message) external view returns (bool) {
        return claims[key][message];
    }
}

/// A checker that halts, as HASCLAIM might outside a frame transaction: INVALID burns the gas it was given
contract HaltingClaimChecker {
    fallback() external {
        assembly {
            invalid()
        }
    }
}
