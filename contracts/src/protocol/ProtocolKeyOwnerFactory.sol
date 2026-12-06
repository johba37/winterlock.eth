// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {LibClone} from "solady/utils/LibClone.sol";
import {ProtocolKeyOwner} from "./ProtocolKeyOwner.sol";

/// @title ProtocolKeyOwnerFactory
/// @notice Creates ProtocolKeyOwners as minimal proxies of one implementation: an ERC-1167 proxy with the first
///         verifier and key appended to its code (Solady LibClone, clone with immutable args: [45-byte proxy]
///         [verifier: 20][key: 32]), created with CREATE2 and the key as the salt. Its address depends only on this
///         factory, the implementation and the first signer, and stays when the key is replaced.
/// @dev    Anyone may create anyone's owner: the result is the same contract at the same address. A proxy holds no
///         admin and no upgrade path; only its key can change its signer.
///         Status: research prototype. Unaudited. Not for real funds. Testnet only.
contract ProtocolKeyOwnerFactory {
    /// The implementation every owner from this factory delegates to
    ProtocolKeyOwner public immutable IMPLEMENTATION;

    event OwnerCreated(address indexed owner, address verifier, bytes32 indexed key);

    error InvalidImplementation();
    error InvalidSigner();

    constructor(ProtocolKeyOwner implementation) {
        // an implementation, not a proxy of one: its IMPLEMENTATION is itself
        if (address(implementation).code.length == 0 || implementation.IMPLEMENTATION() != address(implementation)) {
            revert InvalidImplementation();
        }
        IMPLEMENTATION = implementation;
    }

    /// The owner address for a first signer, deployed or not
    function predict(address verifier, bytes32 key) public view returns (address) {
        return LibClone.predictDeterministicAddress(
            address(IMPLEMENTATION), abi.encodePacked(verifier, key), key, address(this)
        );
    }

    /// Creates the owner for a first signer unless it exists; returns its address either way.
    /// @param verifier a contract verifier of the key's type (it must have code)
    /// @param key the key, not zero
    function deploy(address verifier, bytes32 key) external returns (address owner) {
        if (verifier.code.length == 0 || key == 0) revert InvalidSigner();
        bool existed;
        (existed, owner) =
            LibClone.createDeterministicClone(address(IMPLEMENTATION), abi.encodePacked(verifier, key), key);
        // the only external call is the proxy's creation, whose init code only returns the proxy's code
        // forge-lint: disable-next-line(reentrancy-events)
        if (!existed) emit OwnerCreated(owner, verifier, key);
    }
}
