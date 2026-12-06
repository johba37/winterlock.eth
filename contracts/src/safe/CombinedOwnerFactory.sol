// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {LibClone} from "solady/utils/LibClone.sol";
import {ICombinedOwner} from "./ICombinedOwner.sol";

/// @title CombinedOwnerFactory
/// @notice Creates CombinedOwners as minimal proxies of one implementation: an ERC-1167 proxy with the first main key's
///         verifier and key appended to its code (Solady LibClone, clone with immutable args: [45-byte proxy]
///         [verifier: 20][key: 32]), created with CREATE2 and the key as the salt. Its address depends only on this
///         factory, the implementation and the first main key, and stays when the main key is replaced.
/// @dev    Anyone may create anyone's owner: the result is the same contract at the same address. A proxy holds no
///         admin and no upgrade path; only its main key can change it.
///         Status: research prototype. Unaudited. Not for real funds. Testnet only.
contract CombinedOwnerFactory {
    /// The implementation every owner from this factory delegates to
    ICombinedOwner public immutable IMPLEMENTATION;

    event OwnerCreated(address indexed owner, address verifier, bytes32 indexed key);

    error InvalidImplementation();
    error InvalidKey();

    constructor(ICombinedOwner implementation) {
        // an implementation, not a proxy of one: its IMPLEMENTATION is itself
        if (address(implementation).code.length == 0 || implementation.IMPLEMENTATION() != address(implementation)) {
            revert InvalidImplementation();
        }
        IMPLEMENTATION = implementation;
    }

    /// The owner address for a first main key, deployed or not
    function predict(address verifier, bytes32 key) public view returns (address) {
        return LibClone.predictDeterministicAddress(
            address(IMPLEMENTATION), abi.encodePacked(verifier, key), key, address(this)
        );
    }

    /// Creates the owner for a first main key unless it exists; returns its address either way.
    /// @param verifier the verifier of the key (it must have code)
    /// @param key the key, not zero
    function deploy(address verifier, bytes32 key) public returns (address owner) {
        if (verifier.code.length == 0 || key == 0) revert InvalidKey();
        bool existed;
        (existed, owner) =
            LibClone.createDeterministicClone(address(IMPLEMENTATION), abi.encodePacked(verifier, key), key);
        // the only external call is the proxy's creation, whose init code only returns the proxy's code
        // forge-lint: disable-next-line(reentrancy-events)
        if (!existed) emit OwnerCreated(owner, verifier, key);
    }

    /// Creates the owner unless it exists, and enrols the main key's operation tree for `safe` (device 0), in one
    /// transaction
    /// @param signature the main key's signature of the owner's certificateDigest(safe, 0, generation, root, height,
    ///        start), with the main key's generation: 0 for a new owner
    function deployAndEnroll(
        address verifier,
        bytes32 key,
        address safe,
        bytes32 root,
        uint8 height,
        uint64 start,
        bytes calldata signature
    ) external returns (address owner) {
        owner = deploy(verifier, key);
        ICombinedOwner(owner).enroll(safe, 0, root, height, start, signature);
    }
}
