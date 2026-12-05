// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {Vm} from "forge-std/Vm.sol";
import {LibClone} from "solady/utils/LibClone.sol";
import {WinterlockOwner} from "../src/safe/WinterlockOwner.sol";
import {WinterlockOwnerFactory} from "../src/safe/WinterlockOwnerFactory.sol";
import {SphincsOwnerAccount} from "../src/vendor/sphincs-minus/SphincsOwnerAccount.sol";
import {SharedWotsVerifier} from "../src/SharedWotsVerifier.sol";
import {WotsVerifier} from "../src/WotsVerifier.sol";
import {ValidatorDeployment} from "./DeployValidator.s.sol";

/// @notice Members' Safe owners (WinterlockOwner v2) at the same address on every chain.
///         - Once per chain, for every parameter set: the stateless verifier (ValidatorDeployment) and the shared WOTS
///           verifier (SharedWotsVerifier), each with CREATE2 through the deterministic deployment proxy and a fixed
///           salt.
///         - Once per chain and parameter set: the WinterlockOwner implementation and its WinterlockOwnerFactory, the
///           same way. The implementation's init code holds the parameter set and both verifiers' deterministic
///           addresses; the factory's holds the implementation's address. The salts name v2: v1's implementation and
///           factory, deployed under the v1 salts, stay where they are and keep working.
///         - Per member: the factory creates the member's owner, a 77-byte proxy of the implementation with the
///           member's stateless key in its code, with CREATE2 and the key as the salt.
///         Nothing chain-specific enters any init code or salt, so a member's owner has the same address on every
///         chain, and so does a Safe whose owners are such contracts, since its address depends on its setup data
///         (owners, threshold, fallback handler) and on Safe's canonical factory and singleton.
///         Key types (D16): each key type of the members' stateless keys has its own verifier, implementation and
///         factory. The implementation's init code names the verifier and the length of its signatures, so the
///         implementations of the two key types sit at different addresses under the same salt.
library SafeOwnerDeployment {
    bytes32 internal constant WOTS_VERIFIER_SALT = keccak256("Winterlock.wots-verifier.v1");
    bytes32 internal constant IMPLEMENTATION_SALT = keccak256("Winterlock.safe-owner.implementation.v2");
    bytes32 internal constant FACTORY_SALT = keccak256("Winterlock.safe-owner.factory.v2");
    /// The verifier of the second key type, leanSphincs-f; the first's is ValidatorDeployment's
    bytes32 internal constant VERIFIER_F_SALT = keccak256("Winterlock.stateless-verifier-f.v1");
    string internal constant VERIFIER_F_ARTIFACT = "LeanSphincs-FAsm.sol:LeanSphincsFAsm";

    /// Key types of the members' stateless keys
    /// winterlock.eth/leanSPHINCS-keccak/b10 (D12, D15)
    uint256 internal constant LEAN_SPHINCS = 0;
    /// winterlock.eth/leanSPHINCS-f-keccak/b13 (D16)
    uint256 internal constant LEAN_SPHINCS_F = 1;
    uint256 internal constant SIG_LEN = 5684;
    uint256 internal constant SIG_LEN_F = 4660;

    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// The leanSphincs-f verifier's creation code, from its build artifact (via-IR, foundry.toml; no constructor
    /// arguments)
    function verifierFInitCode() internal view returns (bytes memory) {
        return VM.getCode(VERIFIER_F_ARTIFACT);
    }

    function predictVerifierF() internal view returns (address) {
        return ValidatorDeployment._create2(VERIFIER_F_SALT, verifierFInitCode());
    }

    /// Deploys the leanSphincs-f verifier unless it exists; returns its address either way
    function deployVerifierF() internal returns (address) {
        return ValidatorDeployment._deploy(VERIFIER_F_SALT, verifierFInitCode());
    }

    /// The stateless verifier of `keyType`
    function predictStatelessVerifier(uint256 keyType) internal view returns (address) {
        return keyType == LEAN_SPHINCS ? ValidatorDeployment.predictVerifier() : predictVerifierF();
    }

    /// The length of a stateless signature of `keyType`
    function statelessSigLen(uint256 keyType) internal pure returns (uint256) {
        require(keyType <= LEAN_SPHINCS_F, "unknown key type");
        return keyType == LEAN_SPHINCS ? SIG_LEN : SIG_LEN_F;
    }

    /// The shared WOTS verifier's creation code (no constructor arguments)
    function wotsVerifierInitCode() internal pure returns (bytes memory) {
        return type(SharedWotsVerifier).creationCode;
    }

    function predictWotsVerifier() internal pure returns (address) {
        return ValidatorDeployment._create2(WOTS_VERIFIER_SALT, wotsVerifierInitCode());
    }

    /// Deploys the shared WOTS verifier unless it exists; returns its address either way
    function deployWotsVerifier() internal returns (address) {
        return ValidatorDeployment._deploy(WOTS_VERIFIER_SALT, wotsVerifierInitCode());
    }

    /// The implementation's init code for `params` and `keyType`: creation code ‖ abi.encode(params, the key type's
    /// verifier, the WOTS verifier, the key type's signature length)
    function implementationInitCode(uint256 params, uint256 keyType) internal view returns (bytes memory) {
        return abi.encodePacked(
            type(WinterlockOwner).creationCode,
            abi.encode(params, predictStatelessVerifier(keyType), predictWotsVerifier(), statelessSigLen(keyType))
        );
    }

    function predictImplementation(uint256 params, uint256 keyType) internal view returns (address) {
        return ValidatorDeployment._create2(IMPLEMENTATION_SALT, implementationInitCode(params, keyType));
    }

    function factoryInitCode(address implementation) internal pure returns (bytes memory) {
        return abi.encodePacked(type(WinterlockOwnerFactory).creationCode, abi.encode(implementation));
    }

    function predictFactory(uint256 params, uint256 keyType) internal view returns (address) {
        return ValidatorDeployment._create2(FACTORY_SALT, factoryInitCode(predictImplementation(params, keyType)));
    }

    /// The owner of the member with stateless key `key` of `keyType` (WinterlockOwnerFactory.predict, without the
    /// factory deployed)
    function predict(uint256 params, bytes32 key, uint256 keyType) internal view returns (address) {
        address implementation = predictImplementation(params, keyType);
        address factory = ValidatorDeployment._create2(FACTORY_SALT, factoryInitCode(implementation));
        return LibClone.predictDeterministicAddress(implementation, abi.encodePacked(key), key, factory);
    }

    /// Once per chain and key type: deploys the key type's stateless verifier, the shared WOTS verifier, the
    /// implementation and the factory, each unless it exists; returns the factory either way
    function deployShared(uint256 params, uint256 keyType) internal returns (WinterlockOwnerFactory) {
        if (keyType == LEAN_SPHINCS) ValidatorDeployment.deployVerifier();
        else deployVerifierF();
        deployWotsVerifier();
        address implementation =
            ValidatorDeployment._deploy(IMPLEMENTATION_SALT, implementationInitCode(params, keyType));
        return WinterlockOwnerFactory(ValidatorDeployment._deploy(FACTORY_SALT, factoryInitCode(implementation)));
    }

    /// Deploys what deployShared deploys, then the member's owner, each unless it exists; returns the owner's address
    function deploy(uint256 params, bytes32 key, uint256 keyType) internal returns (address owner) {
        owner = deployShared(params, keyType).deploy(key);
    }

    // The first key type, leanSphincs, as before the second existed

    function implementationInitCode(uint256 params) internal view returns (bytes memory) {
        return implementationInitCode(params, LEAN_SPHINCS);
    }

    function predictImplementation(uint256 params) internal view returns (address) {
        return predictImplementation(params, LEAN_SPHINCS);
    }

    function predictFactory(uint256 params) internal view returns (address) {
        return predictFactory(params, LEAN_SPHINCS);
    }

    function predict(uint256 params, bytes32 key) internal view returns (address) {
        return predict(params, key, LEAN_SPHINCS);
    }

    function deployShared(uint256 params) internal returns (WinterlockOwnerFactory) {
        return deployShared(params, LEAN_SPHINCS);
    }

    function deploy(uint256 params, bytes32 key) internal returns (address owner) {
        owner = deploy(params, key, LEAN_SPHINCS);
    }
}

/// @notice The standard owner (SphincsOwnerAccount, vendored from SPHINCs-) of a member whose key is of the second key
///         type, leanSphincs-f: one contract per key, holding the key and the leanSphincs-f verifier as immutables,
///         with the frame module zero, so it co-signs for Safes on today's chains and sends nothing. Deployed with
///         CREATE2 through the deterministic deployment proxy under a fixed salt. Its init code holds only the key
///         and the verifier's deterministic address, so a member's standard owner has the same address on every chain.
library StandardOwnerDeployment {
    bytes32 internal constant SALT = keccak256("Winterlock.standard-owner.v1");
    uint256 internal constant HIGH = 0xffffffffffffffffffffffffffffffff00000000000000000000000000000000;

    /// Its init code for `key` (root ‖ P, as WinterlockOwner's KEY): the verifier takes both halves high-aligned,
    /// pkSeed = P ‖ 0^16 and pkRoot = root ‖ 0^16
    function initCode(bytes32 key) internal view returns (bytes memory) {
        return abi.encodePacked(
            type(SphincsOwnerAccount).creationCode,
            abi.encode(key << 128, key & bytes32(HIGH), SafeOwnerDeployment.predictVerifierF(), address(0))
        );
    }

    function predict(bytes32 key) internal view returns (address) {
        return ValidatorDeployment._create2(SALT, initCode(key));
    }

    /// Deploys the leanSphincs-f verifier, then the standard owner of `key`, each unless it exists; returns the
    /// owner's address either way
    function deploy(bytes32 key) internal returns (address) {
        SafeOwnerDeployment.deployVerifierF();
        return ValidatorDeployment._deploy(SALT, initCode(key));
    }
}

/// @notice Deploys the stateless verifier, the shared WOTS verifier, the WinterlockOwner implementation and its factory
///         (once per chain), and a member's owner, each at its deterministic address unless it is there already.
///         WINTERLOCK_KEY: the member's stateless public key (root ‖ P, 32 bytes); without it only the shared contracts
///         are deployed. WINTERLOCK_KEY_TYPE: 0 for leanSphincs (the default), 1 for leanSphincs-f; with 1 and
///         WINTERLOCK_STANDARD_OWNER=true, the member's standard owner too (StandardOwnerDeployment).
///         Parameter set from the environment (default D6): WOTS_N, WOTS_TARGET_SUM, WOTS_LOG_W, WOTS_HASH.
///         DEPLOYER_PRIVATE_KEY pays; anyone may deploy, the addresses are the same.
///
///         Gas on chains with Glamsterdam's state pricing (EIP-8037; Sepolia since 2026-10-06). Forge simulates the
///         transactions locally with the old prices and by default sets each gas limit to about 130% of the simulated
///         gas. EIP-8037 charges new state far more: 1,530 gas per byte of code (old: 200) and 183,600 per new account
///         (old: 32,000). v1's implementation (7,236 bytes) needed 11.4M gas there, where Forge simulated 1.6M, and a
///         member's owner about 0.33M against 0.07M, so the simulated limits run out of gas. On such a chain run
///             forge script script/DeploySafeOwner.s.sol --rpc-url $RPC --broadcast --skip-simulation --slow \
///                 --gas-estimate-multiplier 120
///         Forge then asks the node for each transaction's gas (eth_estimateGas, priced by the chain's own rules)
///         right before sending it, once the transaction before it is mined: the factory's deployment can only be
///         estimated once the implementation exists, and the owner's once the factory does. Each limit is the node's
///         estimate times --gas-estimate-multiplier (default 130%); unused gas is not charged. (Checked on a local
///         anvil: one eth_estimateGas per transaction, each after the previous receipt, limits at 1.3x.)
///         The largest limit is the implementation's. v2's implementation (8,144 bytes) should need about 13.0M: 12.64M
///         of state gas, plus about the 0.36M that v1's estimate had beyond its state gas. That is about 15.6M at
///         120%, within EIP-7825's 16,777,216 cap, but about 16.9M at the default 130%, which is over it; hence the
///         multiplier above, which applies to the node's own estimate. The shared WOTS verifier (2,484 bytes) should
///         need about 4.1M. Both are estimates from v1's Sepolia receipts, not measured.
///         Before broadcasting, the script logs the state gas that EIP-8037 charges for each contract it will deploy
///         (stateGas8037). On a Glamsterdam chain the node's estimate should be that plus 0.1M to 0.2M of execution
///         and calldata (0.33M in all for an owner); on a chain with the old pricing it is far lower.
contract DeploySafeOwner is Script {
    /// EIP-8037: gas per byte of new state, and the state bytes of a new account
    uint256 internal constant COST_PER_STATE_BYTE = 1530;
    uint256 internal constant NEW_ACCOUNT_BYTES = 120;
    /// A member's owner: the 45-byte proxy and the key
    uint256 internal constant OWNER_BYTES = 77;

    function run() external returns (address owner) {
        uint256 params = WotsVerifier.encodeParams(
            vm.envOr("WOTS_N", uint256(24)),
            vm.envOr("WOTS_LOG_W", uint256(4)),
            vm.envOr("WOTS_HASH", uint256(0)),
            vm.envOr("WOTS_TARGET_SUM", uint256(431))
        );
        bytes32 key = vm.envOr("WINTERLOCK_KEY", bytes32(0));
        // 0: leanSphincs, 1: leanSphincs-f (SafeOwnerDeployment's key types)
        uint256 keyType = vm.envOr("WINTERLOCK_KEY_TYPE", uint256(0));
        // with a leanSphincs-f key: also its standard owner (StandardOwnerDeployment)
        bool standard = vm.envOr("WINTERLOCK_STANDARD_OWNER", false);
        require(!standard || keyType == SafeOwnerDeployment.LEAN_SPHINCS_F, "the standard owner takes leanSphincs-f");
        address[4] memory shared = [
            SafeOwnerDeployment.predictStatelessVerifier(keyType),
            SafeOwnerDeployment.predictWotsVerifier(),
            SafeOwnerDeployment.predictImplementation(params, keyType),
            SafeOwnerDeployment.predictFactory(params, keyType)
        ];
        if (key != 0) owner = SafeOwnerDeployment.predict(params, key, keyType);
        address standardOwner = key != 0 && standard ? StandardOwnerDeployment.predict(key) : address(0);

        // runtime sizes, from a deployment in the script's local state only (outside the broadcast, then reverted)
        uint256[4] memory sizes;
        uint256 standardSize;
        uint256 snap = vm.snapshotState();
        SafeOwnerDeployment.deployShared(params, keyType);
        for (uint256 i; i < 4; ++i) {
            sizes[i] = shared[i].code.length;
        }
        if (standardOwner != address(0)) standardSize = StandardOwnerDeployment.deploy(key).code.length;
        vm.revertToState(snap);

        uint256 toDeploy = _plan("stateless verifier", shared[0], sizes[0]);
        toDeploy += _plan("WOTS verifier", shared[1], sizes[1]);
        toDeploy += _plan("implementation", shared[2], sizes[2]);
        toDeploy += _plan("factory", shared[3], sizes[3]);
        if (key != 0) toDeploy += _plan("owner", owner, OWNER_BYTES);
        if (standardOwner != address(0)) toDeploy += _plan("standard owner", standardOwner, standardSize);
        if (toDeploy == 0) return owner;

        vm.startBroadcast(vm.envUint("DEPLOYER_PRIVATE_KEY"));
        SafeOwnerDeployment.deployShared(params, keyType);
        if (key != 0) WinterlockOwnerFactory(shared[3]).deploy(key);
        if (standardOwner != address(0)) StandardOwnerDeployment.deploy(key);
        vm.stopBroadcast();

        for (uint256 i; i < 4; ++i) {
            require(shared[i].code.length == sizes[i], "shared contract not deployed");
        }
        require(key == 0 || owner.code.length == OWNER_BYTES, "owner not deployed");
        require(standardOwner == address(0) || standardOwner.code.length == standardSize, "standard owner not deployed");
    }

    /// Logs `a`, and if it has no code yet, the state gas of its deployment under EIP-8037; returns 1 if it has none
    function _plan(string memory name, address a, uint256 runtimeBytes) internal view returns (uint256) {
        if (a.code.length != 0) {
            console.log(string.concat(name, ": deployed at"), a);
            return 0;
        }
        console.log(string.concat(name, ": to deploy at"), a);
        console.log("  runtime bytes", runtimeBytes, ", stateGas8037", stateGas8037(runtimeBytes));
        return 1;
    }

    /// The state gas EIP-8037 charges for a new account with `codeBytes` bytes of code: (120 + codeBytes) * 1,530.
    /// The old prices were 32,000 for the account and 200 per byte.
    function stateGas8037(uint256 codeBytes) public pure returns (uint256) {
        return (NEW_ACCOUNT_BYTES + codeBytes) * COST_PER_STATE_BYTE;
    }
}
