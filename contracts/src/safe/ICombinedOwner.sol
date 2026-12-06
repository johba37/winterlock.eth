// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IWotsVerifier} from "../interfaces/IWotsVerifier.sol";

/// @title ICombinedOwner
/// @notice CombinedOwner's functions, events and errors (src/safe/CombinedOwner.sol, which documents them).
/// @dev CombinedOwner is compiled with settings of its own (foundry.toml), and solc compiles a file with everything it
///      imports, so the factory and the tests import this interface rather than the contract.
interface ICombinedOwner {
    event Updated(uint64 indexed updates, address verifier, bytes32 key, address checker, bool reset);
    event DeviceCertified(uint8 indexed device, uint16 generation, address verifier, bytes32 key);
    event DeviceRevoked(uint8 indexed device, uint16 generation);
    event Enrolled(
        address indexed safe, uint8 indexed device, uint16 generation, bytes32 root, uint8 height, uint64 start
    );

    error InvalidConfig();
    error InvalidUpdate();
    error InvalidCertificate();
    error InvalidRevocation();

    function SLOTS() external view returns (uint256);
    function MAX_HEIGHT() external view returns (uint256);
    function MAX_START() external view returns (uint256);
    function MAX_DEVICE() external view returns (uint256);
    function UPDATE_DOMAIN() external view returns (bytes32);
    function DEVICE_DOMAIN() external view returns (bytes32);
    function REVOCATION_DOMAIN() external view returns (bytes32);
    function CERTIFICATE_DOMAIN() external view returns (bytes32);
    function MESSAGE_DOMAIN() external view returns (bytes32);
    function TREE_SEED_DOMAIN() external view returns (bytes32);
    function PARAMS() external view returns (uint256);
    function N() external view returns (uint256);
    function WOTS_VERIFIER() external view returns (IWotsVerifier);
    function IMPLEMENTATION() external view returns (address);

    function mainKey()
        external
        view
        returns (address verifier, bytes32 key, address checker, uint64 updates, uint16 generation);
    function devices(uint8 device) external view returns (address verifier, bytes32 key, uint16 generation, bool active);
    function tree(address safe, uint8 device)
        external
        view
        returns (bytes32 root, uint128 seed, uint8 height, uint64 start, uint16 generation);
    function treeSeed(address safe, uint8 device, uint16 generation, uint64 start) external view returns (uint128);

    function updateDigest(uint64 updates, address verifier, bytes32 key, address checker, bool reset)
        external
        view
        returns (bytes32);
    function deviceDigest(uint16 mainGeneration, uint8 device, uint16 generation, address verifier, bytes32 key)
        external
        view
        returns (bytes32);
    function revocationDigest(uint16 mainGeneration, uint8 device, uint16 generation) external view returns (bytes32);
    function certificateDigest(address safe, uint8 device, uint16 generation, bytes32 root, uint8 height, uint64 start)
        external
        view
        returns (bytes32);
    function messageDigest(address safe, uint8 device, uint16 generation, bytes32 safeMessageHash)
        external
        view
        returns (bytes32);

    function update(
        address verifier,
        bytes32 key,
        address checker,
        bool reset,
        bytes calldata signature,
        bytes calldata newSignature
    ) external;
    function certifyDevice(uint8 device, uint16 generation, address verifier, bytes32 key, bytes calldata signature)
        external;
    function revokeDevice(uint8 device, uint16 generation, bytes calldata signature) external;
    function enroll(address safe, uint8 device, bytes32 root, uint8 height, uint64 start, bytes calldata signature)
        external;

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4);
    function isValidSignature(bytes calldata data, bytes calldata signature) external view returns (bytes4);
}
