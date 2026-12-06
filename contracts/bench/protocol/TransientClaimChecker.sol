// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IClaimChecker} from "../../src/protocol/IClaimChecker.sol";
import {ProofCheck} from "../../src/protocol/ProofCheck.sol";

/// @title TransientClaimChecker
/// @notice A stand-in, for trials before EIP-8141's fork, for the checker a ProtocolKeyOwner's key names after it.
///         After the fork a proof frame proves a claim (verifier, key, message) before the transaction's other frames
///         run, and HASCLAIM answers for the rest of the transaction. Here `prove` checks the key's signature through
///         VERIFIER, the contract verifier of the key type, and the claim holds for the rest of the transaction
///         (transient storage); `proveAndCall` proves and then calls, in place of the frames that follow. So a trial
///         sends the signature's bytes and pays the contract verifier's gas, as the frame transaction would pay the
///         bytes and the protocol verifier's.
///
///         A claim says only that the key signed the message, which anyone may show who holds the signature: `prove`
///         is open to all, and the checker holds nothing.
///
/// @dev Status: research prototype, test networks only. Not for real funds.
contract TransientClaimChecker is IClaimChecker {
    /// The contract verifier whose acceptance makes a claim, as a real checker's claims are those of one verifier
    address public immutable VERIFIER;

    error InvalidProof();

    // a verifier without code accepts no proof, so a checker of the zero address makes no claim
    // forge-lint: disable-next-item(missing-zero-check)
    constructor(address verifier) {
        VERIFIER = verifier;
    }

    /// Makes (key, message) a claim for the rest of the transaction, if VERIFIER accepts the proof
    function prove(bytes32 key, bytes32 message, bytes calldata proof) public {
        if (!ProofCheck.check(VERIFIER, key, message, proof)) revert InvalidProof();
        bytes32 slot = _slot(key, message);
        assembly ("memory-safe") {
            tstore(slot, 1)
        }
    }

    /// Proves (key, message), then calls `target` with `data` and returns what it returned, or reverts as it reverted
    // any target: the call is the caller's, and the checker holds nothing
    // forge-lint: disable-next-item(missing-zero-check)
    function proveAndCall(bytes32 key, bytes32 message, bytes calldata proof, address target, bytes calldata data)
        external
        returns (bytes memory result)
    {
        prove(key, message, proof);
        bool ok;
        (ok, result) = target.call(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(result, 0x20), mload(result))
            }
        }
    }

    /// @inheritdoc IClaimChecker
    function hasClaim(bytes32 key, bytes32 message) external view returns (bool claimed) {
        bytes32 slot = _slot(key, message);
        assembly ("memory-safe") {
            claimed := tload(slot)
        }
    }

    function _slot(bytes32 key, bytes32 message) private pure returns (bytes32) {
        return keccak256(abi.encode(key, message));
    }
}
