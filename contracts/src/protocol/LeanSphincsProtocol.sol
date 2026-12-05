// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Calls a LeanSphincsProtocolVerifier: true when the call succeeds and returns the word 1, false otherwise
///         (the verifier reverts on a signature that doesn't verify or has another length).
/// @dev Its own file, so a contract that uses it isn't compiled with the verifier's settings (via-IR).
library LeanSphincsProtocol {
    uint256 internal constant SIG_LEN = 7740;

    function verify(address verifier, bytes32 key, bytes32 message, bytes calldata signature)
        internal
        view
        returns (bool valid)
    {
        if (signature.length != SIG_LEN) return false;
        (bool ok, bytes memory ret) = verifier.staticcall(abi.encodePacked(key, message, signature));
        return ok && ret.length == 32 && abi.decode(ret, (uint256)) == 1;
    }
}
