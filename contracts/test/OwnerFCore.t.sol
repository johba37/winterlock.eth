// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {WinterlockOwner} from "../src/safe/WinterlockOwner.sol";
import {SphincsOwnerAccount} from "../src/vendor/sphincs-minus/SphincsOwnerAccount.sol";
import {ValidatorDeployment} from "../script/DeployValidator.s.sol";
import {SafeOwnerDeployment, StandardOwnerDeployment} from "../script/DeploySafeOwner.s.sol";
import {WotsParams, Ops} from "./utils/WotsSigner.sol";

/// The core's leanSphincs-f owners against the contracts (D16): the addresses it pins and computes, and the signatures
/// it makes (test/fixtures/owner-f-core.json, from core/examples/owner_f_fixture.rs), checked by the contracts this
/// repository builds, deployed as SafeOwnerDeployment and StandardOwnerDeployment deploy them.
contract OwnerFCoreTest is Test {
    string internal constant FIXTURE = "test/fixtures/owner-f-core.json";
    bytes4 internal constant MAGIC = 0x1626ba7e;

    string internal json;
    bytes32 internal key;

    function setUp() public {
        if (ValidatorDeployment.DEPLOYER.code.length == 0) {
            vm.etch(ValidatorDeployment.DEPLOYER, ValidatorDeployment.DEPLOYER_CODE);
        }
        json = vm.readFile(FIXTURE);
        assertEq(vm.parseJsonUint(json, ".chain"), block.chainid);
        key = vm.parseJsonBytes32(json, ".key");
    }

    function _params() internal pure returns (uint256) {
        return Ops.params(WotsParams(24, 431, 4, 0));
    }

    /// The core's pinned verifier, implementation and factory of leanSphincs-f, and its owner and standard owner
    /// addresses for the key, are the deployment scripts' own
    function test_addresses() public view {
        uint256 f = SafeOwnerDeployment.LEAN_SPHINCS_F;
        assertEq(vm.parseJsonAddress(json, ".verifier"), SafeOwnerDeployment.predictVerifierF());
        assertEq(vm.parseJsonAddress(json, ".implementation"), SafeOwnerDeployment.predictImplementation(_params(), f));
        assertEq(vm.parseJsonAddress(json, ".factory"), SafeOwnerDeployment.predictFactory(_params(), f));
        assertEq(vm.parseJsonAddress(json, ".owner"), SafeOwnerDeployment.predict(_params(), key, f));
        assertEq(vm.parseJsonAddress(json, ".standardOwner"), StandardOwnerDeployment.predict(key));
    }

    /// The owner takes the core's SafeMessage signature and its device certificate
    function test_winterlockOwner() public {
        WinterlockOwner o =
            WinterlockOwner(SafeOwnerDeployment.deploy(_params(), key, SafeOwnerDeployment.LEAN_SPHINCS_F));
        assertEq(address(o), vm.parseJsonAddress(json, ".owner"));
        bytes memory data = vm.parseJsonBytes(json, ".messageSignature");
        assertEq(data.length, 4714);
        bytes32 smh = vm.parseJsonBytes32(json, ".safeMessageHash");
        assertEq(smh, _safeMessageHash(vm.parseJsonAddress(json, ".safe"), vm.parseJsonBytes32(json, ".message")));
        assertEq(o.isValidSignature(smh, data), MAGIC);
        bytes32 deviceKey = vm.parseJsonBytes32(json, ".deviceKey");
        o.certifyDevice(1, 1, deviceKey, vm.parseJsonBytes(json, ".deviceCertificate"));
        (bytes32 k, uint16 generation, bool active) = o.devices(1);
        assertEq(k, deviceKey);
        assertEq(generation, 1);
        assertTrue(active);
    }

    /// The standard owner takes the core's signature of the SafeMessage hash as is
    function test_standardOwner() public {
        SphincsOwnerAccount s = SphincsOwnerAccount(payable(StandardOwnerDeployment.deploy(key)));
        assertEq(address(s), vm.parseJsonAddress(json, ".standardOwner"));
        bytes32 smh = vm.parseJsonBytes32(json, ".safeMessageHash");
        assertEq(s.isValidSignature(smh, vm.parseJsonBytes(json, ".standardSignature")), MAGIC);
    }

    function _safeMessageHash(address safe, bytes32 message) internal view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(keccak256("EIP712Domain(uint256 chainId,address verifyingContract)"), block.chainid, safe)
        );
        bytes32 structHash =
            keccak256(abi.encode(keccak256("SafeMessage(bytes message)"), keccak256(abi.encode(message))));
        return keccak256(abi.encodePacked(bytes2(0x1901), domain, structHash));
    }
}
