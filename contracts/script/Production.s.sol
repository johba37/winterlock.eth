// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {Create2Deployment} from "./Create2Deployment.sol";
import {AdminOwnerDeployment as Deployment} from "./DeployAdminOwner.s.sol";
import {AdminOwner} from "../src/safe/AdminOwner.sol";
import {WotsVerifierD6} from "../src/WotsVerifierD6.sol";
import {LeanSphincsFVerifier} from "../src/LeanSphincsFVerifier.sol";

/// Production deployment of the three shared contracts. See docs/production.md.
/// No member keys, per-member proxies or Safes are involved.
contract Production {
    Vm internal constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function _release() internal view returns (string memory) {
        return VM.readFile("production.json");
    }

    function _chain(uint256 expected) internal view {
        require(expected == 1 || expected == 10 || expected == 42161, "unknown production chain");
        require(block.chainid == expected, "wrong chain");
    }

    function _approved(string memory release, uint256 expected) internal view {
        _chain(expected);
        _digest(release, ".erc8499Sha256");
        _digest(release, ".leanSphincsSha256");
        string memory chain = string.concat(".chains.", VM.toString(expected));
        require(VM.parseJsonBool(release, string.concat(chain, ".deploy")), "chain not approved for deployment");
        require(!VM.parseJsonBool(release, string.concat(chain, ".verified")), "chain already released");
    }

    function _digest(string memory release, string memory path) internal pure {
        bytes memory digest = VM.parseJsonBytes(release, path);
        require(digest.length == 32 && bytes32(digest) != 0, string.concat("missing release digest ", path));
    }

    /// Check CREATE2 inputs and the compiler's runtime against the exact bytes used by the proofs.
    /// Preflight permits a missing deployment, but never a different one.
    function _check(
        string memory release,
        string memory name,
        address predicted,
        bytes32 built,
        string memory proof,
        bool required
    ) internal view {
        string memory path = string.concat(".contracts.", name);
        require(
            VM.parseJsonAddress(release, string.concat(path, ".address")) == predicted,
            string.concat(name, " CREATE2 address")
        );
        require(
            VM.parseJsonBytes32(release, string.concat(path, ".runtimeKeccak256")) == built,
            string.concat(name, " build")
        );
        bytes memory proved = VM.parseBytes(string.concat("0x", VM.trim(VM.readFile(proof))));
        require(keccak256(proved) == built, string.concat(name, " proof bytes"));
        if (required || predicted.code.length != 0) {
            require(predicted.codehash == built, string.concat(name, " deployed code"));
        }
    }

    function _checkAll(string memory release, bool required) internal view {
        require(
            Create2Deployment.DEPLOYER.codehash == keccak256(Create2Deployment.DEPLOYER_CODE), "wrong CREATE2 proxy"
        );
        _check(
            release,
            "WotsVerifierD6",
            Deployment.predictWotsVerifierD6(),
            keccak256(type(WotsVerifierD6).runtimeCode),
            "../formal/wots/test/WotsVerifierD6.runtime.hex",
            required
        );
        _check(
            release,
            "LeanSphincsFVerifier",
            Deployment.predictKeyVerifierF(),
            keccak256(type(LeanSphincsFVerifier).runtimeCode),
            "../formal/lsf/LeanSphincsFVerifier.runtime.hex",
            required
        );
        _check(
            release,
            "AdminOwner",
            Deployment.predictCode(),
            keccak256(type(AdminOwner).runtimeCode),
            "../formal/owner-evm/AdminOwner.runtime.hex",
            required
        );
    }

    /// Read-only, including while the release is blocked. No signing account required.
    function preflight(uint256 expected) external view {
        _chain(expected);
        _checkAll(_release(), false);
    }

    /// Run separately after inclusion, against an independent node.
    function verify(uint256 expected) external view {
        _chain(expected);
        _checkAll(_release(), true);
    }

    /// Only this entry point can prepare transactions. Forge broadcasts only with --broadcast.
    function run(uint256 expected) external {
        string memory release = _release();
        _approved(release, expected);
        _checkAll(release, false);
        VM.startBroadcast();
        Deployment.deployWotsVerifierD6();
        Deployment.deployKeyVerifierF();
        Deployment.deployCode();
        VM.stopBroadcast();
        _checkAll(release, true);
    }
}
