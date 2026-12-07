// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ICombinedOwner} from "../src/safe/ICombinedOwner.sol";
import {CombinedOwnerFactory} from "../src/safe/CombinedOwnerFactory.sol";
import {ValidatorDeployment} from "../script/DeployValidator.s.sol";
import {SafeOwnerDeployment} from "../script/DeploySafeOwner.s.sol";
import {CombinedOwnerDeployment} from "../script/DeployCombinedOwner.s.sol";
import {WotsParams, Ops} from "./utils/WotsSigner.sol";

/// The core's combined owner against the contracts: the addresses it pins and computes, and what it signs
/// (test/fixtures/combined-core.json, from core/examples/combined_fixture.rs), checked by the contracts this repository
/// builds, deployed as CombinedOwnerDeployment deploys them: a device certificate and a revocation by the main key, a
/// device's tree certificate, a transaction signature by one of the tree's one-time keys, and an app's message.
contract CombinedCoreTest is Test {
    string internal constant FIXTURE = "test/fixtures/combined-core.json";
    bytes4 internal constant MAGIC = 0x1626ba7e;

    string internal json;
    bytes32 internal key;
    bytes32 internal deviceKey;
    address internal safe;

    function setUp() public {
        if (ValidatorDeployment.DEPLOYER.code.length == 0) {
            vm.etch(ValidatorDeployment.DEPLOYER, ValidatorDeployment.DEPLOYER_CODE);
        }
        json = vm.readFile(FIXTURE);
        assertEq(vm.parseJsonUint(json, ".chain"), block.chainid);
        key = vm.parseJsonBytes32(json, ".key");
        deviceKey = vm.parseJsonBytes32(json, ".deviceKey");
        safe = vm.parseJsonAddress(json, ".safe");
    }

    function _params() internal pure returns (uint256) {
        return Ops.params(WotsParams(24, 431, 4, 0));
    }

    /// The core's pinned verifiers, adapter, implementation and factory, and the owner's address for the key
    function test_addresses() public view {
        assertEq(vm.parseJsonAddress(json, ".verifier"), SafeOwnerDeployment.predictVerifierF());
        assertEq(vm.parseJsonAddress(json, ".wotsVerifier"), CombinedOwnerDeployment.predictWotsVerifierD6());
        assertEq(vm.parseJsonAddress(json, ".adapter"), CombinedOwnerDeployment.predictAdapter());
        assertEq(vm.parseJsonAddress(json, ".implementation"), CombinedOwnerDeployment.predictImplementation(_params()));
        assertEq(vm.parseJsonAddress(json, ".factory"), CombinedOwnerDeployment.predictFactory(_params()));
        assertEq(vm.parseJsonAddress(json, ".owner"), CombinedOwnerDeployment.predict(_params(), key));
    }

    function _owner() internal returns (ICombinedOwner o) {
        CombinedOwnerFactory factory = CombinedOwnerFactory(CombinedOwnerDeployment.deployShared(_params()));
        address adapter = vm.parseJsonAddress(json, ".adapter");
        o = ICombinedOwner(factory.deploy(adapter, key));
        assertEq(address(o), vm.parseJsonAddress(json, ".owner"));
        (address verifier, bytes32 k,,, uint16 generation) = o.mainKey();
        assertEq(verifier, adapter);
        assertEq(k, key);
        assertEq(generation, 0);
    }

    function _certify(ICombinedOwner o) internal {
        address adapter = vm.parseJsonAddress(json, ".adapter");
        o.certifyDevice(1, 1, adapter, deviceKey, vm.parseJsonBytes(json, ".deviceCertificate"));
        (address verifier, bytes32 k, uint16 generation, bool active) = o.devices(1);
        assertEq(verifier, adapter);
        assertEq(k, deviceKey);
        assertEq(generation, 1);
        assertTrue(active);
    }

    /// The main key's device certificate and revocation
    function test_device() public {
        ICombinedOwner o = _owner();
        _certify(o);
        o.revokeDevice(1, 1, vm.parseJsonBytes(json, ".revocation"));
        (,,, bool active) = o.devices(1);
        assertFalse(active);
    }

    /// The device's tree certificate, then a transfer signed by the tree's key for nonce 4, and an app's message
    /// signed by the device's key
    function test_treeAndSignatures() public {
        ICombinedOwner o = _owner();
        _certify(o);
        bytes32 root = vm.parseJsonBytes32(json, ".treeRoot");
        uint8 height = uint8(vm.parseJsonUint(json, ".treeHeight"));
        uint64 start = uint64(vm.parseJsonUint(json, ".treeStart"));
        o.enroll(safe, 1, root, height, start, vm.parseJsonBytes(json, ".treeCertificate"));
        (bytes32 r, uint128 seed, uint8 h, uint64 s, uint16 generation) = o.tree(safe, 1);
        assertEq(r, root);
        assertEq(bytes16(seed), bytes16(vm.parseJsonBytes(json, ".treeSeed")));
        assertEq(h, height);
        assertEq(s, start);
        assertEq(generation, 1);

        bytes32 txHash = vm.parseJsonBytes32(json, ".safeTxHash");
        assertEq(txHash, _safeTxHash(vm.parseJsonAddress(json, ".txTo"), vm.parseJsonUint(json, ".txValue"), 4));
        bytes memory txSig = vm.parseJsonBytes(json, ".txSignature");
        assertEq(o.isValidSignature(txHash, txSig), MAGIC);
        assertTrue(o.isValidSignature(keccak256("another hash"), txSig) != MAGIC);

        bytes memory data = vm.parseJsonBytes(json, ".messageSignature");
        assertEq(data.length, 4715);
        bytes32 smh = vm.parseJsonBytes32(json, ".safeMessageHash");
        assertEq(smh, _safeMessageHash(vm.parseJsonBytes32(json, ".message")));
        assertEq(o.isValidSignature(smh, data), MAGIC);
    }

    function _domain() internal view returns (bytes32) {
        return keccak256(
            abi.encode(keccak256("EIP712Domain(uint256 chainId,address verifyingContract)"), block.chainid, safe)
        );
    }

    function _safeTxHash(address to, uint256 value, uint256 nonce) internal view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256(
                    "SafeTx(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 nonce)"
                ),
                to,
                value,
                keccak256(""),
                0,
                0,
                0,
                0,
                address(0),
                address(0),
                nonce
            )
        );
        return keccak256(abi.encodePacked(bytes2(0x1901), _domain(), structHash));
    }

    function _safeMessageHash(bytes32 message) internal view returns (bytes32) {
        bytes32 structHash =
            keccak256(abi.encode(keccak256("SafeMessage(bytes message)"), keccak256(abi.encode(message))));
        return keccak256(abi.encodePacked(bytes2(0x1901), _domain(), structHash));
    }
}
